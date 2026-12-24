import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import * as fc from 'fast-check';

import { copyIntoAllocation, engineUpdateBytes, renderCodecBytes } from '../support/engine-abi.mjs';
import { textShaperAbi } from '../../dist/text-shaper-abi.js';

const wasmUrl = new URL('../../dist/text-shaper.wasm', import.meta.url);
const mutationRuns = 64;

/** One flipped byte, and a length that is usually the whole request. */
const mutation = fc.noBias(
  fc.record({
    offset: fc.nat(),
    flip: fc.integer({ min: 1, max: 255 }),
    length: fc.option(fc.nat(), { freq: 3 }),
  }),
);

test('fixed-seed codec and frame mutations fail safely, deterministically, and recoverably', async () => {
  const wasm = await readFile(wasmUrl);
  const abi = textShaperAbi;
  const module = await WebAssembly.compile(wasm);
  const codec = new Set();
  const frame = new Set();
  await fc.assert(
    fc.asyncProperty(mutation, mutation, async (codecMutation, frameMutation) => {
      const first = await execute(module, abi, codecMutation, frameMutation);
      assert.deepEqual(await execute(module, abi, codecMutation, frameMutation), first);
      codec.add(first.codecStatus === abi.status.ok);
      frame.add(first.frameStatus === abi.status.ok);
    }),
    // The unmutated pair is the valid path; mutations of it have to reach both outcomes.
    { seed: 0x504f_4c59, numRuns: mutationRuns, examples: [[undefined, undefined]] },
  );

  assert.deepEqual([...codec].sort(), [false, true], 'mutations must retain valid and malformed codec paths');
  assert.deepEqual([...frame].sort(), [false, true], 'mutations must retain valid and malformed frame paths');
});

function mutate(base, change) {
  const bytes = base.slice();
  if (change === undefined) return { bytes, length: bytes.byteLength };
  bytes[change.offset % bytes.byteLength] ^= change.flip;
  return { bytes, length: change.length === null ? bytes.byteLength : change.length % (bytes.byteLength + 1) };
}

async function execute(module, abi, codecMutation, frameMutation) {
  const statuses = new Set(Object.values(abi.status));
  const instance = await WebAssembly.instantiate(module, {});
  const memory = instance.exports[abi.memory];
  const fn = Object.fromEntries(
    Object.entries(abi.functions).map(([name, exported]) => [name, instance.exports[exported]]),
  );
  assert.equal(fn.initialize(), abi.status.ok);

  const validCodec = renderCodecBytes(abi);
  const validCodecPointer = copyIntoAllocation(memory, fn.allocate, validCodec);
  assert.equal(fn.registerCodec(1, validCodecPointer, validCodec.byteLength), abi.status.ok);
  fn.deallocate(validCodecPointer, validCodec.byteLength);

  const codecCase = mutate(validCodec, codecMutation);
  const codecPointer = copyIntoAllocation(memory, fn.allocate, codecCase.bytes);
  const codecStatus = fn.registerCodec(2, codecPointer, codecCase.length);
  fn.deallocate(codecPointer, codecCase.bytes.byteLength);
  assert.ok(statuses.has(codecStatus));

  const frameCase = mutate(frameBytes(abi, 1), frameMutation);
  const requestCapacity = Math.max(abi.layouts.engineUpdateRequest.size, frameCase.bytes.byteLength);
  assert.equal(fn.createRoot(1, requestCapacity, abi.layouts.engineResult.size, 0), abi.status.ok);
  const requestPointer = fn.requestPointer(1);
  new Uint8Array(memory.buffer, requestPointer, frameCase.bytes.byteLength).set(frameCase.bytes);
  const resultPointer = fn.textUpdate(1, requestPointer, frameCase.length);
  const frameStatus = new DataView(memory.buffer).getUint32(resultPointer + abi.layouts.engineResult.status, true);
  assert.ok(statuses.has(frameStatus));
  assert.equal(fn.disposeRoot(1), abi.status.ok);

  const recovery = frameBytes(abi, 3);
  assert.equal(fn.createRoot(3, recovery.byteLength, abi.layouts.engineResult.size, 0), abi.status.ok);
  const recoveryPointer = fn.requestPointer(3);
  new Uint8Array(memory.buffer, recoveryPointer, recovery.byteLength).set(recovery);
  const recoveredResult = fn.textUpdate(3, recoveryPointer, recovery.byteLength);
  const recoveryStatus = new DataView(memory.buffer).getUint32(recoveredResult + abi.layouts.engineResult.status, true);
  assert.equal(recoveryStatus, abi.status.ok, 'a mutation poisoned the next valid transaction');
  assert.equal(fn.disposeRoot(3), abi.status.ok);
  return { codecStatus, frameStatus };
}

function frameBytes(abi, rootId) {
  return engineUpdateBytes(abi, {
    rootId,
    codecHandle: 1,
    expectedEngineRevision: 0,
    consumedRevision: 0,
  });
}
