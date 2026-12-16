// A PixiJS 3D text takes every `font` a Three text takes: a loaded Font or FontStack the caller keeps, a FontFace
// selection whose lease the text holds, or a family name. Each check runs the same call on a Three root, so the two
// renderers keep the same answers and the same errors.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';

import { Mesh3D } from '@pixi/3d';
import { bitmap, createFontStack, glyph, msdf, slug } from '@pmndrs/glyph';
import { definePixi3DConfig } from '@pmndrs/glyph/pixi3d';
import { ThreeConfig } from '@pmndrs/glyph/three';

import { loadFont } from '../../dist/loader.js';

const bitmapBytes = await readFile(
  new URL('../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb', import.meta.url),
);
const iconSlugBytes = gunzipSync(
  await readFile(
    new URL('../../../../benches/fixtures/rendering/font-awesome-free-6.7.2-slug.font.glb.gz', import.meta.url),
  ),
);
const shaperWasm = new URL('../../dist/text-shaper.wasm', import.meta.url);

let nextHandle = 1;

async function handles(testContext) {
  await glyph.init({ wasm: await readFile(shaperWasm) });
  const id = String(nextHandle++);
  const pixi = glyph.handle(`pixi3d:font-kinds:${id}`, definePixi3DConfig());
  const three = glyph.handle(`three:font-kinds:${id}`, ThreeConfig);
  testContext.after(() => {
    pixi.dispose();
    three.dispose();
  });
  return { pixi, three };
}

async function fonts(testContext) {
  const [latin, icon] = await Promise.all([
    loadFont({ baked: { bytes: bitmapBytes } }, bitmap({ strikes: [16] })),
    loadFont({ baked: { bytes: iconSlugBytes } }, slug),
  ]);
  testContext.after(() => {
    latin.dispose();
    icon.dispose();
  });
  return { latin, icon };
}

const meshes = (text) => text.children.filter((child) => child instanceof Mesh3D);

test("a loaded Font draws, reads back, and outlives the text, as the caller's", async (t) => {
  const { pixi } = await handles(t);
  const { latin } = await fonts(t);
  const text = pixi.createText({ font: latin, text: 'Hello' });
  glyph.shape();
  assert.equal(text.font, latin);
  assert.ok(meshes(text).length > 0);
  assert.equal(text.measureGlyphs().length, 5);
  text.destroy();
  assert.equal(latin.disposed, false, 'destroying the text leaves the Font it was given');
  const again = pixi.createText({ font: latin, text: 'Again' });
  glyph.shape();
  assert.ok(meshes(again).length > 0, 'the Font still draws');
  again.dispose();
});

test('a stack draws its fallback glyphs from a font of another format, as Three does', async (t) => {
  const { pixi, three } = await handles(t);
  const { latin, icon } = await fonts(t);
  const stack = createFontStack(latin, icon);
  const text = pixi.createText({ font: stack, text: 'Hello ' });
  const reference = three.createText({ font: stack, text: 'Hello ' });
  glyph.shape();
  assert.equal(text.font, stack);
  const slots = text.glyphs().glyphFontSlots;
  assert.equal(new Set(slots).size, 2, 'the icon is shaped with the fallback font');
  assert.deepEqual([...slots], [...reference.glyphs().glyphFontSlots], 'the fallback picks what Three picks');
  assert.equal(meshes(text).length, 2, 'one draw per format and resource, as Three partitions them');
  text.dispose();
  reference.dispose();
  assert.equal(latin.disposed || icon.disposed, false, "a stack's members stay the caller's");
});

test('an effect a stack member cannot draw is refused with the error Three throws', async (t) => {
  const { pixi, three } = await handles(t);
  const { latin, icon } = await fonts(t);
  const options = { font: createFontStack(icon, latin), text: 'x', style: { outline: { width: 1, color: '#000000' } } };
  const refusal = (() => {
    try {
      three.createText(options);
    } catch (error) {
      return error;
    }
    return assert.fail('Three must refuse the outline');
  })();
  assert.throws(
    () => pixi.createText(options),
    (error) => error.name === refusal.name && error.message === refusal.message && error.path.join('.') === 'style',
  );
  const text = pixi.createText({ font: icon, text: 'x' });
  assert.throws(
    () => text.update({ font: createFontStack(icon, latin), style: options.style }),
    (error) => error.message === refusal.message,
  );
  assert.equal(text.font, icon, 'a refused update keeps the font');
  text.dispose();
});

