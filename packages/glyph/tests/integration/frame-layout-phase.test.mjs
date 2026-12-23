// The frame is two steps: prepare (with layout callbacks) at the front of the traversal, publish at
// its end. These tests pin what each integration adds around that: which text a mid-traversal setter
// holds back, what a nested render does, how a canvas is asked for a frame, and where errors surface.
import {
  crossingsOf,
  lastCallArguments,
  refuseSynchronousInstances,
  trapCallsWhen,
  trapNextCall,
} from '../support/wasm-crossings.mjs';
import { mountTres, nextTick } from '../support/vue-tres-host.mjs';

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { h, shallowRef } from 'vue';
import { bitmap, glyph, GlyphInputError, msdf } from '@pmndrs/glyph';
import { ThreeConfig } from '@pmndrs/glyph/three';
import { GlyphProvider, Text as VueText, TextGroup as VueTextGroup } from '@pmndrs/glyph/vue';
import * as THREE from 'three/webgpu';
import { loadFont } from '../../dist/loader.js';
import { adapterFont, adapterIconFont } from '../support/adapter-behavior.mjs';
import { assertCanvasReportsRenderFailures } from '../support/framework-render-failures.mjs';
import { recordingHost } from '../support/typegpu-recording-host.mjs';
import { renderScene } from '../support/three-render.mjs';
import { assertVueFirstMountError, assertVueUpdateError, Guard } from '../support/vue-first-mount-errors.mjs';

const fontUrl = new URL('../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb', import.meta.url);
const msdfFontBytes = await readFile(
  new URL('../../../../apps/r3f-hello-world/assets/inter-latin.font.glb', import.meta.url),
);
await glyph.init();
const font = await loadFont({ baked: { bytes: await readFile(fontUrl) } }, bitmap({ strikes: [16] }));
let nextHandle = 1;

function threeScene(t) {
  const handle = glyph.handle(`three:frame-layout-phase:${String(nextHandle++)}`, ThreeConfig);
  t.after(() => handle.dispose());
  const scene = new THREE.Scene();
  // The handle is its anonymous root. Attached, the preparation object is first from the first frame, as it
  // is under React and Vue.
  handle.attach(scene);
  const add = (text) => {
    const object = handle.createText({ font, text });
    scene.add(object);
    return object;
  };
  return { handle, scene, add, frame: () => scene.updateMatrixWorld(true), render: () => renderScene(scene) };
}

/** A sibling whose matrix update runs `write` once: a setter issued in the middle of a traversal. */
function writerDuringTraversal(write) {
  const writer = new THREE.Object3D();
  let armed = false;
  const update = writer.updateMatrixWorld.bind(writer);
  writer.updateMatrixWorld = (force) => {
    if (armed) {
      armed = false;
      write();
    }
    update(force);
  };
  return {
    writer,
    arm: () => {
      armed = true;
    },
  };
}

