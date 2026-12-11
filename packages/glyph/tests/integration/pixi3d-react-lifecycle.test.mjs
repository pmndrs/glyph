/** `@pmndrs/glyph/pixi3d/react` on a `@pixi/react` root: one retained text per component, balanced across remounts. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { after } from 'node:test';
import { Component, StrictMode, Suspense, createElement, use, useLayoutEffect } from 'react';

import { Container3D, Mesh3D } from '@pixi/3d';
import { UPDATE_PRIORITY } from 'pixi.js';
import { bitmap, glyph, msdf, span, txt } from '@pmndrs/glyph';
import { definePixi3DConfig, Pixi3DText, Pixi3DTextMaterial } from '@pmndrs/glyph/pixi3d';

import { mountPixi } from '../support/pixi-react-host.mjs';

const { GlyphProvider, Text } = await import('@pmndrs/glyph/pixi3d/react');

const bitmapFixture = new URL('../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb', import.meta.url);
const msdfFixture = new URL('../../../../apps/typegpu-hello-world/assets/inter-latin.font.glb', import.meta.url);

await glyph.init({ wasm: await readFile(new URL('../../dist/text-shaper.wasm', import.meta.url)) });
const handle = glyph.handle('pixi3d:react-lifecycle', definePixi3DConfig());
after(() => handle.dispose());

const bitmapFace = async () =>
  glyph.fontFace(new Blob([await readFile(bitmapFixture)]), { format: bitmap({ strikes: [16] }) });
const provided = (...children) => createElement(GlyphProvider, { handle }, ...children);
const meshes = (text) => text.children.filter((child) => child instanceof Mesh3D);
/** Collects every node a ref callback receives, in order, and counts the times it was cleared. */
const collector = () => {
  const seen = [];
  const state = {
    seen,
    cleared: 0,
    ref: (value) => void (value === null ? (state.cleared += 1) : seen.push(value)),
    last: () => seen.at(-1),
  };
  return state;
};
/** Suspends its boundary while `pending` is a promise. */
function Gate({ pending }) {
  if (pending !== undefined) use(pending);
  return null;
}

class Boundary extends Component {
  state = { error: undefined };
  static getDerivedStateFromError(error) {
    return { error };
  }
  render() {
    if (this.state.error === undefined) return this.props.children;
    this.props.caught.push(this.state.error);
    return null;
  }
}

test('Text mounts one Pixi3DText in a Container3D that takes its other props', async () => {
  const font = await bitmapFace();
  await font.load();
  const texts = collector();
  const host = await mountPixi(provided(createElement(Text, { font, ref: texts.ref, label: 'holder', x: 3 }, 'Hi')));
  try {
    assert.equal(texts.seen.length, 1);
    const text = texts.last();
    assert.ok(text instanceof Pixi3DText);
    assert.equal(text.text, 'Hi');
    const holder = text.parent;
    assert.ok(holder instanceof Container3D);
    assert.equal(holder.label, 'holder');
    assert.equal(holder.x, 3);
    assert.deepEqual(holder.children, [text]);
    assert.equal(text.x, 0, 'pass-through props move the holder, not the text');
  } finally {
    await host.unmount();
    font.dispose();
  }
});

test('Text joins the strings and numbers of its JSX body and passes formatted text through', async () => {
  const font = await bitmapFace();
  await font.load();
  const joined = collector();
  const formatted = collector();
  const content = txt`plain ${span({ color: '#ff0000' })`red`}`;
  const host = await mountPixi(
    provided(
      createElement(Text, { font, ref: joined.ref }, 'Score ', 5, null, false, '!'),
      createElement(Text, { font, ref: formatted.ref }, content),
    ),
  );
  try {
    assert.equal(joined.last().text, 'Score 5!');
    assert.equal(formatted.last().text, content);
  } finally {
    await host.unmount();
    font.dispose();
  }
});

