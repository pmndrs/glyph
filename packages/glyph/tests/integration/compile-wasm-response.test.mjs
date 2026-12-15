import assert from 'node:assert/strict';
import test from 'node:test';

import { compileWasmResponse } from '../../dist/internal/compile-wasm-response.js';

// The smallest valid module: the `\0asm` magic and version 1.
const emptyModule = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
const invalidModule = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x02, 0x00, 0x00, 0x00]);

async function compileCountingStreams(response) {
  const streaming = WebAssembly.compileStreaming;
  const outcomes = [];
  WebAssembly.compileStreaming = (source) => {
    const attempt = streaming.call(WebAssembly, source);
    attempt.then(
      () => outcomes.push('streamed'),
      () => outcomes.push('declined'),
    );
    return attempt;
  };
  try {
    return { module: await compileWasmResponse(response), outcomes };
  } finally {
    WebAssembly.compileStreaming = streaming;
  }
}

test('a response the engine declines to stream is buffered and compiled', async () => {
  for (const headers of [
    { 'content-type': 'application/octet-stream' },
    { 'content-type': 'application/wasm;' },
    { 'content-type': 'Application/Wasm;' },
    {},
  ]) {
    const { module, outcomes } = await compileCountingStreams(new Response(emptyModule, { headers }));
    assert.ok(module instanceof WebAssembly.Module);
    assert.deepEqual(outcomes, ['declined']);
  }
});

test('invalid bytes reject with a compile error whether or not they streamed', async () => {
  for (const type of ['application/wasm', 'application/octet-stream']) {
    await assert.rejects(
      compileWasmResponse(new Response(invalidModule, { headers: { 'content-type': type } })),
      WebAssembly.CompileError,
    );
  }
});

test('a mixed-case Wasm compile failure preserves the error after streaming consumes the body', async () => {
  const streaming = WebAssembly.compileStreaming;
  const response = new Response(invalidModule, { headers: { 'content-type': 'Application/Wasm' } });
  let failure;
  // Browsers accept MIME case-insensitively; Node rejects this header before consuming the body.
  WebAssembly.compileStreaming = async (source) => {
    try {
      return await WebAssembly.compile(await source.arrayBuffer());
    } catch (error) {
      failure = error;
      throw error;
    }
  };
  try {
    await assert.rejects(compileWasmResponse(response), (error) => {
      assert.ok(error instanceof WebAssembly.CompileError);
      return error === failure;
    });
    assert.equal(response.bodyUsed, true);
  } finally {
    WebAssembly.compileStreaming = streaming;
  }
});
