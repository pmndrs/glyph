import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { createFontBaker } from '../../../dist/font-baker/index.js';
import { FontArtifactValidationError, validateFontArtifact } from '../../../dist/font-baker/validator.js';
import { assertDamageIsContained } from '../../support/artifact-damage.mjs';

test('a damaged font artifact is refused or validated, the same way twice', async () => {
  const [source, wasm] = await Promise.all([
    readFile(new URL('../../../../../benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf', import.meta.url)),
    readFile(new URL('../../../dist/font-baker.wasm', import.meta.url)),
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
    const result = await validateFontArtifact(bytes);
    return { ok: true, shapingFingerprint: result.shapingFingerprint };
  } catch (error) {
    assert(error instanceof FontArtifactValidationError);
    assert(error.issues.length > 0);
    return { ok: false, issues: error.issues };
  }
}
