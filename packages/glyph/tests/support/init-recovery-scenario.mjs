// Runs one failure-and-retry scenario against one framework entry in its own process, since Glyph starts once per
// process, and prints what each step observed as JSON. `init-recovery.test.mjs` holds the expectations.
//
//   node init-recovery-scenario.mjs <react|pixi3d/react|vue> <scenario>
import { refuseSynchronousInstances, trapNextCall } from './wasm-crossings.mjs';
import { controlShaperRequests } from './controlled-shaper-request.mjs';
import { reportsOf } from './reported-failures.mjs';

import { readFile } from 'node:fs/promises';

const [entry, scenario] = process.argv.slice(2);
const fontBytes = await readFile(
  new URL('../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb', import.meta.url),
);

const msdfFont = () =>
  readFile(new URL('../../../../benches/fixtures/rendering/dancing-script-mtsdf.font.glb', import.meta.url));

/** Every font request goes to this host, so a step can count and fail them. */
const FONT_HOST = 'https://fonts.test/';
let fontRequests = 0;
let fontsFail = false;
globalThis.fetch = async (input) => {
  const url = String(input?.url ?? input);
  if (!url.startsWith(FONT_HOST)) throw new Error(`unexpected request for ${url}`);
  fontRequests += 1;
  if (fontsFail) throw new TypeError('simulated font request failure');
  return new Response(url.includes('msdf') ? await msdfFont() : fontBytes, {
    headers: { 'content-type': 'model/gltf-binary' },
  });
};

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.self ??= globalThis;
globalThis.requestAnimationFrame ??= () => 0;
globalThis.cancelAnimationFrame ??= () => undefined;
// React prints every error a boundary caught.
console.error = () => undefined;

const caught = [];
/** Compilations, instantiations and decompressions that run off this thread. One a test holds back is not started, so not counted. */
let working = 0;
for (const name of ['compile', 'instantiate']) {
  const work = WebAssembly[name];
  WebAssembly[name] = async (...args) => {
    working += 1;
    try {
      return await work.apply(WebAssembly, args);
    } finally {
      working -= 1;
    }
  };
}
// Decompressing a font runs off this thread too, until its output ends.
globalThis.DecompressionStream = class extends DecompressionStream {
  #readable;
  constructor(format) {
    super(format);
    working += 1;
    const [output, watched] = super.readable.tee();
    this.#readable = output;
    const done = () => void (working -= 1);
    watched.pipeTo(new WritableStream()).then(done, done);
  }
  get readable() {
    return this.#readable;
  }
};
const shaper = controlShaperRequests();
const steps = [];
const shown = new Map();
const step = (name) =>
  steps.push({
    step: name,
    init: shaper.requests,
    fonts: fontRequests,
    shown: [...shown.keys()].sort(),
    caught: caught.splice(0),
  });
// PixiJS 3D reports a failure found while publishing here, since a throw would end PixiJS's ticker. React Three Fiber
// repeats what a boundary caught, which `onError` already records.
globalThis.reportError = (error) => {
  if (entry === 'pixi3d/react') caught.push(`reported: ${error.message}`);
};
/** Lets everything in flight finish: turns of the event loop, counted from when no off-thread work is left. */
const turns = async () => {
  for (let idle = 0; idle < 20; idle = working === 0 ? idle + 1 : 0) {
    await new Promise((resolve) => setImmediate(resolve));
  }
};

/** Makes the next engine call trap and refuses every new instance until `restore`, as a page out of memory does. */
const stopEngine = () => {
  const instantiate = WebAssembly.instantiate;
  const stopped = {
    restarts: 0,
    restore() {
      WebAssembly.instantiate = instantiate;
      refuseSynchronousInstances(false);
    },
  };
  WebAssembly.instantiate = async () => {
    stopped.restarts += 1;
    throw new RangeError('simulated allocation failure');
  };
  refuseSynchronousInstances(true);
  trapNextCall(/engine_/u);
  return stopped;
};

const report = entry === 'vue' ? await vueScenarios() : await reactScenarios();
await report[scenario]();
await turns();
console.log(JSON.stringify(steps));
process.exit(0);

