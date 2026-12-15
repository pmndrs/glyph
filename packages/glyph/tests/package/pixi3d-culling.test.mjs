// PixiJS 3D culls a mesh by its geometry's `bounds3D`, and never culls one whose bounds are empty. These tests hold
// what Glyph states there: a box that holds everything the draw can put on screen, or none where nothing bounds it.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { Mesh3D } from '@pixi/3d';
import { bitmap, glyph, GlyphInputError, msdf, slug } from '@pmndrs/glyph';
import { definePixi3DConfig, Pixi3DTextMaterial } from '@pmndrs/glyph/pixi3d';

const fixtures = {
  bitmap: [bitmap({ strikes: [16] }), '../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb'],
  msdf: [msdf, '../../../../apps/typegpu-hello-world/assets/inter-latin.font.glb'],
  slug: [slug, '../../../../apps/typegpu-hello-world/assets/inter-latin.font.glb'],
};

const meshes = (text) => text.children.filter((child) => child instanceof Mesh3D);
const isDecoration = (mesh) => mesh.geometry.getAttribute('aGlyphDecoration') !== undefined;
const glyphMeshes = (text) => meshes(text).filter((mesh) => !isDecoration(mesh));
const corners = (box) => [box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z];

/** A bit whose vertex code moves a vertex: nothing Glyph knows bounds where its material draws. */
const swayBit = {
  name: 'test:sway',
  gpu: { vertex: { beforeTransform: 'position.y += sin(position.x);' } },
  gl: { vertex: { beforeTransform: 'position.y += sin(position.x);' } },
};
/** A bit with fragment code alone leaves every vertex on its quad. */
const tintBit = {
  name: 'test:tint',
  gpu: { fragment: { lighting: 'finalColor = finalColor * 0.5;' } },
  gl: { fragment: { lighting: 'finalColor = finalColor * 0.5;' } },
};

async function scene(t, name, format = 'bitmap') {
  await glyph.init({ wasm: await readFile(new URL('../../dist/text-shaper.wasm', import.meta.url)) });
  const handle = glyph.handle(name, definePixi3DConfig());
  const [raster, fixture] = fixtures[format];
  const font = glyph.fontFace(new Blob([await readFile(new URL(fixture, import.meta.url))]), { format: raster });
  await font.load();
  t.after(() => {
    handle.dispose();
    font.dispose();
  });
  return { handle, font };
}

for (const format of ['bitmap', 'msdf']) {
  test(`${format}: a paragraph is culled by exactly the quads it draws, decorations included`, async (t) => {
    const { handle, font } = await scene(t, `pixi3d:culling:exact:${format}`, format);
    const text = handle.createText({ font, text: 'Glyph Ag', style: { decoration: { underline: true } } });
    const snapped = handle.createText({ font, text: 'Glyph Ag', pixelSnapping: true });
    t.after(() => {
      text.dispose();
      snapped.dispose();
    });
    glyph.shape();
    assert.ok(meshes(text).some(isDecoration) && glyphMeshes(text).length > 0);
    for (const mesh of [...meshes(text), ...meshes(snapped)]) {
      assert.equal(mesh.geometry.bounds3D.isEmpty(), false, 'the draw can be culled');
      assert.equal(mesh.boundsVolume, null, 'the geometry bounds are the measured bounds');
    }
    // Snapping rounds a projected corner to the nearest pixel edge: it needs no padding.
    assert.deepEqual(
      glyphMeshes(snapped).map((mesh) => corners(mesh.geometry.bounds3D)),
      glyphMeshes(text).map((mesh) => corners(mesh.geometry.bounds3D)),
    );
  });
}

test('slug: a draw is culled by its quads grown by their screen fringe, and measured by the quads alone', async (t) => {
  const { handle, font } = await scene(t, 'pixi3d:culling:slug', 'slug');
  const text = handle.createText({ font, text: 'Glyph Ag' });
  t.after(() => text.dispose());
  glyph.shape();
  const [mesh] = glyphMeshes(text);
  const culled = mesh.geometry.bounds3D;
  const exact = mesh.boundsVolume;
  assert.ok(exact !== null && !exact.isEmpty());
  assert.equal(mesh.hitVolume, exact, 'picking keeps the quads');
  // Each quad is padded by its own larger extent, so every side moves out by at least the smallest glyph's.
  const rects = mesh.geometry.getAttribute('aGlyphPlaneRect').buffer.data;
  let smallest = Infinity;
  for (let offset = 0; offset < rects.length; offset += 4) {
    smallest = Math.min(smallest, Math.max(rects[offset + 2], rects[offset + 3]));
  }
  assert.ok(smallest > 0);
  assert.ok(culled.min.x <= exact.min.x - smallest && culled.max.x >= exact.max.x + smallest);
  assert.ok(culled.min.y <= exact.min.y - smallest && culled.max.y >= exact.max.y + smallest);
});