test('a family name resolves to its FontFace, and an unknown one throws the GlyphFontError Three throws', async (t) => {
  const { pixi, three } = await handles(t);
  const face = glyph.fontFace(new Blob([bitmapBytes]), {
    family: 'Pixi3DFontKindsFamily',
    format: bitmap({ strikes: [16] }),
  });
  t.after(() => face.dispose());
  await face.load();
  const text = pixi.createText({ font: 'Pixi3DFontKindsFamily', text: 'Named' });
  glyph.shape();
  assert.equal(text.font, face);
  assert.ok(meshes(text).length > 0);
  text.dispose();
  const unknown = (root) => () => root.createText({ font: 'Pixi3DFontKindsMissing', text: 'x' });
  let expected;
  assert.throws(unknown(three), (error) => ((expected = error), true));
  assert.throws(
    unknown(pixi),
    (error) =>
      error.name === 'GlyphFontError' && error.reason === expected.reason && error.message === expected.message,
  );
});

test('a disposed Font is refused with the error Three throws', async (t) => {
  const { pixi, three } = await handles(t);
  const dead = await loadFont({ baked: { bytes: bitmapBytes } }, bitmap({ strikes: [16] }));
  dead.dispose();
  let expected;
  assert.throws(
    () => three.createText({ font: dead, text: 'x' }),
    (error) => ((expected = error), true),
  );
  assert.throws(
    () => pixi.createText({ font: dead, text: 'x' }),
    (error) => error.name === expected.name && error.message === expected.message && error.path.join('.') === 'font',
  );
});

test('update swaps between every kind, and releases only the leases the text acquired', async (t) => {
  const { pixi } = await handles(t);
  const { latin, icon } = await fonts(t);
  const face = glyph.fontFace(new Blob([bitmapBytes]), {
    family: 'Pixi3DFontKindsSwap',
    format: bitmap({ strikes: [16] }),
  });
  t.after(() => face.dispose());
  await face.load();
  const text = pixi.createText({ font: face, text: 'Swap ' });
  glyph.shape();
  const faceGlyphs = text.measureGlyphs().length;
  text.update({ font: latin });
  glyph.shape();
  assert.equal(text.font, latin);
  text.font = createFontStack(latin, icon);
  glyph.shape();
  assert.equal(new Set(text.glyphs().glyphFontSlots).size, 2);
  text.update({ font: 'Pixi3DFontKindsSwap' });
  glyph.shape();
  assert.equal(text.font, face);
  assert.equal(text.measureGlyphs().length, faceGlyphs);
  text.font = latin;
  glyph.shape();
  text.destroy();
  assert.equal(latin.disposed, false);
  assert.equal(icon.disposed, false);
  // The face's lease was the text's: the face itself is the caller's, and still draws.
  const after = pixi.createText({ font: face, text: 'After' });
  glyph.shape();
  assert.ok(meshes(after).length > 0);
  after.dispose();
});

test('an MSDF Font and a FontFace selection of the same format draw alike', async (t) => {
  const { pixi } = await handles(t);
  const multi = await readFile(
    new URL('../../../../apps/r3f-hello-world/assets/inter-latin.font.glb', import.meta.url),
  );
  const face = glyph.fontFace(new Blob([multi]), { format: msdf });
  t.after(() => face.dispose());
  await face.load();
  const leased = pixi.createText({ font: face, text: 'Same' });
  glyph.shape();
  const font = await loadFont({ baked: { bytes: multi } }, msdf);
  t.after(() => font.dispose());
  const direct = pixi.createText({ font, text: 'Same' });
  glyph.shape();
  assert.deepEqual(
    direct.measureGlyphs().map(({ key, x, advance }) => [key, x, advance].join()),
    leased.measureGlyphs().map(({ key, x, advance }) => [key, x, advance].join()),
  );
  leased.dispose();
  direct.dispose();
});
