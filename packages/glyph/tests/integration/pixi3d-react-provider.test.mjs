/** `@pmndrs/glyph/pixi3d/react` provider font tables, string fonts, Suspense and error fallbacks, and the font hooks. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { after } from 'node:test';
import { Component, StrictMode, Suspense, act, createElement, useLayoutEffect } from 'react';

import { bitmap, glyph, GlyphFontError, msdf, slug } from '@pmndrs/glyph';
import { definePixi3DConfig, Pixi3DText } from '@pmndrs/glyph/pixi3d';

import { mountPixi } from '../support/pixi-react-host.mjs';

const { GlyphProvider, Text, useBitmap, useFont, useMsdf, useSlug } = await import('@pmndrs/glyph/pixi3d/react');

const bitmapFixture = new URL('../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb', import.meta.url);
const multiFormatFixture = new URL('../../../../apps/r3f-hello-world/assets/inter-latin.font.glb', import.meta.url);
const bitmapBytes = await readFile(bitmapFixture);
const multiFormatBytes = await readFile(multiFormatFixture);
const strikes = { strikes: [16] };

await glyph.init({ wasm: await readFile(new URL('../../dist/text-shaper.wasm', import.meta.url)) });
const handle = glyph.handle('pixi3d:react-provider', definePixi3DConfig());
after(() => handle.dispose());

const bitmapBlob = () => new Blob([bitmapBytes]);
const arrayBufferOf = (bytes) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
const collector = () => {
  const seen = [];
  return { seen, ref: (value) => void (value !== null && seen.push(value)), last: () => seen.at(-1) };
};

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

/** A Suspense fallback whose `state.node` is its node while it is shown and `null` once the boundary shows its content. */
const fallbackNode = () => {
  const state = { node: null };
  return { state, element: createElement('pixiContainer3D', { ref: (node) => void (state.node = node) }) };
};

/** Every FontFace `glyph.fontFace()` creates until `restore()`. */
function captureCreatedFontFaces() {
  const fontFace = glyph.fontFace;
  const faces = [];
  glyph.fontFace = function capturedFontFace(...args) {
    const face = Reflect.apply(fontFace, glyph, args);
    faces.push(face);
    return face;
  };
  return {
    faces,
    restore() {
      glyph.fontFace = fontFace;
    },
  };
}

test('a provider font table names faces for Text, owns the ones it declares, and borrows the rest', async () => {
  const borrowed = glyph.fontFace(bitmapBlob(), { format: bitmap(strikes) });
  await borrowed.load();
  const global = glyph.fontFace(bitmapBlob(), { family: 'Pixi3DReactGlobal', format: bitmap(strikes) });
  await global.load();
  const source = bitmapBlob();
  const created = captureCreatedFontFaces();
  const declared = collector();
  const lent = collector();
  const catalogued = collector();
  const unprovided = collector();
  // An inline table: StrictMode's second render and every update pass an equal table, not the same object.
  const tree = () =>
    createElement(
      StrictMode,
      null,
      createElement(
        GlyphProvider,
        { handle, fontFaces: { Inter: { src: source, format: bitmap(strikes) }, Lent: borrowed } },
        createElement(Text, { font: 'Inter', ref: declared.ref }, 'declared'),
        createElement(Text, { font: 'Lent', ref: lent.ref }, 'borrowed'),
        createElement(Text, { font: 'Pixi3DReactGlobal', ref: catalogued.ref }, 'global'),
      ),
      createElement(Text, { font: 'Pixi3DReactGlobal', ref: unprovided.ref }, 'no provider'),
    );
  let host;
  try {
    host = await mountPixi(tree());
    assert.equal(created.faces.length, 1, 'StrictMode declares the table once');
    const [owned] = created.faces;
    await host.settle(owned.load());
    await host.render(tree());
    assert.equal(created.faces.length, 1, 'an equal table keeps the faces it declared');
    assert.ok(declared.last() instanceof Pixi3DText);
    assert.equal(declared.last().font, owned);
    assert.equal(lent.last().font, borrowed);
    assert.equal(catalogued.last().font, global, 'a name the table lacks resolves as a FontFace family');
    assert.equal(unprovided.last().font, global, 'a text with no provider resolves families too');
    await host.unmount();
    host = undefined;
    await Promise.resolve();
    assert.equal(owned.disposed, true, 'the provider disposes the faces it declared');
    assert.equal(borrowed.disposed, false, 'and leaves the FontFaces it borrowed');
  } finally {
    created.restore();
    await host?.unmount();
    borrowed.dispose();
    global.dispose();
  }
});

