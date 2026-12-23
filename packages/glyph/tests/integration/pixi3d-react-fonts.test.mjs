/** `@pmndrs/glyph/pixi3d/react` font hooks and every `font` value `<Text>` takes, as `/react`'s tests hold them. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { after } from 'node:test';
import { StrictMode, Suspense, createElement, useLayoutEffect } from 'react';

import { bitmap, createFontStack, glyph, msdf, slug } from '@pmndrs/glyph';
import { definePixi3DConfig, Pixi3DText } from '@pmndrs/glyph/pixi3d';

import { loadFont } from '../../dist/loader.js';
import { mountPixi } from '../support/pixi-react-host.mjs';

const { GlyphProvider, Text, useBitmap, useFont, useMsdf, useSlug } = await import('@pmndrs/glyph/pixi3d/react');

const bitmapFixture = new URL('../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb', import.meta.url);
const iconSlugFixture = new URL(
  '../../../../benches/fixtures/rendering/font-awesome-free-6.7.2-slug.font.glb',
  import.meta.url,
);
const multiFormatFixture = new URL('../../../../apps/r3f-hello-world/assets/inter-latin.font.glb', import.meta.url);
const bitmapBytes = await readFile(bitmapFixture);
const multiFormatBytes = await readFile(multiFormatFixture);
const strikes = { strikes: [16] };

await glyph.init({ wasm: await readFile(new URL('../../dist/text-shaper.wasm', import.meta.url)) });
const handle = glyph.handle('pixi3d:react-fonts', definePixi3DConfig());
after(() => handle.dispose());

const arrayBufferOf = (bytes) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
const collector = () => {
  const seen = [];
  return { seen, ref: (value) => void (value !== null && seen.push(value)), last: () => seen.at(-1) };
};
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

/** A Text drawing the Font `useBitmap` leases, recorded under `name` while it is mounted. */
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
      Suspense,
      { fallback: null },
      names.map((name) => createElement(BitmapFontText, { input, key: name, name, observed })),
    ),
  );

test('preload, StrictMode consumers, clear, and remount share one font resource lifecycle', async () => {
  const input = new Blob([bitmapBytes]);
  const observed = new Map();
  const created = captureCreatedFontFaces();
  let host;
  try {
    const preload = useBitmap.preload(input, strikes);
    assert.equal(
      useFont.preload(input, { format: bitmap(strikes) }),
      preload,
      'the convenience and generic APIs share one pending operation',
    );
    await preload;
    assert.equal(useBitmap.preload(input, strikes), preload, 'the fulfilled preload remains stable');

    host = await mountPixi(bitmapFontTree(input, observed, ['first', 'second']));
    const first = observed.get('first');
    const second = observed.get('second');
    const [face] = created.faces;
    assert.ok(first !== undefined && second !== undefined && face !== undefined);
    assert.notEqual(first, second, 'each mounted consumer holds its own Font lease');
    assert.equal(first.raster, bitmap);
    assert.equal(created.faces.length, 1, 'preload, render retries, and StrictMode share one declaration');

    await host.render(bitmapFontTree(input, observed, ['second']));
    await Promise.resolve();
    assert.equal(first.disposed, true, 'an unmounted consumer releases its lease');
    assert.equal(second.disposed, false, 'removing one consumer leaves its sibling lease live');

    useBitmap.clear(input, strikes);
    await Promise.resolve();
    assert.equal(second.disposed, false, 'clear releases the Suspense owner, not a mounted lease');
    assert.equal(face.disposed, false, 'the mounted lease retains its source declaration');

    await host.unmount();
    host = undefined;
    await Promise.resolve();
    assert.equal(observed.size, 0);
    assert.equal(second.disposed, true, 'the final hook unmount releases its immutable Font lease');
    assert.equal(face.disposed, true, 'the final owner release disposes the first declaration');

    const retry = useBitmap.preload(input, strikes);
    assert.notEqual(retry, preload, 'clear evicts the fulfilled operation');
    await retry;
    host = await mountPixi(bitmapFontTree(input, observed, ['retry']));
    assert.ok(observed.has('retry'));
    assert.equal(created.faces.length, 2, 'retry creates exactly one new declaration');
    await host.unmount();
    host = undefined;
    useFont.clear(input, { format: bitmap(strikes) });
    await Promise.resolve();
    assert.equal(observed.size, 0);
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
    assert.equal(observed.get('cold')?.raster, bitmap);
  } finally {
    created.restore();
    await host.unmount();
    useBitmap.clear(input, strikes);
  }
});

