import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { GlyphFontError, glyph, bitmap, msdf, slug } from '@pmndrs/glyph';

// Both baked by the published 0.1.0 CLI from benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf with
// `glyph bake --unicodes U+0041-0043 --bitmap 16 --slug`, the first with `--msdf` as well. Its MSDF raster carries the
// 0.1 generator's key, which #367 replaced, so 0.2 asks for the font to be baked again.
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

test('a font baked by Glyph 0.1 with MSDF fails the same way in every format and says to bake it again', async () => {
  await glyph.init();
  const failures = [];
  for (const [kind, format] of formats) failures.push({ kind, error: await loadFailure(msdfBake, kind, format) });
  for (const { kind, error } of failures) {
    assert.ok(error instanceof GlyphFontError, `${kind}: ${error}`);
    assert.equal(error.reason, 'RASTER_REBAKE_REQUIRED', kind);
    assert.match(error.message, /a font baked by an earlier Glyph has to be baked again$/, kind);
    assert.equal(error.message, failures[0].error.message, kind);
  }
});

test('a font baked by Glyph 0.1 without MSDF loads in the formats it holds', async () => {
  await glyph.init();
  for (const [, format] of formats.filter(([kind]) => kind !== 'msdf')) {
    const face = glyph.fontFace(new Blob([plainBake], { type: 'model/gltf-binary' }), { format });
    try {
      await face.load();
    } finally {
      face.dispose();
    }
  }
});
