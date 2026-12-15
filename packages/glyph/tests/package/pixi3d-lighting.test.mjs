// What PixiJS 3D's lighting reads from a text's meshes: which side of a quad is its front, and whether it takes
// shadows. `benchmark:pixi3d-parity` proves the lit pixels on both backends; these hold the mesh state behind them.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { Mesh3D } from '@pixi/3d';
import { bitmap, glyph, GlyphInputError, msdf, slug } from '@pmndrs/glyph';
import { definePixi3DConfig } from '@pmndrs/glyph/pixi3d';

const fixtures = [
  ['bitmap', bitmap({ strikes: [16] }), '../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb'],
  ['msdf', msdf, '../../../../apps/typegpu-hello-world/assets/inter-latin.font.glb'],
  ['slug', slug, '../../../../apps/typegpu-hello-world/assets/inter-latin.font.glb'],
];

const meshes = (text) => text.children.filter((child) => child instanceof Mesh3D);
const isDecoration = (mesh) => mesh.geometry.getAttribute('aGlyphDecoration') !== undefined;

/**
 * Twice the signed area of a mesh's first triangle as the reader sees it, from +z. A glyph quad's `aPosition` is its
 * unit corner, which every format's bit places with y negated; a decoration's is already where it is drawn.
 */
function firstTriangleArea(mesh) {
  const { geometry } = mesh;
  const attribute = geometry.getAttribute('aPosition');
  const positions = attribute.buffer.data;
  const stride = attribute.stride / 4;
  const flip = isDecoration(mesh) ? 1 : -1;
  const corner = (index) => [positions[index * stride], flip * positions[index * stride + 1]];
  const [a, b, c] = Array.from(geometry.indexBuffer.data.subarray(0, 3), corner);
  return (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
}

for (const [name, format, fixture] of fixtures) {
  test(`${name}: every quad faces the reader, so a light on the page lights its text`, async (t) => {
    await glyph.init({ wasm: await readFile(new URL('../../dist/text-shaper.wasm', import.meta.url)) });
    const handle = glyph.handle(`pixi3d:lighting:${name}`, definePixi3DConfig());
    const font = glyph.fontFace(new Blob([await readFile(new URL(fixture, import.meta.url))]), { format });
    await font.load();
    t.after(() => {
      handle.dispose();
      font.dispose();
    });
    // A paragraph draws from per-vertex attributes, a lone character from a native row on the shared quad.
    const texts = [
      handle.createText({ font, text: 'Glyph Ag', style: { decoration: { underline: true } } }),
      handle.createText({ font, text: 'W' }),
    ];
    t.after(() => {
      for (const text of texts) text.dispose();
    });
    glyph.shape();
    const drawn = texts.flatMap(meshes);
    assert.ok(drawn.some(isDecoration) && drawn.length >= 3);
    for (const mesh of drawn) {
      // PixiJS 3D takes a counter-clockwise triangle as a front face, and gives a mesh with no normal attribute the
      // normal +z, turned around for a back face.
      assert.ok(firstTriangleArea(mesh) > 0, `${mesh.material.constructor.name} quad is counter-clockwise from +z`);
      assert.equal(mesh.geometry.getAttribute('aNormal'), undefined);
    }
  });
}

test('a text takes shadows by default, and receiveShadow turns that off for its glyph draws', async (t) => {
  await glyph.init({ wasm: await readFile(new URL('../../dist/text-shaper.wasm', import.meta.url)) });
  const handle = glyph.handle('pixi3d:lighting:shadow', definePixi3DConfig());
  const font = glyph.fontFace(new Blob([await readFile(new URL(fixtures[0][2], import.meta.url))]), {
    format: fixtures[0][1],
  });
  await font.load();
  const paragraph = handle.createText({ font, text: 'Glyph Ag' });
  const lone = handle.createText({ font, text: 'W' });
  const exempt = handle.createText({ font, text: 'Glyph Ag', receiveShadow: false });
  t.after(() => {
    for (const text of [paragraph, lone, exempt]) text.dispose();
    handle.dispose();
    font.dispose();
  });
  glyph.shape();
  assert.equal(paragraph.receiveShadow, true);
  assert.equal(exempt.receiveShadow, false);
  for (const text of [paragraph, lone]) {
    assert.deepEqual(
      meshes(text).map((mesh) => mesh.receiveShadow),
      [true],
    );
  }
  assert.deepEqual(
    meshes(exempt).map((mesh) => mesh.receiveShadow),
    [false],
  );

  const untouched = meshes(paragraph);
  exempt.receiveShadow = true;
  lone.update({ receiveShadow: false });
  glyph.shape();
  assert.equal(meshes(exempt)[0].receiveShadow, true);
  assert.equal(meshes(lone)[0].receiveShadow, false);
  assert.deepEqual(meshes(paragraph), untouched, 'a sibling keeps its draws');

  const refused = (error) => error instanceof GlyphInputError && error.path.join('.') === 'receiveShadow';
  assert.throws(() => handle.createText({ font, text: 'a', receiveShadow: 1 }), refused);
  assert.throws(() => paragraph.update({ receiveShadow: 'no' }), refused);
  assert.equal(paragraph.receiveShadow, true, 'a refused write keeps the previous value');
});