test('Text shapes on the ticker of its Application while it is mounted', async () => {
  const font = await bitmapFace();
  await font.load();
  const texts = collector();
  const host = await mountPixi(
    provided(createElement(Text, { font, ref: texts.ref }, 'Ag'), createElement(Text, { font }, 'second')),
  );
  try {
    assert.equal(host.ticker.count, 1, 'every text of one Application shares one listener');
    assert.equal(meshes(texts.last()).length, 0, 'nothing is drawn before the first shape');
    const order = [];
    const observe = (phase) => () => order.push([phase, meshes(texts.last()).length > 0]);
    const beforeShape = observe('useTick');
    const atRender = observe('render');
    host.ticker.add(beforeShape, undefined, UPDATE_PRIORITY.NORMAL);
    host.ticker.add(atRender, undefined, UPDATE_PRIORITY.LOW);
    await host.tick();
    host.ticker.remove(beforeShape);
    host.ticker.remove(atRender);
    assert.deepEqual(
      order,
      [
        ['useTick', false],
        ['render', true],
      ],
      'shaping runs after the default priority and ahead of the render',
    );
    assert.ok(meshes(texts.last()).length > 0);
    await host.render(provided(createElement(Text, { font, ref: texts.ref }, 'Ag')));
    assert.equal(host.ticker.count, 1);
  } finally {
    await host.unmount();
    font.dispose();
  }
  assert.equal(host.ticker.count, 0, 'the last text to unmount removes the listener');
});

test('a render writes the props it changed to the retained text and restores the ones it removed', async () => {
  const font = await bitmapFace();
  await font.load();
  const texts = collector();
  const render = (props, content) => provided(createElement(Text, { font, ref: texts.ref, ...props }, content));
  const style = { fontSize: 32 };
  const host = await mountPixi(render({ style }, 'one'));
  try {
    const text = texts.last();
    const defaultRatio = text.rasterPixelRatio;
    assert.equal(text.style, style);
    await host.render(render({ style, rasterPixelRatio: defaultRatio * 2 }, 'two'));
    assert.equal(text.text, 'two');
    assert.equal(text.style, style);
    assert.equal(text.rasterPixelRatio, defaultRatio * 2);
    await host.render(render({}, 'two'));
    assert.notEqual(text.style, style, 'a removed style returns to the default');
    assert.equal(text.rasterPixelRatio, defaultRatio);
    assert.equal(texts.seen.length, 1, 'every render reached the same text');
    assert.equal(text.disposed, false);
  } finally {
    await host.unmount();
    font.dispose();
  }
});

test('changing material or pixelSnapping replaces the text, which fixes both at construction', async () => {
  const font = await bitmapFace();
  await font.load();
  const texts = collector();
  const render = (props, content = 'Ag') => provided(createElement(Text, { font, ref: texts.ref, ...props }, content));
  const host = await mountPixi(render({}));
  try {
    const first = texts.last();
    const material = new Pixi3DTextMaterial({});
    await host.render(render({ material }));
    const second = texts.last();
    assert.notEqual(second, first);
    assert.equal(first.disposed, true);
    assert.equal(first.parent, null);
    assert.equal(second.material, material);
    // The same render changes options the old text could have taken: they reach the new text only.
    const style = { fontSize: 32 };
    await host.render(render({ material, pixelSnapping: true, style }, 'Wy'));
    const third = texts.last();
    assert.notEqual(third, second);
    assert.equal(second.disposed, true);
    assert.equal(third.pixelSnapping, true);
    assert.equal(third.material, material);
    assert.equal(third.text, 'Wy');
    assert.equal(third.style, style);
  } finally {
    await host.unmount();
    font.dispose();
  }
});

test('Text suspends until its font has loaded', async () => {
  const font = await bitmapFace();
  const texts = collector();
  const fallbacks = collector();
  assert.equal(font.isLoaded(), false);
  const host = await mountPixi(
    provided(
      createElement(
        Suspense,
        { fallback: createElement('pixiContainer3D', { ref: fallbacks.ref, label: 'fallback' }) },
        createElement(Text, { font, ref: texts.ref }, 'Ag'),
      ),
    ),
  );
  try {
    assert.equal(fallbacks.seen.length, 1, 'the fallback showed while the font loaded');
    await host.settle(font.load());
    assert.equal(font.isLoaded(), true);
    assert.ok(texts.last() instanceof Pixi3DText);
    assert.equal(fallbacks.last().parent, null);
  } finally {
    await host.unmount();
    font.dispose();
  }
});

test('a font that fails to load reaches the error boundary, and stays failed', async (context) => {
  // The root reports a caught error through `console.error`.
  context.mock.method(console, 'error', () => undefined);
  const font = glyph.fontFace(new Blob([new Uint8Array([1, 2, 3, 4])]), { format: msdf });
  const caught = [];
  const texts = collector();
  const host = await mountPixi(
    createElement(Boundary, { caught }, provided(createElement(Text, { font, ref: texts.ref }, 'Ag'))),
  );
  try {
    await host.settle(font.load());
    assert.ok(caught.length > 0);
    assert.ok(caught[0] instanceof Error);
    assert.equal(texts.seen.length, 0);
    // A new boundary meets the same failure: the component starts no second load of its own.
    const again = [];
    await host.render(
      createElement(Boundary, { key: 'again', caught: again }, provided(createElement(Text, { font }, 'Ag'))),
    );
    assert.equal(again[0], caught[0]);
  } finally {
    await host.unmount();
    font.dispose();
  }
});

