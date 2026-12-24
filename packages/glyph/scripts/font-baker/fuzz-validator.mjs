import { parseArgs } from 'node:util';
import { readFile } from 'node:fs/promises';

import * as fc from 'fast-check';

import { createFontBaker } from '../../dist/font-baker/index.js';
import { FontArtifactValidationError, validateFontArtifact } from '../../dist/font-baker/validator.js';
import { applyDamage, DAMAGE_SEED, damageOf } from '../../tests/support/artifact-damage.mjs';

const arguments_ = process.argv.slice(2);
if (arguments_[0] === '--') arguments_.shift();
const { values } = parseArgs({
  args: arguments_,
  options: {
    runs: { type: 'string', default: '10000' },
    seed: { type: 'string', default: String(DAMAGE_SEED) },
  },
  strict: true,
});
const runs = positiveInteger(values.runs, 'runs');
const seed = unsignedInteger(values.seed, 'seed');
const [source, wasm] = await Promise.all([
  readFile(new URL('../../../../benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf', import.meta.url)),
  readFile(new URL('../../dist/font-baker.wasm', import.meta.url)),
]);
const baker = await createFontBaker(wasm);
const artifact = baker.bake({
  source,
  descriptor: { formatVersion: 0, fontFaceIndex: 0 },
}).artifacts[0].bytes;
const repeat = `mise exec -- pnpm scripts run font-baker:fuzz-validator -- --seed ${seed} --runs ${runs}`;
process.stdout.write(`seed ${seed}; repeat with: ${repeat}\n`);
let accepted = 0;
let rejected = 0;
for (const [index, damage] of (await fc.sample(damageOf(artifact), { numRuns: runs, seed })).entries()) {
  try {
    await validateFontArtifact(applyDamage(artifact, damage));
    accepted += 1;
  } catch (error) {
    if (!(error instanceof FontArtifactValidationError) || error.issues.length === 0) {
      throw new Error(`damage ${index} of seed ${seed} escaped structured validation; repeat with: ${repeat}`, {
        cause: error,
      });
    }
    rejected += 1;
  }
}
process.stdout.write(`${JSON.stringify({ seed, runs, accepted, rejected })}\n`);

function positiveInteger(value, name) {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result <= 0) throw new TypeError(`${name} must be a positive integer`);
  return result;
}

function unsignedInteger(value, name) {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < 0 || result > 0xffff_ffff) {
    throw new TypeError(`${name} must be a u32 integer`);
  }
  return result;
}