test('Three: a setter issued mid-traversal holds only the text that has a layout callback', async (t) => {
  const handle = glyph.handle(`three:frame-layout-phase:${String(nextHandle++)}`, ThreeConfig);
  t.after(() => handle.dispose());
  const scene = new THREE.Scene();
  const frame = () => scene.updateMatrixWorld(true);
  const add = (text) => {
    const object = handle.createText({ font, text });
    scene.add(object);
    return object;
  };
  const observed = add('observed');
  const plain = add('plain');
  const reference = add('observed, and longer');
  const seen = [];
  observed.onLayout = (_text, layout) => seen.push(layout.width);
  const { writer, arm } = writerDuringTraversal(() => {
    observed.text = 'observed, and longer';
    plain.text = 'plain, and longer';
  });
  scene.add(writer);
  // The root discovers its Scene here, so its publication object follows the writer: the write lands between
  // this frame's layout phase and its publication. The second frame moves the preparation object to the front.
  frame();
  frame();
  assert.equal(scene.children[0].name, '@pmndrs/glyph-prepare');
  assert.ok(
    scene.children.indexOf(writer) < scene.children.findIndex((child) => child.name.startsWith('@pmndrs/glyph:')),
  );
  assert.equal(seen.length, 1);
  assert.equal(observed.commitState().status, 'committed');

  arm();
  assert.deepEqual(crossingsOf(frame), { engine_prepare_batch: 1, engine_update_batch: 1 });
  assert.equal(plain.commitState().status, 'committed', 'text nobody observes is drawn by the frame that changed it');
  assert.equal(observed.commitState().status, 'pending', 'the observed text keeps its published revision');
  assert.equal(seen.length, 1, 'its callback has not seen the new layout, so the frame does not draw it');

  assert.deepEqual(crossingsOf(frame), { engine_prepare_batch: 1, engine_update_batch: 1 });
  assert.deepEqual(seen, [seen[0], reference.measure().width]);
  assert.equal(observed.commitState().status, 'committed');
  assert.deepEqual(crossingsOf(frame), {}, 'a settled scene costs no engine call');
});

// Three r185/r186 call `Scene.onAfterRender` as the last statement of a render, outside any `finally`, so a render
// that throws after `Scene.onBeforeRender` never calls it. Each entry is the hook sequence one such render leaves.
const abandonedRenders = [
  [
    // An application's `Object3D.onBeforeRender`, or a material that fails to build, throws while drawing.
    'a render that throws while drawing',
    (scene) => {
      scene.updateMatrixWorld();
      scene.onBeforeRender();
    },
  ],
  [
    // The R3F test renderer's `advanceFrames(1)` steps its loop twice over a renderer that cannot draw.
    'two renders in a row that throw while drawing',
    (scene) => {
      scene.updateMatrixWorld();
      scene.onBeforeRender();
      scene.updateMatrixWorld();
      scene.onBeforeRender();
    },
  ],
  [
    // A shadow, reflection or pass render of the Scene throws from inside the render that started it.
    'a nested render that throws',
    (scene) => {
      scene.updateMatrixWorld();
      scene.onBeforeRender();
      scene.updateMatrixWorld();
      scene.onBeforeRender();
      scene.onAfterRender();
      scene.updateMatrixWorld();
      scene.onBeforeRender();
    },
  ],
  [
    // An application wrapped the hook after the root bound the Scene, and its own code throws first.
    'an onAfterRender wrapper that throws before the hook it wraps',
    (scene) => {
      const wrapped = scene.onAfterRender;
      scene.onAfterRender = () => {
        throw new Error('application hook failed');
      };
      scene.updateMatrixWorld();
      scene.onBeforeRender();
      assert.throws(() => scene.onAfterRender(), /application hook failed/);
      scene.onAfterRender = wrapped;
    },
  ],
];

for (const [name, abandon] of abandonedRenders) {
  test(`Three: later frames still publish after ${name}`, async (t) => {
    const { scene, add, render } = threeScene(t);
    const label = add('label');
    render();
    assert.equal(label.commitState().status, 'committed');

    abandon(scene);
    // The render was a synchronous call, so it is over once the code that made it has returned.
    await Promise.resolve();

    const failure = new Error('callback failed');
    label.onLayout = () => {
      throw failure;
    };
    label.text = 'changed after the abandoned render';
    assert.throws(render, (error) => error.cause === failure, 'the next render is outermost and throws what it found');
    label.onLayout = undefined;
    label.text = 'changed again';
    render();
    assert.equal(label.commitState().status, 'committed');
  });
}

/** What `renderer.render(scene)` calls; `renderScene` would throw what is only reported. */
function renderLikeThree(scene) {
  scene.updateMatrixWorld();
  scene.onBeforeRender();
  scene.onAfterRender();
}