test('useMsdf and useSlug lease their format of one source through a provider handle', async () => {
  const input = new Blob([multiFormatBytes]);
  const texts = collector();
  const leases = [];
  function Formats() {
    const msdfFont = useMsdf(input);
    const slugFont = useSlug(input);
    useLayoutEffect(() => void leases.push(msdfFont, slugFont), [msdfFont, slugFont]);
    return [
      createElement(Text, { key: 'msdf', font: msdfFont, ref: texts.ref }, 'msdf'),
      createElement(Text, { key: 'slug', font: slugFont, ref: texts.ref }, 'slug'),
    ];
  }
  const created = captureCreatedFontFaces();
  const host = await mountPixi(createElement(GlyphProvider, { handle, fallback: null }, createElement(Formats)));
  try {
    // Wait for what the hooks suspended on: a compressed font takes longer than one `act` to load.
    await host.settle(Promise.all(created.faces.map((face) => face.load())));
    const [msdfText, slugText] = texts.seen.slice(-2);
    assert.equal(msdfText.font.raster, msdf);
    assert.equal(slugText.font.raster, slug);
    assert.ok(msdfText instanceof Pixi3DText);
  } finally {
    created.restore();
    await host.unmount();
    useMsdf.clear(input);
    useSlug.clear(input);
  }
  await Promise.resolve();
  assert.ok(leases.length >= 2);
  assert.ok(
    leases.every((font) => font.disposed),
    'every lease a component held is released with it',
  );
});

test('a rejected hook resource stays stable for the error boundary and a later preload can retry', async (context) => {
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
    assert.equal(useFont.preload(input, config), failed, 'concurrent callers share the failing operation');
    const rejection = await failed.then(
      () => assert.fail('the invalid font preload must reject'),
      (error) => error,
    );
    assert.equal(created.faces[0].disposed, true, 'a cached rejection must not retain its failed core declaration');
    let boundaryError;
    const host = await mountPixi(
      createElement(
        GlyphProvider,
        { fallback: null, errorFallback: (error) => void (boundaryError = error) },
        createElement(RejectedHookFont),
      ),
    );
    await host.unmount();
    assert.equal(boundaryError, rejection, 'the stable cached rejection surfaces after its FontFace is released');
    const retry = useFont.preload(input, config);
    assert.notEqual(retry, failed, 'a later explicit preload replaces the settled rejected operation');
    await assert.rejects(retry);
    assert.equal(created.faces.length, 2, 'retry must create exactly one fresh declaration');
    assert.equal(created.faces[1].disposed, true, 'the retry rejection must also release its declaration');
    useFont.clear(input, config);
  } finally {
    created.restore();
  }
});

test('Text takes a Font, a FontStack, a FontFace and a family name, and swaps between them', async () => {
  const [latin, icon] = await Promise.all([
    loadFont({ baked: { bytes: bitmapBytes } }, bitmap(strikes)),
    loadFont({ baked: { bytes: await readFile(iconSlugFixture) } }, slug),
  ]);
  const face = glyph.fontFace(new Blob([bitmapBytes]), { family: 'Pixi3DReactFontKinds', format: bitmap(strikes) });
  await face.load();
  const stack = createFontStack(latin, icon);
  const texts = collector();
  const tree = (font) =>
    createElement(GlyphProvider, { handle }, createElement(Text, { font, ref: texts.ref }, 'Hello '));
  const host = await mountPixi(tree(latin));
  try {
    const text = texts.last();
    assert.equal(text.font, latin);
    await host.render(tree(stack));
    assert.equal(texts.last(), text, 'a new font reaches the same text');
    assert.equal(text.font, stack);
    glyph.shape();
    assert.equal(new Set(text.glyphs().glyphFontSlots).size, 2, 'the icon draws from the fallback font');
    await host.render(tree(face));
    assert.equal(text.font, face);
    await host.render(tree('Pixi3DReactFontKinds'));
    assert.equal(text.font, face, 'a family name reads as the FontFace it names');
    await host.render(tree(latin));
    await host.unmount();
    assert.equal(text.disposed, true);
    assert.equal(latin.disposed, false, "the text never disposes the caller's Font");
    assert.equal(icon.disposed, false);
  } finally {
    await host.unmount();
    face.dispose();
    latin.dispose();
    icon.dispose();
  }
});
