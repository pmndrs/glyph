// The WebGL2 fallback reads each storage buffer through a texture that Three makes and nobody but Glyph can release.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap, msdf, slug } from '@pmndrs/glyph';

import { compiledNodeMaterialTextures } from '../support/node-material-shaders.mjs';
import { createScene, face } from '../support/three-drawn-scene.mjs';

const CYCLES = 20;

for (const [name, file, format] of [
  ['Bitmap', 'inter-bitmap-16.font.glb', bitmap({ strikes: [16] })],
  ['MSDF', 'inter-mtsdf.font.glb.gz', msdf],
  ['Slug', 'inter-slug.font.glb.gz', slug],
]) {
  test(`${name}: a disposed root keeps no storage texture on WebGL2`, async () => {
    const font = await face(file, format);
    const held = new Set();
    let seen = 0;
    const compile = (scene) => {
      for (const mesh of scene.meshes()) {
        for (const texture of compiledNodeMaterialTextures(mesh, { backend: 'webgl2' })) {
          if (!texture.isPBOTexture || held.has(texture)) continue;
          seen += 1;
          held.add(texture);
          texture.addEventListener('dispose', () => held.delete(texture));
        }
      }
    };
    for (let cycle = 0; cycle < CYCLES; cycle += 1) {
      const scene = createScene();
      const text = scene.add({ font, text: 'text' });
      scene.render();
      compile(scene);
      // Rows that do not fit replace every buffer.
      text.text = 'text '.repeat(200);
      scene.render();
      compile(scene);
      scene.dispose();
      assert.equal(held.size, 0, `after ${String(cycle + 1)} roots`);
    }
    assert.ok(seen >= CYCLES * 2, 'the shaders read storage through textures');
  });
}