test('Three: a render throws what a Scene nested in the rendered one found, once', (t) => {
  const { handle, scene } = threeScene(t);
  const outer = new THREE.Scene();
  const middle = new THREE.Scene();
  outer.add(middle);
  middle.add(new THREE.Group().add(scene));
  const text = handle.createText({ font, text: 'label' });
  scene.add(text);
  renderLikeThree(outer);
  t.after(() => trapCallsWhen(undefined));
  const refuse = () => trapCallsWhen((name) => (name === 'engine_prepare_batch' ? 7 : undefined));
  // Whichever of the Scenes is rendered.
  for (const [index, rendered] of [outer, middle, scene, outer].entries()) {
    refuse();
    text.text = `refused ${String(index)}`;
    assert.throws(() => renderLikeThree(rendered), /was not drawn|status 7/);
    text.text = `refused again ${String(index)}`;
    renderLikeThree(rendered);
    trapCallsWhen(undefined);
    text.text = `accepted ${String(index)}`;
    renderLikeThree(rendered);
    assert.equal(text.commitState().status, 'committed');
  }

  // A Scene moved out of another leaves nothing behind in it.
  const hooks = [outer.onBeforeRender, outer.onAfterRender];
  middle.removeFromParent();
  renderLikeThree(middle);
  assert.ok(outer.onBeforeRender !== hooks[0] && outer.onAfterRender !== hooks[1]);
  refuse();
  text.text = 'refused elsewhere';
  assert.throws(() => renderLikeThree(middle));
  renderLikeThree(outer);
});

test('Three: a render inside another of the outer Scene does not prepare the nested Scene again', (t) => {
  const { handle, scene } = threeScene(t);
  const outer = new THREE.Scene();
  outer.add(scene);
  const text = handle.createText({ font, text: 'label' });
  scene.add(text);
  renderLikeThree(outer);
  outer.updateMatrixWorld();
  outer.onBeforeRender();
  text.text = 'changed by a hook of the render';
  outer.updateMatrixWorld();
  outer.onBeforeRender();
  outer.onAfterRender();
  assert.equal(text.commitState().status, 'pending', 'a pass inside the render publishes nothing');
  outer.onAfterRender();
  renderLikeThree(outer);
  assert.equal(text.commitState().status, 'committed');
});

for (const nested of [true, false]) {
  test(`Three: roots that replace each other ${nested ? 'in nested Scenes' : 'in one Scene'} share its render hooks`, (t) => {
    const rendered = new THREE.Scene();
    const application = [() => {}, () => {}];
    [rendered.onBeforeRender, rendered.onAfterRender] = application;
    const hooks = () => [rendered.onBeforeRender, rendered.onAfterRender];
    const mount = () => {
      const handle = glyph.handle(`three:frame-layout-phase:${String(nextHandle++)}`, ThreeConfig);
      const scene = nested ? new THREE.Scene() : new THREE.Group();
      rendered.add(scene);
      const text = handle.createText({ font, text: 'label' });
      scene.add(text);
      renderLikeThree(rendered);
      return { text, unmount: () => (scene.removeFromParent(), handle.dispose()) };
    };
    t.after(() => trapCallsWhen(undefined));
    let previous = mount();
    const shared = hooks();
    for (let index = 0; index < 5; index += 1) {
      const next = mount();
      previous.unmount();
      previous = next;
      renderLikeThree(rendered);
      assert.ok(hooks().every((hook, at) => hook === shared[at]));
    }
    trapCallsWhen((name) => (name === 'engine_prepare_batch' ? 7 : undefined));
    previous.text.text = 'refused';
    assert.throws(() => renderLikeThree(rendered), /was not drawn|status 7/);
    trapCallsWhen(undefined);

    // An application that wraps the hooks keeps its own, and a root that comes later still counts the renders.
    let calls = 0;
    const wrapped = rendered.onAfterRender;
    const wrapper = function (...parameters) {
      calls += 1;
      wrapped.apply(this, parameters);
    };
    rendered.onAfterRender = wrapper;
    const later = mount();
    previous.unmount();
    trapCallsWhen((name) => (name === 'engine_prepare_batch' ? 7 : undefined));
    later.text.text = 'refused';
    assert.throws(() => renderLikeThree(rendered), /was not drawn|status 7/);
    trapCallsWhen(undefined);
    later.unmount();
    assert.ok(rendered.onAfterRender === wrapper);
    assert.equal(calls, 2);
    rendered.onAfterRender = wrapped;
  });

  test(`Three: the last root to leave ${nested ? 'nested Scenes' : 'a Scene'} gives the application its hooks back`, () => {
    const rendered = new THREE.Scene();
    const application = [() => {}, () => {}];
    [rendered.onBeforeRender, rendered.onAfterRender] = application;
    const handles = [0, 1, 2].map(() => {
      const handle = glyph.handle(`three:frame-layout-phase:${String(nextHandle++)}`, ThreeConfig);
      const scene = nested ? new THREE.Scene() : new THREE.Group();
      rendered.add(scene);
      scene.add(handle.createText({ font, text: 'label' }));
      renderLikeThree(rendered);
      return handle;
    });
    for (const handle of handles) handle.dispose();
    assert.ok(rendered.onBeforeRender === application[0] && rendered.onAfterRender === application[1]);
  });
}

