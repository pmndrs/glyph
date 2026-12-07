import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { Mesh3D } from '@pixi/3d';
import { bitmap, glyph, msdf, slug } from '@pmndrs/glyph';
import { createGlyphSlugBit, createGlyphSlugBits, definePixi3DConfig } from '@pmndrs/glyph/pixi3d';

const fixtures = [
  ['bitmap', bitmap({ strikes: [16] }), '../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb'],
  ['msdf', msdf, '../../../../apps/typegpu-hello-world/assets/inter-latin.font.glb'],
  ['slug', slug, '../../../../apps/typegpu-hello-world/assets/inter-latin.font.glb'],
];

/** Whether a bit assigns the vertex position on either backend, before PixiJS 3D's transform or after it. */
const placesVertices = (bit) =>
  [bit.gpu?.vertex, bit.gl?.vertex].some((slots) =>
    Object.values(slots ?? {}).some((code) => /\b(?:position|clipPosition|gl_Position)\s*=[^=]/u.test(code ?? '')),
  );

for (const [name, format, fixture] of fixtures) {
  test(`${name}: every bit that places a drawn glyph's vertices declares the shape level`, async () => {
    await glyph.init({ wasm: await readFile(new URL('../../dist/text-shaper.wasm', import.meta.url)) });
    const handle = glyph.handle(`pixi3d:bit-level:${name}`, definePixi3DConfig());
    const font = glyph.fontFace(new Blob([await readFile(new URL(fixture, import.meta.url))]), { format });
    await font.load();
    try {
      const style = { decoration: { underline: true } };
      const texts = [
        // A paragraph draws from per-vertex attributes; a lone character draws from a native material row.
        handle.createText({ font, text: 'Glyph Ag', style }),
        handle.createText({ font, text: 'W' }),
        handle.createText({ font, text: 'Glyph Ag', style, pixelSnapping: true }),
        handle.createText({ font, text: 'W', pixelSnapping: true }),
      ];
      glyph.shape();
      const meshes = texts.flatMap((text) => text.children.filter((child) => child instanceof Mesh3D));
      assert.ok(meshes.length >= texts.length);
      for (const mesh of meshes) {
        const placing = mesh.material.extraBits.filter(placesVertices);
        for (const bit of placing) assert.equal(bit.level, 'shape', bit.name);
        // Glyph quads take every corner from a bit. A decoration's corners are its geometry's own positions.
        if (mesh.geometry.getAttribute('aGlyphDecoration') === undefined) assert.ok(placing.length > 0);
      }
      for (const text of texts) text.dispose();
    } finally {
      font.dispose();
      handle.dispose();
    }
  });
}

test('Slug coverage declares the cutout level, and the single Slug bit the shape level', () => {
  const page = { headerSize: [8, 4], bandCurveSize: [12, 4] };
  const { setup, coverage } = createGlyphSlugBits(page);
  assert.equal(setup.level, 'shape');
  assert.equal(coverage.level, 'cutout');
  assert.equal(createGlyphSlugBit(page).level, 'shape');
});
