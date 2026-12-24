import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { bitmapBakerFromCore, createBitmapBaker } from '../../dist/bakers/bitmap.js';
import { BitmapArtifactValidationError, validateBitmapArtifact } from '../../dist/bakers/bitmap-validator.js';
import { assertDamageIsContained } from '../support/artifact-damage.mjs';
import { latinCapitals } from '../support/subset-font.mjs';

import { bitmapDescriptor, bitmapRasterKey } from '../../dist/internal/bitmap-contract.js';

test('a damaged bitmap artifact is refused or read, the same way twice', async () => {
  const [font, wasm] = await Promise.all([
    latinCapitals(),
    readFile(new URL('../../dist/bitmap-baker.wasm', import.meta.url)),
  ]);
  const descriptor = bitmapDescriptor({ strikes: [16] });
  const rasterKey = bitmapRasterKey({ strikes: [16] });
  const baker = bitmapBakerFromCore(await createBitmapBaker(wasm));
  const artifact = (await baker.bake({ font, rasterKey, packaging: { artifact: 'external' }, descriptor })).artifacts[0]
    .bytes;
  const context = { ...font, rasterKey, glyphIdWidth: 16, descriptor };

  assert.equal((await outcome(artifact, context)).ok, true);
  await assertDamageIsContained(artifact, (bytes) => outcome(bytes, context));
});

async function outcome(bytes, context) {
  try {
    const result = await validateBitmapArtifact(bytes, context);
    return {
      ok: true,
      recordHashes: result.strikes.map(({ records }) => hash(records)),
      pageHashes: result.strikes.flatMap(({ pages }) => pages.map(({ bytes: pageBytes }) => hash(pageBytes))),
    };
  } catch (error) {
    assert(error instanceof BitmapArtifactValidationError);
    assert(error.issues.length > 0);
    return { ok: false, issues: error.issues };
  }
}

function hash(value) {
  return createHash('sha256').update(value).digest('hex');
}