test('Three: a Scene moved while an outer one renders is still inside that render', (t) => {
  const { handle, scene } = threeScene(t);
  const outer = new THREE.Scene();
  const middle = new THREE.Scene();
  outer.add(middle);
  middle.add(scene);
  const text = handle.createText({ font, text: 'label' });
  scene.add(text);
  renderLikeThree(outer);
  outer.updateMatrixWorld();
  outer.onBeforeRender();
  text.text = 'changed by a hook of the render';
  outer.add(scene);
  renderLikeThree(outer);
  assert.equal(text.commitState().status, 'pending', 'a pass inside the render publishes nothing');
  outer.onAfterRender();
  renderLikeThree(outer);
  assert.equal(text.commitState().status, 'committed');
});

test('Three: the first render of a nested Scene nobody attached throws what it found', (t) => {
  const handle = glyph.handle(`three:frame-layout-phase:${String(nextHandle++)}`, ThreeConfig);
  const outer = new THREE.Scene();
  const scene = new THREE.Scene();
  outer.add(scene);
  scene.add(handle.createText({ font, text: 'label' }));
  t.after(() => {
    trapCallsWhen(undefined);
    handle.dispose();
  });
  trapCallsWhen((name) => (name === 'engine_prepare_batch' ? 7 : undefined));
  assert.throws(() => renderLikeThree(outer));
});

test('Three: an invalid value names the property the caller wrote', async (t) => {
  const { add } = threeScene(t);
  const label = add('label');
  const cases = [
    [() => (label.style = { fontSize: Number.NaN }), ['style']],
    [() => (label.constraints = { width: { mode: 'exact', size: Number.NaN } }), ['constraints']],
    [() => (label.layout = { maxLines: 0 }), ['layout']],
    [() => (label.rasterPixelRatio = 0), ['rasterPixelRatio']],
    [() => label.set({ text: 'both', style: { opacity: 2 } }), ['style']],
    [() => (label.text = 7), ['text']],
  ];
  for (const [write, path] of cases) {
    assert.throws(write, (error) => {
      assert.ok(error instanceof GlyphInputError);
      assert.equal(error.code, 'invalid-input');
      assert.deepEqual(error.path, path);
      assert.ok(error.cause instanceof TypeError || error.cause instanceof RangeError || error.cause === undefined);
      return true;
    });
  }
  assert.equal(label.text, 'label');
});

