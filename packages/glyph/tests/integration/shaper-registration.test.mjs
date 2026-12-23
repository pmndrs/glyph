import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { FontRegistry } from '../../dist/loader.js';
import { createRuntimeShaper } from '../../dist/shaper.js';
import { createFontBaker } from '@pmndrs/glyph/bake';
import { validateFontArtifact } from '@pmndrs/glyph/bake';

const fixtureDirectory = new URL('../../../../benches/fixtures/fonts/inter-v4.1/', import.meta.url);
const shaperWasmUrl = new URL('../../dist/text-shaper.wasm', import.meta.url);
async function fixture() {
  const [source, bakerWasm, shaperWasm] = await Promise.all([
    readFile(new URL('Inter-Regular.ttf', fixtureDirectory)),
    readFile(new URL('../../dist/font-baker.wasm', import.meta.url)),
    readFile(shaperWasmUrl),
  ]);
  const baker = await createFontBaker(bakerWasm);
  const artifact = baker.bake({
    source,
    descriptor: { formatVersion: 0, fontFaceIndex: 0 },
  }).artifacts[0].bytes;
  return { artifact, shaperWasm };
}

test('the shaper registers only the exact shaping views retained from the validated GLB', async () => {
  const { artifact, shaperWasm } = await fixture();
  const validated = await validateFontArtifact(artifact);
  const registry = new FontRegistry();
  const font = await registry.registerAsset(artifact);
  const shaper = await createRuntimeShaper({ registry, wasm: shaperWasm });

  const initial = shaper.memoryReport();
  assert.deepEqual(initial, {
    fontCount: 0,
    retainedFontBytes: 0,
    shapePlanCount: 0,
    wasmMemoryBytes: initial.wasmMemoryBytes,
  });
  shaper.registerFont(font);
  const expectedBytes =
    validated.shapingProgram.byteLength +
    validated.glyphExtents.byteLength +
    validated.glyphExtentsAvailability.byteLength;
  assert.equal(expectedBytes, 171_056);
  assert.equal(shaper.memoryReport().fontCount, 1);
  assert.equal(shaper.memoryReport().retainedFontBytes, expectedBytes);
  assert.equal(shaper.memoryReport().shapePlanCount, 0);

  shaper.registerFont(font);
  assert.equal(shaper.memoryReport().retainedFontBytes, expectedBytes);
  font.dispose();
  assert.equal(shaper.memoryReport().fontCount, 0);
  assert.equal(shaper.memoryReport().retainedFontBytes, 0);
  assert.throws(() => shaper.registerFont(font), /not active/);
  shaper.dispose();
  assert.throws(() => shaper.memoryReport(), /disposed/);
});
