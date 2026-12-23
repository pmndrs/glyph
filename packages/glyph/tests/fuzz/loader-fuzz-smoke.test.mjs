import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { GlyphFontError, FontRegistry } from '../../dist/loader.js';
import { createFontBaker } from '@pmndrs/glyph/bake';

import { assertDamageIsContained } from '../support/artifact-damage.mjs';

test('a damaged font asset is refused or registered, the same way twice', async () => {
  const [source, wasm] = await Promise.all([
    readFile(new URL('../../../../benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf', import.meta.url)),
    readFile(new URL('../../dist/font-baker.wasm', import.meta.url)),
  ]);
  const baker = await createFontBaker(wasm);
  const artifact = baker.bake({
    source,
    descriptor: { formatVersion: 0, fontFaceIndex: 0 },
  }).artifacts[0].bytes;

  assert.equal((await outcome(artifact)).ok, true);
  await assertDamageIsContained(artifact, outcome);
});

async function outcome(bytes) {
  try {
    const font = await new FontRegistry().registerAsset(Buffer.from(bytes));
    return {
      ok: true,
      sourceFingerprint: font.sourceFingerprint,
      shapingFingerprint: font.shapingFingerprint,
      glyphCount: font.glyphCount,
      rasters: font.rasterReferences.length,
    };
  } catch (error) {
    assert(error instanceof GlyphFontError);
    return {
      ok: false,
      code: error.reason,
      cause: error.cause?.name,
      issues: error.cause?.issues?.map(({ code }) => code),
    };
  }
}