test('a provider shows its fallback while a named face loads, then the text', async () => {
  const read = Promise.withResolvers();
  class DeferredBlob extends Blob {
    arrayBuffer() {
      return read.promise;
    }
  }
  const face = glyph.fontFace(new DeferredBlob([]), { format: bitmap(strikes) });
  const loading = fallbackNode();
  const texts = collector();
  const host = await mountPixi(
    createElement(
      GlyphProvider,
      { handle, fontFaces: { Later: face }, fallback: loading.element },
      createElement(Text, { font: 'Later', ref: texts.ref }, 'Ag'),
    ),
  );
  try {
    assert.notEqual(loading.state.node, null, 'the fallback shows while the face loads');
    assert.equal(texts.seen.length, 0);
    read.resolve(arrayBufferOf(bitmapBytes));
    await host.settle(face.load());
    assert.equal(loading.state.node, null, 'the loaded text replaces the fallback');
    assert.equal(texts.last()?.font, face);
  } finally {
    await host.unmount();
    face.dispose();
  }
});

test('errorFallback shows a GlyphFontError until dismiss retries the repaired children', async (context) => {
  // The root reports a caught error through `console.error`.
  context.mock.method(console, 'error', () => undefined);
  const failures = [];
  let dismiss;
  const texts = collector();
  const tree = () =>
    createElement(
      GlyphProvider,
      {
        handle,
        errorFallback: (error, retry) => {
          failures.push(error);
          dismiss = retry;
          return null;
        },
      },
      createElement(Text, { font: 'Pixi3DReactDeclaredLater', ref: texts.ref }, 'Ag'),
    );
  const host = await mountPixi(tree());
  let face;
  try {
    assert.ok(failures[0] instanceof GlyphFontError);
    assert.equal(failures[0].reason, 'FONT_FACE_NOT_FOUND');
    assert.equal(texts.seen.length, 0);
    await host.render(tree());
    assert.equal(texts.seen.length, 0, 'a render keeps the fallback until it is dismissed');

    face = glyph.fontFace(bitmapBlob(), { family: 'Pixi3DReactDeclaredLater', format: bitmap(strikes) });
    await face.load();
    await act(() => dismiss());
    assert.equal(texts.last()?.font, face, 'dismiss mounts the children again');
  } finally {
    await host.unmount();
    face?.dispose();
  }
});

test('errorFallback passes on an error that is not a font failure', async (context) => {
  context.mock.method(console, 'error', () => undefined);
  const failure = new TypeError('not a font failure');
  function Broken() {
    throw failure;
  }
  const caught = [];
  let fallbacks = 0;
  const host = await mountPixi(
    createElement(
      Boundary,
      { caught },
      createElement(GlyphProvider, { handle, errorFallback: () => void (fallbacks += 1) }, createElement(Broken)),
    ),
  );
  try {
    assert.equal(caught[0], failure);
    assert.equal(fallbacks, 0);
  } finally {
    await host.unmount();
  }
});

test('a nested provider replaces the handle and the aliases of the outer one', async (context) => {
  context.mock.method(console, 'error', () => undefined);
  const outerFace = glyph.fontFace(bitmapBlob(), { format: bitmap(strikes) });
  const innerFace = glyph.fontFace(bitmapBlob(), { format: bitmap(strikes) });
  await Promise.all([outerFace.load(), innerFace.load()]);
  const hud = handle('nested-hud');
  const outer = collector();
  const inner = collector();
  const hidden = [];
  const host = await mountPixi(
    createElement(
      GlyphProvider,
      { handle, fontFaces: { Inter: outerFace, Outer: outerFace } },
      createElement(Text, { font: 'Inter', ref: outer.ref }, 'outer'),
      createElement(
        GlyphProvider,
        { handle: hud, fontFaces: { Inter: innerFace }, errorFallback: (error) => void hidden.push(error) },
        createElement(Text, { font: 'Inter', ref: inner.ref }, 'inner'),
        createElement(Text, { font: 'Outer' }, 'not visible here'),
      ),
    ),
  );
  try {
    assert.equal(outer.last().font, outerFace);
    assert.equal(hidden[0]?.reason, 'FONT_FACE_NOT_FOUND', 'an outer alias is not a name inside the inner provider');
    await host.render(
      createElement(
        GlyphProvider,
        { handle, fontFaces: { Inter: outerFace, Outer: outerFace } },
        createElement(Text, { font: 'Inter', ref: outer.ref }, 'outer'),
        createElement(
          GlyphProvider,
          { handle: hud, fontFaces: { Inter: innerFace } },
          createElement(Text, { font: 'Inter', ref: inner.ref }, 'inner'),
        ),
      ),
    );
    assert.equal(inner.last().font, innerFace, 'the inner alias shadows the outer one');
    // A root ends the texts drawn through it, and only those.
    hud.dispose();
    assert.equal(inner.last().disposed, true, 'the inner text draws through the inner root');
    assert.equal(outer.last().disposed, false, 'the outer text draws through the outer handle');
  } finally {
    await host.unmount();
    outerFace.dispose();
    innerFace.dispose();
  }
});

