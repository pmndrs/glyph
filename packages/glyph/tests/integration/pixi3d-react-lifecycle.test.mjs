/** `@pmndrs/glyph/pixi3d/react` on a `@pixi/react` root: one retained text per component, balanced across remounts. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { after } from 'node:test';
import {
  Component,
  Fragment,
  StrictMode,
  Suspense,
  createElement,
  startTransition,
  use,
  useLayoutEffect,
  useState,
} from 'react';

import { Mesh3D } from '@pixi/3d';
import { bitmap, createFontStack, glyph, msdf, span, txt } from '@pmndrs/glyph';
import { definePixi3DConfig, Pixi3DText, Pixi3DTextMaterial } from '@pmndrs/glyph/pixi3d';

import { mountPixi } from '../support/pixi-react-host.mjs';

const { GlyphErrorBoundary, GlyphProvider, Text } = await import('@pmndrs/glyph/pixi3d/react');
const pixiSupportsActivity = (await import('@pixi/react')).supportsActivity === true;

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

test('changing material or pixelSnapping updates the retained text', async () => {
  const font = await bitmapFace();
  await font.load();
  const texts = collector();
  const render = (props, content = 'Ag') => provided(createElement(Text, { font, ref: texts.ref, ...props }, content));
  const host = await mountPixi(render({}));
  try {
    const text = texts.last();
    const [plain] = meshes(text);
    const material = new Pixi3DTextMaterial({});
    await host.render(render({ material }));
    assert.equal(texts.seen.length, 1, 'the same text takes the material');
    assert.equal(text.material, material);
    assert.notEqual(meshes(text)[0], plain, 'its draws are rebuilt with it');
    const style = { fontSize: 32 };
    await host.render(render({ material, pixelSnapping: true, style }, 'Wy'));
    assert.equal(texts.seen.length, 1);
    assert.equal(text.pixelSnapping, true);
    assert.equal(text.material, material);
    assert.equal(text.text, 'Wy');
    assert.equal(text.style, style);
    await host.render(render({}, 'Wy'));
    assert.equal(text.material, undefined, 'a removed prop restores the default');
    assert.equal(text.pixelSnapping, false);
    assert.equal(text.disposed, false);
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

test('Text can mount after the caller retries a failed FontFace load', async (context) => {
  context.mock.method(console, 'error', () => undefined);
  const source = new Blob([await readFile(bitmapFixture)]);
  let reads = 0;
  source.arrayBuffer = () => {
    reads += 1;
    return reads === 1 ? Promise.reject(new Error('font read failed')) : Blob.prototype.arrayBuffer.call(source);
  };
  const font = glyph.fontFace(source, { format: bitmap({ strikes: [16] }) });
  const texts = collector();
  const caught = [];
  const tree = (key) =>
    createElement(Boundary, { key, caught }, provided(createElement(Text, { font, ref: texts.ref }, 'Ag')));
  const host = await mountPixi(tree('first'));
  try {
    await host.settle();
    assert.ok(caught[0] instanceof Error);
    assert.equal(reads, 1);
    assert.equal(texts.seen.length, 0);

    await font.load();
    assert.equal(font.isLoaded(), true);
    await host.render(tree('recovered'));
    assert.equal(texts.last()?.text, 'Ag');
    assert.equal(reads, 2);
  } finally {
    await host.unmount();
    font.dispose();
  }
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
  } finally {
    await host.unmount();
    font.dispose();
  }
});

test('an option refused on the first mount reaches a boundary that mounts with the text, once', async (context) => {
  context.mock.method(console, 'error', () => undefined);
  const font = await bitmapFace();
  await font.load();
  try {
    for (const wrapper of [Fragment, StrictMode]) {
      for (const suspended of [false, true]) {
        const gate = suspended ? Promise.withResolvers() : undefined;
        const caught = [];
        const sibling = collector();
        const host = await mountPixi(
          createElement(
            wrapper,
            null,
            createElement(
              GlyphErrorBoundary,
              { fallback: null, onError: (error) => caught.push(error) },
              createElement(
                Suspense,
                { fallback: null },
                createElement(Gate, { pending: gate?.promise }),
                provided(createElement(Text, { font, style: { fontSize: -1 } }, 'Ag')),
              ),
            ),
            createElement('pixiContainer3D', { ref: sibling.ref }),
          ),
        );
        if (suspended) {
          assert.equal(caught.length, 0);
          gate.resolve();
          await host.settle(gate.promise);
        }
        assert.equal(caught.length, 1);
        assert.match(caught[0].message, /^text style fontSize must be /);
        assert.notEqual(sibling.last().parent, null);
        await host.unmount();
      }
    }
  } finally {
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
    const style = { fontSize: 32 };
    release();
    await host.render(tree(undefined, style));
    assert.deepEqual(texts.seen, [text, text], 'the same text is shown again');
    assert.equal(text.text, 'Edited');
    assert.equal(text.style, style);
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

test('a text shown in a transition waits for each of its fonts, and React has nothing to recover from', async (context) => {
  const logged = context.mock.method(console, 'error', () => undefined);
  const release = [];
  const gated = async (fixture, format) => {
    const blob = new Blob([await readFile(fixture)]);
    const opened = new Promise((resolve) => void release.push(resolve));
    blob.arrayBuffer = () => opened.then(() => Blob.prototype.arrayBuffer.call(blob));
    return glyph.fontFace(blob, { format });
  };
  const faces = [await gated(bitmapFixture, bitmap({ strikes: [16] })), await gated(msdfFixture, msdf)];
  const caught = [];
  let show;
  function Page() {
    const [page, setPage] = useState(null);
    useLayoutEffect(() => void (show = setPage), []);
    return page;
  }
  const host = await mountPixi(provided(createElement(Boundary, { caught }, createElement(Page))));
  let text;
  // Outside `act`, React replays the suspended render once the font it waits for has loaded.
  globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  try {
    const shown = new Promise((resolve) => {
      const ref = (value) => value && resolve((text = value));
      startTransition(() => show(createElement(Text, { font: faces[0], ref }, txt`A${span(faces[1])`g`}`)));
    });
    await new Promise((resolve) => setImmediate(resolve));
    release[0]();
    await faces[0].load();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(text, undefined, 'the second font is still loading');
    release[1]();
    await shown;
  } finally {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  }
  await host.settle();
  assert.deepEqual(caught, []);
  assert.ok(text.measure().glyphCount > 0);
  assert.equal(logged.mock.callCount(), 0);
  await host.unmount();
  for (const face of faces) face.dispose();
});

test('a font stack or span naming faces suspends the text until every face has loaded', async () => {
  const latin = await bitmapFace();
  await latin.load();
  const gates = [Promise.withResolvers(), Promise.withResolvers()];
  const gated = (gate, bytes) =>
    new (class extends Blob {
      async arrayBuffer() {
        await gate.promise;
        return super.arrayBuffer();
      }
    })([bytes]);
  const msdfBytes = await readFile(msdfFixture);
  const fallback = glyph.fontFace(gated(gates[0], msdfBytes), { format: msdf });
  const spanFace = glyph.fontFace(gated(gates[1], msdfBytes), { format: msdf });
  const texts = collector();
  const stack = createFontStack(latin, fallback);
  const tree = (children) =>
    provided(
      createElement(Suspense, { fallback: null }, createElement(Text, { font: stack, ref: texts.ref }, children)),
    );
  const host = await mountPixi(tree('Ag'));
  try {
    assert.equal(texts.seen.length, 0, 'the text waits for the stack face it has not loaded');
    gates[0].resolve();
    await host.settle(fallback.load());
    const text = texts.last();
    assert.equal(text.font, stack);
    assert.equal(new Set(text.glyphs().glyphFontSlots.subarray(0, text.glyphs().glyphCount)).size, 1);

    await host.render(tree(txt`A${span(spanFace)`g`}`));
    assert.equal(text.text, 'Ag', 'a span face still loading suspends the text before it is written');
    gates[1].resolve();
    await host.settle(spanFace.load());
    assert.equal(texts.last(), text);
    assert.equal(text.text.text, 'Ag');
    assert.equal(text.disposed, false);
  } finally {
    for (const gate of gates) gate.resolve();
    await host.unmount();
    latin.dispose();
    fallback.dispose();
    spanFace.dispose();
  }
});

test('StrictMode effect replay leaves one text and final removal disposes it', async () => {
  const font = await bitmapFace();
  await font.load();
  const texts = collector();
  // React double-invokes effects for a StrictMode subtree added after its root's first render.
  const host = await mountPixi(provided());
  try {
    await host.render(createElement(StrictMode, null, provided(createElement(Text, { font, ref: texts.ref }, 'Ag'))));
    assert.equal(texts.seen.length, 2);
    const [first, second] = texts.seen;
    if (pixiSupportsActivity) {
      assert.equal(first, second, 'insertion-effect lifetime survives StrictMode replay');
    } else {
      assert.notEqual(first, second);
      assert.equal(first.disposed, true);
    }
    assert.equal(second.disposed, false);
    assert.equal(second.parent.children.length, 1);
    await host.unmount();
    assert.equal(second.disposed, true);
  } finally {
    await host.unmount();
    font.dispose();
  }
});