async function reactScenarios() {
  const { Component, StrictMode, Suspense, act, createElement: h, useLayoutEffect } = await import('react');
  const pixi = entry === 'pixi3d/react';
  const host = await import(pixi ? './pixi-react-host.mjs' : './r3f-test-renderer.mjs');
  const { bitmap, glyph } = await import('@pmndrs/glyph');
  const { GlyphErrorBoundary, GlyphProvider, Text, useFont } = await import(`@pmndrs/glyph/${entry}`);
  const format = bitmap({ strikes: [16] });
  const source = (name) => `${FONT_HOST}${name}.font.glb`;

  let mounted;
  /** The first round ends by rendering what it finished, which may start loading a font; the second finishes that. */
  const settle = async () => {
    await act(turns);
    await act(turns);
  };
  const render = async (...children) => {
    const tree = h(StrictMode, null, ...children);
    if (mounted === undefined) mounted = pixi ? await host.mountPixi(tree) : await host.create(tree);
    else if (pixi) await mounted.render(tree);
    else await act(async () => mounted.update(tree));
    await settle();
  };
  const press = async (...actions) => {
    await act(async () => {
      for (const action of actions) action();
    });
    await settle();
  };

  const resets = {};
  const text = (font, id = 'text') =>
    h(Text, { key: id, font, ref: (value) => void (value === null ? shown.delete(id) : shown.set(id, value)) }, id);
  const boundary = (id, ...children) =>
    h(
      GlyphErrorBoundary,
      {
        key: id,
        onError: (error) => caught.push(error.message),
        fallback: (_error, reset) => {
          resets[id] = reset;
          return null;
        },
      },
      h(Suspense, { fallback: null }, ...children),
    );
  class AppBoundary extends Component {
    state = { failed: false };
    static getDerivedStateFromError() {
      return { failed: true };
    }
    componentDidCatch(error) {
      caught.push(error.message);
    }
    render() {
      return this.state.failed ? null : h(Suspense, { fallback: null }, this.props.children);
    }
  }
  const localFace = async () => {
    const face = glyph.fontFace(new Blob([fontBytes]), { format });
    await face.load();
    return face;
  };

  /** Fails a font, renders again, retries while it still fails, then retries once it is back. */
  const retryFont = async (tree, retry) => {
    await glyph.init();
    fontsFail = true;
    await render(tree());
    step('failed');
    await render(tree());
    step('rendered again');
    await press(retry);
    step('retried, still failing');
    fontsFail = false;
    await turns();
    step('back, before a retry');
    await press(retry);
    step('retried');
  };
  const applicationLoads = async (face) => {
    const tree = (key) => h(AppBoundary, { key }, text(face));
    await glyph.init();
    fontsFail = true;
    await render(tree('first'));
    step('failed');
    fontsFail = false;
    await act(() => face.load());
    await render(tree('second'));
    step('font.load(), remounted');
  };
  const table = () => ({ Inter: { src: source('inter'), format } });

  return {
    async 'init fails repeatedly'() {
      const face = await localFace();
      shaper.fail(true);
      await render(boundary('a', text(face, 'one'), h(GlyphProvider, { key: 'p' }, text(face, 'two'))));
      step('failed');
      await render(boundary('a', text(face, 'one'), h(GlyphProvider, { key: 'p' }, text(face, 'two'))));
      step('rendered again');
      await press(() => resets.a());
      step('reset 1');
      await press(() => resets.a());
      step('reset 2');
      shaper.fail(false);
      await press(() => resets.a());
      step('reset 3');
    },
    async 'two boundaries share a retry'() {
      const face = await localFace();
      shaper.fail(true);
      await render(boundary('a', text(face, 'one')), boundary('b', text(face, 'two')));
      step('failed');
      shaper.fail(false);
      await press(
        () => resets.a(),
        () => resets.b(),
      );
      step('both reset');
    },
    async 'an application boundary'() {
      const face = await localFace();
      const tree = (key) => h(AppBoundary, { key }, text(face));
      shaper.fail(true);
      await render(tree('first'));
      step('failed');
      await render(tree('second'));
      step('remounted alone');
      shaper.fail(false);
      await act(() => glyph.init());
      await render(tree('third'));
      step('glyph.init(), remounted');
    },
    async 'a remount joins the application attempt'() {
      const face = await localFace();
      const tree = (key) => h(AppBoundary, { key }, text(face));
      shaper.fail(true);
      await render(tree('first'));
      step('failed');
      shaper.fail(false);
      const release = shaper.hold();
      void glyph.init();
      await render(tree('second'));
      step('remounted during glyph.init()');
      release();
      await settle();
      step('glyph.init() done');
    },
    async 'errorFallback passes an init failure on'() {
      shaper.fail(true);
      const fallback = (error) => {
        caught.push(`errorFallback: ${error.message}`);
        return null;
      };
      await render(boundary('a', h(GlyphProvider, { fontFaces: table(), errorFallback: fallback }, text('Inter'))));
      step('failed');
      shaper.fail(false);
      await press(() => resets.a());
      step('reset');
    },
    async 'a font given as a prop'() {
      const face = glyph.fontFace(source('inter'), { format });
      await retryFont(
        () => boundary('a', text(face)),
        () => resets.a(),
      );
    },
    async 'a font from a hook'() {
      const Hooked = () => text(useFont(source('inter'), { format }));
      await retryFont(
        () => boundary('a', h(Hooked)),
        () => resets.a(),
      );
    },
    async 'a preload'() {
      const input = source('inter');
      const preload = () => useFont.preload(input, { format }).catch((error) => void caught.push(error.message));
      const Hooked = () => text(useFont(input, { format }));
      shaper.fail(true);
      await preload();
      step('failed');
      await preload();
      step('preloaded again');
      shaper.fail(false);
      fontsFail = true;
      await render(boundary('a', h(Hooked)));
      step('rendered');
      await press(() => resets.a());
      step('reset, no font');
      await act(preload);
      step('preloaded, no font');
      fontsFail = false;
      await act(preload);
      step('preloaded');
      await press(() => resets.a());
      step('reset');
    },
    async 'a provider inside the boundary'() {
      const fontFaces = table();
      await retryFont(
        () => boundary('a', h(GlyphProvider, { fontFaces }, text('Inter'))),
        () => resets.a(),
      );
    },
    async 'a provider outside the boundary'() {
      const fontFaces = table();
      await retryFont(
        () => h(GlyphProvider, { key: 'p', fontFaces }, boundary('a', text('Inter'))),
        () => resets.a(),
      );
    },
    async 'a table another provider holds'() {
      const fontFaces = table();
      await retryFont(
        () => [
          h(GlyphProvider, { key: 'idle', fontFaces }),
          boundary('a', h(GlyphProvider, { fontFaces }, text('Inter'))),
        ],
        () => resets.a(),
      );
    },
    async 'errorFallback and dismiss'() {
      const fontFaces = table();
      let dismiss;
      let reported;
      const errorFallback = (error, next) => {
        // A fallback renders more than once per failure.
        if (error !== reported) caught.push(error.message);
        reported = error;
        dismiss = next;
        return null;
      };
      await retryFont(
        () => h(GlyphProvider, { fontFaces, errorFallback }, text('Inter')),
        () => dismiss(),
      );
    },
    async 'two fonts fail together'() {
      const faces = ['one', 'two'].map((name) => glyph.fontFace(source(name), { format }));
      const loaded = glyph.fontFace(source('loaded'), { format });
      await glyph.init();
      await render(text(loaded, 'loaded'));
      step('one text shown');
      fontsFail = true;
      const tree = () => [text(loaded, 'loaded'), boundary('a', text(faces[0], 'one'), text(faces[1], 'two'))];
      await render(tree());
      step('failed');
      fontsFail = false;
      await press(() => resets.a());
      step('reset');
    },
    async 'the application loads the font itself'() {
      await applicationLoads(glyph.fontFace(source('inter'), { format }));
    },
    async 'the application loads a font without a format'() {
      await applicationLoads(glyph.fontFace(source('msdf')));
    },
    async 'the engine stops'() {
      const face = await localFace();
      await glyph.init();
      let content = 'before';
      let instance = null;
      const attach = (value) => {
        instance = value;
      };
      const Measured = () => {
        useLayoutEffect(() => {
          if (instance !== null) shown.set('width', instance.measure().width);
          return () => void shown.delete('width');
        });
        return h(Text, { font: face, ref: attach }, content);
      };
      const tree = () => boundary('a', h(Measured, { content }));
      await render(tree());
      step('measured');
      const engine = stopEngine();
      content = 'after';
      await render(tree());
      step(`stopped after ${String(engine.restarts)} restart`);
      await press(
        () => resets.a(),
        () => resets.a(),
      );
      step(`reset twice, ${String(engine.restarts)} restarts`);
      engine.restore();
      await press(() => resets.a());
      step('reset with memory');
    },
  };
}