test('unmounting disposes the text, and mounting again builds a new one', async () => {
  const font = await bitmapFace();
  await font.load();
  const texts = collector();
  const tree = () => provided(createElement(Text, { font, ref: texts.ref }, 'Ag'));
  const host = await mountPixi(tree());
  const first = texts.last();
  const holder = first.parent;
  await host.tick();
  const drawn = meshes(first);
  assert.ok(drawn.length > 0);
  await host.render(provided());
  assert.equal(first.disposed, true);
  assert.equal(first.parent, null);
  assert.equal(holder.destroyed, true);
  assert.equal(host.ticker.count, 0);
  assert.ok(
    drawn.every((mesh) => mesh.destroyed),
    'the last text to unmount releases its meshes without a tick',
  );
  await host.render(tree());
  const second = texts.last();
  assert.notEqual(second, first);
  assert.equal(second.disposed, false);
  assert.equal(host.ticker.count, 1);
  await host.unmount();
  font.dispose();
  assert.equal(second.disposed, true);
  assert.equal(host.ticker.count, 0);
});

test('Text draws without a provider, and under a provider that names a root of the default handle', async () => {
  const face = glyph.fontFace(new Blob([await readFile(msdfFixture)]), { format: msdf });
  await face.load();
  const unprovided = collector();
  const named = collector();
  const host = await mountPixi([
    createElement(Text, { key: 'default', font: face, ref: unprovided.ref }, 'Ag'),
    createElement(
      GlyphProvider,
      { key: 'named', handle: 'hud' },
      createElement(Text, { font: face, ref: named.ref }, 'Ag'),
    ),
  ]);
  try {
    assert.ok(unprovided.last() instanceof Pixi3DText);
    assert.ok(named.last() instanceof Pixi3DText);
    await host.tick();
    assert.ok(meshes(unprovided.last()).length > 0);
    assert.ok(meshes(named.last()).length > 0);
  } finally {
    await host.unmount();
    face.dispose();
  }
});

test('Text refuses a formatted text or an element among joined children', async (context) => {
  context.mock.method(console, 'error', () => undefined);
  const font = await bitmapFace();
  await font.load();
  const caught = [];
  const host = await mountPixi(
    createElement(Boundary, { caught }, provided(createElement(Text, { font }, 'Total: ', txt`formatted`))),
  );
  try {
    assert.ok(caught[0] instanceof TypeError);
    assert.match(caught[0].message, /children must be text, numbers, or one formatted text/u);
  } finally {
    await host.unmount();
    font.dispose();
  }
});

test('Text starts shaping once its Application has initialised', async () => {
  const font = await bitmapFace();
  await font.load();
  const texts = collector();
  const tree = () => provided(createElement(Text, { font, ref: texts.ref }, 'Ag'));
  const host = await mountPixi(tree(), { initialised: false });
  try {
    assert.ok(texts.last() instanceof Pixi3DText);
    assert.equal(host.ticker.count, 0);
    await host.initialise(tree());
    assert.equal(host.ticker.count, 1);
    assert.equal(texts.seen.length, 1);
  } finally {
    await host.unmount();
    font.dispose();
  }
});

test('a refusal thrown by glyph.shape() is reported uncaught, and the tick goes on to its render', async (context) => {
  const font = await bitmapFace();
  await font.load();
  const host = await mountPixi(provided(createElement(Text, { font }, 'Ag')));
  const reported = [];
  let rendered = 0;
  const render = () => void (rendered += 1);
  host.ticker.add(render, undefined, UPDATE_PRIORITY.LOW);
  globalThis.reportError = (error) => void reported.push(error);
  try {
    const refusal = new Error('refused');
    const shape = context.mock.method(glyph, 'shape', () => {
      throw refusal;
    });
    await host.tick();
    shape.mock.restore();
    assert.deepEqual(reported, [refusal]);
    assert.equal(rendered, 1);
    await host.tick();
    assert.equal(reported.length, 1);
    assert.equal(rendered, 2);
  } finally {
    delete globalThis.reportError;
    host.ticker.remove(render);
    await host.unmount();
    font.dispose();
  }
});

