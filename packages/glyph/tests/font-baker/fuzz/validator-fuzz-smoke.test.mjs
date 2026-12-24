import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { createFontBaker } from '../../../dist/font-baker/index.js';
import { FontArtifactValidationError, parseGlb, validateFontArtifact } from '../../../dist/font-baker/validator.js';
import { mutateArtifact } from '../../support/artifact-mutations.mjs';

test('fixed-seed font artifact mutations fail safely and deterministically', async () => {
  const [source, wasm] = await Promise.all([
    readFile(new URL('../../../../../benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf', import.meta.url)),
    readFile(new URL('../../../dist/font-baker.wasm', import.meta.url)),
  ]);
  const baker = await createFontBaker(wasm);
  const artifact = baker.bake({
    source,
    descriptor: { formatVersion: 0, fontFaceIndex: 0 },
  }).artifacts[0].bytes;

  const { document } = parseGlb(artifact);
  const json = new DataView(artifact.buffer, artifact.byteOffset).getUint32(12, true);
  const payload = 28 + json;
  const [program] = document.bufferViews;
  // A part and the faults that its changes must meet. The program fills most of the file, so changes anywhere would
  // hardly ever meet the others.
  for (const [part, start, end, faults] of [
    ['headers', 0, 20, ['GLB_MAGIC', 'GLB_VERSION', 'GLB_CHUNK_RANGE']],
    ['JSON', 20, 20 + json, ['GLB_JSON']],
    ['shaping program', payload, payload + program.byteLength, ['SHAPING_PROGRAM']],
    ['extents', payload + program.byteLength, artifact.byteLength, ['GLYPH_EXTENTS_ABSENT_DATA']],
  ]) {
    const met = new Set();
    for (const mutation of mutateArtifact(artifact, 48, undefined, [start, end])) {
      const first = await outcome(mutation.bytes);
      const second = await outcome(mutation.bytes);
      assert.deepEqual(second, first, `mutation ${mutation.id} of the ${part} from seed ${mutation.seed}`);
      for (const { code } of first.issues ?? []) met.add(code);
    }
    for (const fault of ['GLB_LENGTH', ...faults]) assert(met.has(fault), `changes of the ${part} must meet ${fault}`);
  }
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