test('a provider refuses a new handle or font table, and keeps an equal table', async (context) => {
  context.mock.method(console, 'error', () => undefined);
  const source = bitmapBlob();
  const caught = [];
  const tree = (props) =>
    createElement(
      Boundary,
      { caught },
      createElement(GlyphProvider, { handle, fontFaces: { Inter: source }, ...props }),
    );
  const host = await mountPixi(tree({}));
  try {
    await host.render(tree({ fontFaces: { Inter: { src: source } } }));
    assert.deepEqual(caught, [], 'a table that declares the same faces is the same table');
    await host.render(tree({ fontFaces: { Inter: bitmapBlob() } }));
    assert.match(caught[0]?.message, /GlyphProvider handle and fontFaces are immutable/u);
  } finally {
    await host.unmount();
  }
  const replaced = [];
  const handleTree = (selected) =>
    createElement(Boundary, { caught: replaced }, createElement(GlyphProvider, { handle: selected }));
  const second = await mountPixi(handleTree(handle));
  try {
    await second.render(handleTree(handle('replacement')));
    assert.match(replaced[0]?.message, /GlyphProvider handle and fontFaces are immutable/u);
  } finally {
    await second.unmount();
  }
});

/** A Text drawing the face `useBitmap` loads, recorded under `name` while it is mounted. */
function BitmapFontText({ input, name, observed }) {
  const font = useBitmap(input, strikes);
  useLayoutEffect(() => {
    observed.set(name, font);
    return () => {
      if (observed.get(name) === font) observed.delete(name);
    };
  }, [font, name, observed]);
  return createElement(Text, { font }, name);
}

const bitmapFontTree = (input, observed, names) =>
  createElement(
    StrictMode,
    null,
    createElement(
      GlyphProvider,
      { handle, fallback: null },
      names.map((name) => createElement(BitmapFontText, { input, key: name, name, observed })),
    ),
  );

test('preload, StrictMode consumers, clear and remount share one hook font resource', async () => {
  const input = bitmapBlob();
  const observed = new Map();
  const created = captureCreatedFontFaces();
  let host;
  try {
    const preload = useBitmap.preload(input, strikes);
    assert.equal(
      useFont.preload(input, { format: bitmap(strikes) }),
      preload,
      'the convenience and generic hooks share one pending load',
    );
    await preload;
    assert.equal(useBitmap.preload(input, strikes), preload, 'the fulfilled preload stays stable');

    host = await mountPixi(bitmapFontTree(input, observed, ['first', 'second']));
    const [face] = created.faces;
    assert.equal(created.faces.length, 1, 'preload, renders and StrictMode share one declaration');
    assert.equal(observed.get('first'), face);
    assert.equal(observed.get('second'), face);
    assert.equal(face.isLoaded(), true);

    await host.render(bitmapFontTree(input, observed, ['second']));
    await Promise.resolve();
    assert.equal(face.disposed, false, 'removing one consumer leaves the face of its sibling');

    useBitmap.clear(input, strikes);
    await Promise.resolve();
    assert.equal(face.disposed, false, 'clear releases the shared load, not a mounted face');

    await host.unmount();
    host = undefined;
    await Promise.resolve();
    assert.equal(observed.size, 0);
    assert.equal(face.disposed, true, 'the last consumer to unmount disposes the cleared face');

    const retry = useBitmap.preload(input, strikes);
    assert.notEqual(retry, preload, 'clear evicts the fulfilled load');
    await retry;
    host = await mountPixi(bitmapFontTree(input, observed, ['retry']));
    assert.equal(created.faces.length, 2, 'the retry declares exactly one new face');
    assert.equal(observed.get('retry'), created.faces[1]);
    await host.unmount();
    host = undefined;
    useFont.clear(input, { format: bitmap(strikes) });
    await Promise.resolve();
    assert.equal(created.faces[1].disposed, true);
  } finally {
    created.restore();
    await host?.unmount();
    useBitmap.clear(input, strikes);
  }
});

