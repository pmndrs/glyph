import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { GlyphFontError, glyph, bitmap, msdf, slug } from '@pmndrs/glyph';

// Both baked by the published 0.1.0 CLI from benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf with
// `glyph bake --unicodes U+0041-0043 --bitmap 16 --slug`, the first with `--msdf` as well. They hold font tables and no
// shaping program, so 0.3 asks for the font to be baked again whatever is read from them.
const rendering = new URL('../../../../benches/fixtures/rendering/', import.meta.url);
const msdfBake = await readFile(new URL('inter-abc-glyph-0.1.font.glb', rendering));
const plainBake = await readFile(new URL('inter-abc-glyph-0.1-no-msdf.font.glb', rendering));

const formats = [
  ['bitmap', bitmap({ strikes: [16] })],
  ['msdf', msdf],
  ['slug', slug],
];

async function loadFailure(bytes, kind, format) {
  const face = glyph.fontFace(new Blob([bytes], { type: 'model/gltf-binary' }), { format });
  try {
    await face.load();
  } catch (error) {
    return error;
  } finally {
    face.dispose();
  }
  assert.fail(`${kind} loaded`);
}

test('a font baked by Glyph 0.1 fails the same way in every format and says to bake it again', async () => {
  await glyph.init();
  for (const bytes of [msdfBake, plainBake]) {
    for (const [kind, format] of formats) {
      const error = await loadFailure(bytes, kind, format);
      assert.ok(error instanceof GlyphFontError, `${kind}: ${error}`);
      assert.equal(error.reason, 'INVALID_FONT_ASSET', kind);
      assert.match(error.cause.message, /FONT_VERSION_INCOMPATIBLE.*bake its source font again$/, kind);
    }
  }
});