test('a material whose own bit has vertex code is never culled until it declares boundsPadding', async (t) => {
  const { handle, font } = await scene(t, 'pixi3d:culling:material');
  const plain = handle.createText({ font, text: 'Glyph Ag' });
  const swayed = handle.createText({
    font,
    text: 'Glyph Ag',
    material: new Pixi3DTextMaterial({ extraBits: [swayBit] }),
  });
  const tinted = handle.createText({
    font,
    text: 'Glyph Ag',
    material: new Pixi3DTextMaterial({ extraBits: [tintBit] }),
  });
  const padded = handle.createText({
    font,
    text: 'Glyph Ag',
    material: new Pixi3DTextMaterial({ extraBits: [swayBit], boundsPadding: 1 }),
  });
  t.after(() => {
    for (const text of [plain, swayed, tinted, padded]) text.dispose();
  });
  glyph.shape();
  const [exact] = glyphMeshes(plain);
  const quads = corners(exact.geometry.bounds3D);

  const [unbounded] = glyphMeshes(swayed);
  assert.equal(unbounded.geometry.bounds3D.isEmpty(), true, 'PixiJS 3D never culls a geometry with empty bounds');
  assert.deepEqual(corners(unbounded.boundsVolume), quads, 'the text still measures by its quads');
  assert.equal(unbounded.hitVolume, unbounded.boundsVolume);

  const [fragmentOnly] = glyphMeshes(tinted);
  assert.deepEqual(corners(fragmentOnly.geometry.bounds3D), quads, 'fragment code leaves the quads where they are');
  assert.equal(fragmentOnly.boundsVolume, null);

  const [declared] = glyphMeshes(padded);
  assert.deepEqual(
    corners(declared.geometry.bounds3D),
    [quads[0] - 1, quads[1] - 1, -1, quads[3] + 1, quads[4] + 1, 1],
    'the declared distance grows the quads on every axis',
  );
  assert.deepEqual(corners(declared.boundsVolume), quads);
});

test('cullable: false leaves every draw of a text unculled, and a later write restores its bounds', async (t) => {
  const { handle, font } = await scene(t, 'pixi3d:culling:opt-out');
  const style = { decoration: { underline: true } };
  const kept = handle.createText({ font, text: 'Glyph Ag', style });
  const text = handle.createText({ font, text: 'Glyph Ag', style, cullable: false });
  t.after(() => {
    kept.dispose();
    text.dispose();
  });
  glyph.shape();
  assert.equal(kept.cullable, true, 'culling is on by default');
  assert.equal(text.cullable, false);
  const culledDraws = meshes(kept);
  const quads = culledDraws.map((mesh) => corners(mesh.geometry.bounds3D));
  assert.ok(meshes(text).some(isDecoration));
  for (const mesh of meshes(text)) {
    assert.equal(mesh.geometry.bounds3D.isEmpty(), true);
    assert.equal(mesh.boundsVolume.isEmpty(), false, 'the text still measures by what it draws');
  }
  assert.deepEqual(
    meshes(text).map((mesh) => corners(mesh.boundsVolume)),
    quads,
  );

  text.cullable = true;
  glyph.shape();
  assert.deepEqual(
    meshes(text).map((mesh) => corners(mesh.geometry.bounds3D)),
    quads,
  );
  assert.deepEqual(meshes(kept), culledDraws, 'a sibling keeps its draws');
});

test('boundsPadding and cullable refuse values that are not a distance and a boolean', async (t) => {
  const { handle, font } = await scene(t, 'pixi3d:culling:input');
  for (const boundsPadding of [-1, Number.NaN, Infinity, '2']) {
    assert.throws(() => new Pixi3DTextMaterial({ boundsPadding }), RangeError);
  }
  assert.equal(new Pixi3DTextMaterial({}).boundsPadding, undefined);
  assert.equal(new Pixi3DTextMaterial({ boundsPadding: 0 }).boundsPadding, 0);
  assert.throws(() => handle.createText({ font, text: 'a', cullable: 'no' }), GlyphInputError);
  const text = handle.createText({ font, text: 'a' });
  t.after(() => text.dispose());
  assert.throws(() => text.update({ cullable: 0 }), GlyphInputError);
  assert.equal(text.cullable, true);
});