test('Vue: layout is an event, observed only when listened to, and an invalid prop reaches Vue error handling', async () => {
  const adapter = await adapterFont();
  const components = [];
  const layouts = [];
  const style = shallowRef({ fontSize: 16 });
  const host = await mountTres(() => [
    h(
      VueText,
      {
        key: 'observed',
        font: adapter.face,
        textStyle: style.value,
        ref: (value) => {
          if (value !== null) components[0] = value;
        },
        onLayout: (text, layout) => layouts.push([text, layout.glyphCount]),
      },
      () => 'observed',
    ),
    h(
      VueText,
      {
        key: 'plain',
        font: adapter.face,
        ref: (value) => {
          if (value !== null) components[1] = value;
        },
      },
      () => 'plain',
    ),
  ]);
  try {
    const [observed, plain] = components.map((component) => component.instance);
    assert.equal(typeof observed.onLayout, 'function');
    assert.equal(plain.onLayout, undefined, 'a text nobody listens to is neither measured nor held');
    host.scene.updateMatrixWorld(true);
    assert.deepEqual(layouts, [[observed, observed.measure().glyphCount]]);

    const accepted = observed.style;
    style.value = { fontSize: Number.NaN };
    await nextTick();
    assert.equal(host.errors.length, 1, 'the setter throws to Vue error handling');
    assert.ok(host.errors[0] instanceof GlyphInputError);
    assert.deepEqual(host.errors[0].path, ['style']);
    assert.equal(observed.style, accepted, 'the text keeps its previous value');
    assert.equal(observed.disposed, false);
  } finally {
    await host.unmount();
    adapter.dispose();
  }
});

test('Vue: an invalid prop of the first mount reaches an onErrorCaptured that mounts with it', async () => {
  const adapter = await adapterFont();
  const pending = await adapterFont({ pending: true });
  try {
    const text = (face) => (props) => h(VueText, { font: face, ...props }, () => 'label');
    const group = (props) => h(VueTextGroup, props);
    await assertVueFirstMountError(
      text(adapter.face),
      { textStyle: { fontSize: -1 } },
      /^Text style fontSize must be /,
    );
    await assertVueFirstMountError(
      text(pending.face),
      { textStyle: { fontSize: -1 } },
      /^Text style fontSize must be /,
      async () => {
        pending.release();
        await pending.face.load();
      },
    );
    await assertVueFirstMountError(
      (props) => h(VueText, { font: adapter.face, ...props }, () => 'label'),
      { textStyle: 'bold' },
      /^Text style must be an object or property array$/,
    );
    await assertVueFirstMountError(group, { batching: 'none' }, /^TextGroup batching must be /);
    await assertVueFirstMountError(group, { renderOrder: Number.NaN }, /^TextGroup renderOrder must be finite$/);
  } finally {
    adapter.dispose();
    pending.dispose();
  }
});

test('Vue: an invalid value throws once, however often a text or group renders with it', async () => {
  const adapter = await adapterFont();
  try {
    await adapter.face.load();
    const text = (props) => h(VueText, { font: adapter.face, ...props }, () => ['label ', h(VueText, () => 'run')]);
    const group = (props) => h(VueTextGroup, props);
    await assertVueUpdateError(text, { textStyle: { fontSize: -1 } }, /^Text style fontSize must be /);
    await assertVueUpdateError(text, { textStyle: 'bold' }, /^Text style must be an object or property array$/);
    await assertVueUpdateError(text, { layout: [{}, 7] }, /^Text layout must be an object or property array$/);
    await assertVueUpdateError(text, { constraints: 7 }, /^Text constraints must be an object or property array$/);
    await assertVueUpdateError(text, { rasterPixelRatio: -1 }, /rasterPixelRatio/);
    await assertVueUpdateError(group, { batching: 'none' }, /^TextGroup batching must be /);
    await assertVueUpdateError(group, { renderOrder: Number.NaN }, /^TextGroup renderOrder must be finite$/);
  } finally {
    adapter.dispose();
  }
});