async function vueScenarios() {
  const { mountTres, nextTick } = await import('./vue-tres-host.mjs');
  const { Suspense, defineComponent, h, shallowRef, watch } = await import('vue');
  const { bitmap, glyph } = await import('@pmndrs/glyph');
  const { GlyphProvider, Text, preloadFont, useFont } = await import('@pmndrs/glyph/vue');
  const format = bitmap({ strikes: [16] });
  const face = glyph.fontFace(new Blob([fontBytes]), { format });
  await face.load();
  const text = (font, id) =>
    h(Text, { key: id, font, ref: (component) => void instances.set(id, component) }, () => id);
  /** Component instances; a text is shown once its component holds the retained Three text. */
  const instances = new Map();
  const observe = async (name, host) => {
    await turns();
    await nextTick();
    shown.clear();
    for (const [id, component] of instances) if (component?.instance != null) shown.set(id, component.instance);
    caught.push(...host.errors.splice(0).map((error) => error.message));
    step(name);
  };
  const attempt = () =>
    glyph.init().catch((error) => {
      caught.push(`glyph.init(): ${error.message}`);
    });
  const Awaited = defineComponent({
    async setup() {
      // oxlint-disable-next-line react-hooks/rules-of-hooks -- a Vue composable
      const font = await useFont(new Blob([fontBytes]), { format }).ready;
      return () => text(font, 'awaited');
    },
  });

  return {
    async 'mounted text recovers in place'() {
      shaper.fail(true);
      const late = shallowRef(false);
      const host = await mountTres(() => [
        h(GlyphProvider, null, { default: () => [text(face, 'one'), text(face, 'two')] }),
        h(GlyphProvider, { handle: 'named' }, { default: () => text(face, 'named') }),
        h(GlyphProvider, null, { default: () => h(Suspense, null, { default: () => h(Awaited) }) }),
        late.value ? text(face, 'late') : null,
      ]);
      await observe('failed', host);
      late.value = true;
      await observe('another text mounted', host);
      await attempt();
      await observe('glyph.init() failed again', host);
      shaper.fail(false);
      const before = [...instances.values()];
      await attempt();
      await observe('glyph.init()', host);
      if (before.some((component, index) => component !== undefined && [...instances.values()][index] !== component)) {
        caught.push('a component was remounted');
        step('remounted');
      }
      await host.unmount();
    },
    async 'a root that arrives after its text joins the canvas'() {
      shaper.fail(true);
      const host = await mountTres(() => text(face, 'one'));
      await observe('failed', host);
      shaper.fail(false);
      await attempt();
      await observe('glyph.init()', host);
      trapNextCall(/engine_prepare_batch/);
      const reports = reportsOf(() => {
        host.scene.updateMatrixWorld();
        host.scene.onBeforeRender();
        host.scene.onAfterRender();
      });
      caught.push(...reports.map((error) => `reported: ${error.message}`));
      await observe('a render that trapped', host);
    },
    async 'a remount still works'() {
      shaper.fail(true);
      const first = await mountTres(() => text(face, 'one'));
      await observe('failed', first);
      await preloadFont(new Blob([fontBytes]), { format }).catch((error) => caught.push(error.message));
      await observe('preloaded', first);
      await first.unmount();
      instances.clear();
      shaper.fail(false);
      await attempt();
      const second = await mountTres(() => text(face, 'two'));
      await observe('remounted', second);
    },
    async 'a failed font is loaded again by a remount'() {
      await glyph.init();
      const remote = glyph.fontFace(`${FONT_HOST}inter.font.glb`, { format });
      fontsFail = true;
      const first = await mountTres(() => text(remote, 'one'));
      await observe('failed', first);
      await attempt();
      await observe('glyph.init()', first);
      await first.unmount();
      instances.clear();
      fontsFail = false;
      const second = await mountTres(() => text(remote, 'two'));
      await observe('remounted', second);
    },
    async 'a failed font from a hook is loaded again by a remount'() {
      await glyph.init();
      const Hooked = defineComponent({
        props: ['id'],
        setup(props) {
          // oxlint-disable-next-line react-hooks/rules-of-hooks -- a Vue composable
          const { font, error } = useFont(`${FONT_HOST}inter.font.glb`, { format });
          watch(error, (failure) => failure !== undefined && caught.push(failure.message));
          return () => (font.value === undefined ? null : text(font.value, props.id));
        },
      });
      const attempts = shallowRef(0);
      fontsFail = true;
      const host = await mountTres(() => [
        h(Hooked, { key: 'kept', id: 'kept' }),
        h(Hooked, { key: attempts.value, id: 'retried' }),
      ]);
      await observe('failed', host);
      attempts.value += 1;
      await observe('remounted, still failing', host);
      fontsFail = false;
      attempts.value += 1;
      await observe('remounted', host);
    },
    async 'the engine stops'() {
      const host = await mountTres(() => text(face, 'one'));
      await turns();
      const { instance } = instances.get('one');
      const measure = (name) => {
        shown.clear();
        try {
          if (instance.measure().width > 0) shown.set('width', instance);
        } catch (error) {
          caught.push(error.message);
        }
        step(name);
      };
      measure('measured');
      const engine = stopEngine();
      instance.text = 'changed';
      measure('stopped');
      await turns();
      await attempt();
      measure(`glyph.init(), ${String(engine.restarts)} restarts`);
      engine.restore();
      await attempt();
      measure('glyph.init() with memory');
      if (host.errors.length !== 0 || instances.get('one').instance !== instance)
        throw new Error('Vue replaced the text');
    },
    async 'text unmounted before the retry stays gone'() {
      shaper.fail(true);
      const present = shallowRef(true);
      const host = await mountTres(() => (present.value ? text(face, 'one') : null));
      await observe('failed', host);
      present.value = false;
      await observe('removed', host);
      shaper.fail(false);
      await attempt();
      await observe('glyph.init()', host);
      if (host.scene.children.some((child) => child.isText)) throw new Error('a removed text entered the scene');
    },
  };
}