test('an option the text refuses reaches the error boundary and ends the text', async (context) => {
  context.mock.method(console, 'error', () => undefined);
  const font = await bitmapFace();
  await font.load();
  const caught = [];
  const texts = collector();
  const tree = (props) =>
    createElement(Boundary, { caught }, provided(createElement(Text, { font, ref: texts.ref, ...props }, 'Ag')));
  const host = await mountPixi(tree({}));
  try {
    const text = texts.last();
    await host.render(tree({ rasterPixelRatio: -1 }));
    assert.equal(caught[0]?.name, 'GlyphInputError');
    assert.equal(text.disposed, true);
    assert.equal(host.ticker.count, 0);
  } finally {
    await host.unmount();
    font.dispose();
  }
});

test('a text hidden by its Suspense boundary is kept, and shown again with the options of that render', async () => {
  const font = await bitmapFace();
  await font.load();
  const texts = collector();
  const tree = (pending, style) =>
    provided(
      createElement(
        Suspense,
        { fallback: null },
        createElement(Text, { font, ref: texts.ref, ...(style === undefined ? {} : { style }) }, 'Ag'),
        createElement(Gate, { pending }),
      ),
    );
  const host = await mountPixi(tree());
  try {
    const text = texts.last();
    text.replace(0, 2, 'Edited');
    let release;
    const pending = new Promise((resolve) => {
      release = resolve;
    });
    await host.render(tree(pending));
    assert.equal(text.disposed, false, 'a sibling that suspends hides the text');
    assert.equal(texts.cleared, 1, 'the ref is empty while the text is hidden');
    assert.equal(host.ticker.count, 0);
    const style = { fontSize: 32 };
    release();
    await host.render(tree(undefined, style));
    assert.deepEqual(texts.seen, [text, text], 'the same text is shown again');
    assert.equal(text.text, 'Edited');
    assert.equal(text.style, style);
    assert.equal(host.ticker.count, 1);
  } finally {
    await host.unmount();
    font.dispose();
  }
});

test('a font that is still loading suspends the text it replaces a font on, and reaches the same text', async () => {
  const first = await bitmapFace();
  await first.load();
  const second = await bitmapFace();
  const texts = collector();
  const tree = (font) =>
    provided(createElement(Suspense, { fallback: null }, createElement(Text, { font, ref: texts.ref }, 'Ag')));
  const host = await mountPixi(tree(first));
  try {
    const text = texts.last();
    assert.equal(second.isLoaded(), false);
    await host.render(tree(second));
    await host.settle(second.load());
    assert.equal(second.isLoaded(), true);
    assert.equal(texts.last(), text);
    assert.equal(text.disposed, false);
    assert.equal(text.font, second);
    // The first font is free to go: nothing rebuilds the text from the options it was mounted with.
    first.dispose();
    await host.render(tree(second));
    assert.equal(text.disposed, false);
  } finally {
    await host.unmount();
    second.dispose();
  }
});

test("the caller's ref holds the new text in the layout effects of the commit that replaces it", async () => {
  const font = await bitmapFace();
  await font.load();
  const observed = [];
  let held = null;
  const hold = (value) => {
    held = value;
  };
  function Probe({ material }) {
    useLayoutEffect(() => {
      observed.push(held?.material);
    });
    return createElement(Text, { font, ref: hold, ...(material === undefined ? {} : { material }) }, 'Ag');
  }
  const host = await mountPixi(provided(createElement(Probe, {})));
  try {
    const material = new Pixi3DTextMaterial({});
    await host.render(provided(createElement(Probe, { material })));
    assert.equal(observed.length, 2);
    assert.notEqual(observed[0], material);
    assert.equal(observed[1], material, 'the commit that replaces the text hands the new one over');
  } finally {
    await host.unmount();
    font.dispose();
  }
});

test('StrictMode mounts the text twice and leaves one', async () => {
  const font = await bitmapFace();
  await font.load();
  const texts = collector();
  // React double-invokes effects for a StrictMode subtree added after its root's first render.
  const host = await mountPixi(provided());
  try {
    await host.render(createElement(StrictMode, null, provided(createElement(Text, { font, ref: texts.ref }, 'Ag'))));
    assert.equal(texts.seen.length, 2);
    const [first, second] = texts.seen;
    assert.notEqual(first, second);
    assert.equal(first.disposed, true);
    assert.equal(second.disposed, false);
    assert.equal(second.parent.children.length, 1);
    assert.equal(host.ticker.count, 1);
    await host.unmount();
    assert.equal(second.disposed, true);
    assert.equal(host.ticker.count, 0);
  } finally {
    await host.unmount();
    font.dispose();
  }
});