test('Vue: an invalid value given with a new pixelSnapping never brings an older text back', async () => {
  const adapter = await adapterFont();
  try {
    await adapter.face.load();
    const props = shallowRef({ textStyle: { fontSize: 10 } });
    const caught = [];
    let component;
    const host = await mountTres(() =>
      h(Guard, { onCaught: (error) => caught.push(error) }, () =>
        h(VueText, { font: adapter.face, ...props.value, ref: (value) => void (component = value) }, () => 'label'),
      ),
    );
    const render = async (next) => {
      props.value = next;
      await nextTick();
      return component?.instance?.style.fontSize;
    };
    assert.equal(await render({ textStyle: { fontSize: 20 } }), 20);
    const invalid = { textStyle: { fontSize: -1 }, pixelSnapping: true };
    assert.equal(await render(invalid), undefined);
    assert.equal(await render({ ...invalid, name: 'again' }), undefined);
    assert.equal(caught.length, 1);
    assert.equal(await render({ textStyle: { fontSize: 20 }, pixelSnapping: true }), 20);
    await host.unmount();
  } finally {
    adapter.dispose();
  }
});

test('Vue: an update that a stopped engine refused is applied by the next render after glyph.init()', async (t) => {
  const adapter = await adapterFont();
  const icons = await adapterIconFont();
  const handle = glyph.handle('vue:stopped-engine', ThreeConfig);
  const instantiate = WebAssembly.instantiate;
  // The restart that fails in the background is reported.
  globalThis.reportError = () => undefined;
  t.after(() => {
    delete globalThis.reportError;
    WebAssembly.instantiate = instantiate;
    refuseSynchronousInstances(false);
    handle.dispose();
    adapter.dispose();
    icons.dispose();
  });
  await Promise.all([adapter.face.load(), icons.face.load()]);
  const props = shallowRef({ font: adapter.face, label: 'a' });
  const caught = [];
  let component;
  const host = await mountTres(() =>
    h(GlyphProvider, { handle }, () =>
      h(Guard, { onCaught: (error) => caught.push(error.message) }, () => {
        const { label, ...rest } = props.value;
        return h(VueText, { ...rest, ref: (value) => void (component = value) }, () => label);
      }),
    ),
  );
  const probe = handle.createText({ font: adapter.face, text: 'probe' });
  WebAssembly.instantiate = () => Promise.reject(new RangeError('out of memory'));
  refuseSynchronousInstances(true);
  trapNextCall(/measure_paragraph|prepare_batch/);
  assert.throws(() => probe.measure());
  await new Promise((resolve) => setImmediate(resolve));
  props.value = { font: icons.face, label: 'b' };
  await nextTick();
  assert.equal(caught.length, 1);
  assert.match(caught[0], /await glyph\.init\(\)/);
  WebAssembly.instantiate = instantiate;
  await glyph.init();
  props.value = { ...props.value, name: 'again' };
  await nextTick();
  assert.equal(component.instance.text, 'b');
  await host.unmount();
});

test('Vue: a canvas render reports a failure instead of throwing it into the loop', () =>
  assertCanvasReportsRenderFailures('vue:render-failures', async (handle, face) => {
    let component;
    const ref = (value) => {
      if (value !== null) component = value;
    };
    const present = shallowRef(true);
    const host = await mountTres(() =>
      h(
        GlyphProvider,
        { handle },
        { default: () => (present.value ? h(VueText, { font: face, ref }, () => 'label') : null) },
      ),
    );
    const hide = () => {
      present.value = false;
      return nextTick();
    };
    return { text: component.instance, scene: host.scene, hide, unmount: host.unmount };
  }));

