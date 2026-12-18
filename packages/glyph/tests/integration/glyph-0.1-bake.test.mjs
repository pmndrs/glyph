import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { glyph, bitmap, msdf, slug } from '@pmndrs/glyph';

// Baked by the published 0.1.0 CLI: `glyph bake --unicodes U+0041-0043 --bitmap 16 --msdf --slug`. Its MSDF raster
// carries the 0.1 generator's key, which #367 replaced, so 0.2 asks for the font to be baked again.
const bytes = await readFile(
  new URL('../../../../benches/fixtures/rendering/inter-abc-glyph-0.1.font.glb', import.meta.url),
);

test('a font baked by Glyph 0.1 with MSDF fails to load and says to bake it again', async () => {
  await glyph.init();
  for (const format of [bitmap({ strikes: [16] }), msdf, slug]) {
    const face = glyph.fontFace(new Blob([bytes], { type: 'model/gltf-binary' }), { format });
    try {
      await assert.rejects(face.load(), /bake(d)? again/, format.kind);
    } finally {
      face.dispose();
    }
  }
});