test('a hook suspends its component until the face loads, without a preload', async () => {
  const read = Promise.withResolvers();
  class DeferredBlob extends Blob {
    arrayBuffer() {
      return read.promise;
    }
  }
  const input = new DeferredBlob([]);
  const observed = new Map();
  const loading = fallbackNode();
  const created = captureCreatedFontFaces();
  const host = await mountPixi(
    createElement(
      Suspense,
      { fallback: loading.element },
      createElement(BitmapFontText, { input, name: 'cold', observed }),
    ),
  );
  try {
    assert.notEqual(loading.state.node, null);
    read.resolve(arrayBufferOf(bitmapBytes));
    await host.settle(created.faces[0].load());
    assert.equal(loading.state.node, null);
    assert.equal(observed.get('cold'), created.faces[0]);
  } finally {
    created.restore();
    await host.unmount();
    useBitmap.clear(input, strikes);
  }
});

test('useMsdf and useSlug load their format of one source through the shared resource', async () => {
  const input = new Blob([multiFormatBytes]);
  const texts = collector();
  function Formats() {
    return [
      createElement(Text, { key: 'msdf', font: useMsdf(input), ref: texts.ref }, 'msdf'),
      createElement(Text, { key: 'slug', font: useSlug(input), ref: texts.ref }, 'slug'),
    ];
  }
  const faces = () => ({ msdf: texts.seen[0].font, slug: texts.seen[1].font });
  let host;
  try {
    const msdfLoad = useMsdf.preload(input);
    assert.equal(useFont.preload(input, { format: msdf }), msdfLoad);
    const slugLoad = useSlug.preload(input);
    assert.notEqual(slugLoad, msdfLoad, 'each format is its own resource');
    await Promise.all([msdfLoad, slugLoad]);
    host = await mountPixi(createElement(GlyphProvider, { handle }, createElement(Formats)));
    assert.equal(texts.seen.length, 2, 'a text draws each face');
    assert.equal(faces().msdf.format, msdf);
    assert.equal(faces().slug.format, slug);
    assert.equal(faces().msdf.isLoaded(), true);
    assert.equal(faces().slug.isLoaded(), true);
  } finally {
    await host?.unmount();
    useMsdf.clear(input);
    useSlug.clear(input);
  }
  await Promise.resolve();
  assert.equal(faces().msdf.disposed, true, 'the last consumer and clear release each face');
  assert.equal(faces().slug.disposed, true);
});

test('a rejected hook load stays for the error fallback until a preload retries it', async (context) => {
  context.mock.method(console, 'error', () => undefined);
  const input = new Blob([new Uint8Array([0])]);
  const config = { format: bitmap(strikes) };
  const created = captureCreatedFontFaces();
  function RejectedHookFont() {
    useFont(input, config);
    return null;
  }
  try {
    const failed = useFont.preload(input, config);
    assert.equal(useFont.preload(input, config), failed, 'concurrent callers share the failing load');
    const rejection = await failed.then(
      () => assert.fail('the invalid font must not load'),
      (error) => error,
    );
    assert.equal(created.faces[0].disposed, true, 'a rejected load keeps no face');
    let boundaryError;
    const host = await mountPixi(
      createElement(
        GlyphProvider,
        { handle, errorFallback: (error) => void (boundaryError = error) },
        createElement(RejectedHookFont),
      ),
    );
    await host.unmount();
    assert.equal(boundaryError, rejection, 'the render meets the same rejection without loading again');
    assert.equal(created.faces.length, 1);
    const retry = useFont.preload(input, config);
    assert.notEqual(retry, failed, 'a later preload replaces the rejected load');
    await assert.rejects(retry);
    assert.equal(created.faces.length, 2, 'and declares exactly one new face');
    useFont.clear(input, config);
  } finally {
    created.restore();
  }
});