test('Vue: each canvas a root is mounted in is asked for its own frames', async () => {
  const adapter = await adapterFont();
  const handle = glyph.handle('vue:two-canvases', ThreeConfig);
  const applicationCallback = () => undefined;
  handle.onInvalidate = applicationCallback;
  const mount = async () => {
    let component;
    const ref = (value) => {
      if (value !== null) component = value;
    };
    const host = await mountTres(() =>
      h(GlyphProvider, { handle }, { default: () => h(VueText, { font: adapter.face, ref }, () => 'label') }),
    );
    return { host, text: component.instance, asked: () => host.context.renderer.instance.renders };
  };
  /** Turns of the frame clock both canvases run on: more than the frames Tres owes after a mount. */
  const frames = async () => {
    for (let turn = 0; turn < 6; turn += 1) await new Promise((resolve) => requestAnimationFrame(resolve));
  };
  try {
    const first = await mount();
    const second = await mount();
    await first.host.unmount();
    await frames();
    const before = second.asked();
    second.text.text = 'changed';
    await frames();
    assert.ok(second.asked() > before, 'the canvas that stayed draws the change');
    await second.host.unmount();
    assert.equal(
      handle.onInvalidate,
      applicationCallback,
      'the last canvas to leave puts the application’s callback back',
    );
  } finally {
    handle.dispose();
    adapter.dispose();
  }
});

test('TypeGPU: draw throws a refused text once, naming it, and it recovers with new input', async (t) => {
  const host = recordingHost();
  const handle = glyph.handle(`typegpu:frame-layout-phase:${String(nextHandle++)}`, host.config);
  const face = glyph.fontFace(new Blob([msdfFontBytes]), { format: msdf });
  await face.load();
  t.after(() => {
    trapCallsWhen(undefined);
    handle.dispose();
    face.dispose();
  });
  const texts = Array.from({ length: 4 }, (_, index) =>
    handle.createText({ font: face, text: `label ${String(index)}`, position: [0, index * 40] }),
  );
  const viewport = { width: 640, height: 240 };
  glyph.shape();
  const culprit = texts[1];
  culprit.measure();
  const thrown = [];
  const draw = () => {
    const before = host.recorded.length;
    try {
      handle.draw({}, viewport);
    } catch (error) {
      thrown.push({ error, recorded: host.recorded.length - before });
    }
  };
  const laidOut = [];
  culprit.onLayout = () => laidOut.push('culprit');
  texts[2].onLayout = () => laidOut.push('sibling');
  glyph.shape();
  laidOut.length = 0;
  culprit.update({ text: 'value 1' });
  culprit.measure();
  const culpritParagraph = lastCallArguments('engine_measure_paragraph')[3];
  for (const [index, text] of texts.entries()) text.update({ text: `changed ${String(index)}` });
  let culpritDirty = true;
  trapCallsWhen(
    (name, args) =>
      (name === 'engine_prepare_batch' && culpritDirty) ||
      (name === 'engine_measure_paragraph' && args[3] === culpritParagraph && culpritDirty),
  );
  for (let frame = 0; frame < 3; frame += 1) {
    try {
      glyph.shape();
    } catch (error) {
      // The trapped batch is the call's own failure; the next frame restates every text.
      assert.match(String(error.message), /trapped/u);
    }
    draw();
  }
  assert.equal(thrown.length, 1, 'the draw throws the refusal once');
  assert.equal(thrown[0].recorded, 3, 'after it records the three siblings');
  assert.match(thrown[0].error.message, /^Glyph text "changed 1" was not drawn: .*trapped/u);
  assert.equal(thrown[0].error.code, 'engine-failed');
  assert.equal(texts[0].measure().glyphCount, 'changed 0'.length);
  assert.deepEqual(laidOut, ['sibling'], 'a refused text has no layout to hand over; its sibling does');
  assert.equal(texts[2].measure().glyphCount, 'changed 2'.length);

  culpritDirty = false;
  culprit.update({ text: 'harmless' });
  glyph.shape();
  draw();
  assert.equal(culprit.measure().glyphCount, 'harmless'.length, 'new input is a new chance');
  assert.equal(thrown.length, 1);
  assert.deepEqual(laidOut, ['sibling', 'culprit']);
});
