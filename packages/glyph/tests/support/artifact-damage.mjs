import assert from 'node:assert/strict';

import * as fc from 'fast-check';

export const DAMAGE_SEED = 0x504d4e44;

/** One way to damage a file: a flipped bit, a cut, or a run of up to 32 bytes overwritten, inserted or removed. */
export function damageOf({ byteLength }) {
  const at = fc.nat({ max: byteLength - 1 });
  const run = fc.uint8Array({ minLength: 1, maxLength: 32 });
  return fc.oneof(
    fc.record({ kind: fc.constant('flip'), at, bit: fc.nat({ max: 7 }) }),
    fc.record({ kind: fc.constant('truncate'), at }),
    fc.record({ kind: fc.constant('overwrite'), at, run }),
    fc.record({ kind: fc.constant('insert'), at: fc.nat({ max: byteLength }), run }),
    fc.record({ kind: fc.constant('remove'), at, count: fc.integer({ min: 1, max: 32 }) }),
  );
}

export function applyDamage(source, { kind, at, bit, run, count }) {
  if (kind === 'truncate') return source.slice(0, at);
  if (kind === 'insert') return Uint8Array.from([...source.subarray(0, at), ...run, ...source.subarray(at)]);
  if (kind === 'remove') return Uint8Array.from([...source.subarray(0, at), ...source.subarray(at + count)]);
  const bytes = source.slice();
  if (kind === 'flip') bytes[at] ^= 1 << bit;
  else bytes.set(run.subarray(0, bytes.length - at), at);
  return bytes;
}

/**
 * The property every reader of an untrusted artifact holds: damage is either read or refused the same way twice, the
 * input is left alone, and a file whose length changed is refused. `outcome` resolves to `{ ok, ... }` and throws for
 * any failure that is not the reader's own structured error.
 */
export async function assertDamageIsContained(artifact, outcome, { numRuns = 128, examples = [] } = {}) {
  await fc.assert(
    fc.asyncProperty(damageOf(artifact), async (damage) => {
      const bytes = applyDamage(artifact, damage);
      const before = Buffer.from(bytes).toString('base64');
      const first = await outcome(bytes);
      assert.deepEqual(await outcome(bytes), first);
      assert.equal(Buffer.from(bytes).toString('base64'), before, 'the reader changed its input');
      if (bytes.length !== artifact.length) assert.equal(first.ok, false, 'a resized file was accepted');
    }),
    { seed: DAMAGE_SEED, numRuns, examples: examples.map((damage) => [damage]) },
  );
}
