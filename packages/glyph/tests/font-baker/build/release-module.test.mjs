import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { rustTargetDirectory } from '../../../scripts/support/rust-target.mjs';

// Runs in the `build` lane: it compares `dist` with the raw release module the same build left in the Rust target.
const [wasm, rustReleaseWasm] = await Promise.all([
  readFile(new URL('../../../dist/font-baker.wasm', import.meta.url)),
  readFile(join(rustTargetDirectory('font-baker'), 'wasm32-unknown-unknown/release/pmndrs_glyph_font_baker.wasm')),
]);

test('the distributed module is the pinned size-optimized zero-import release module', async () => {
  assert(wasm.byteLength < rustReleaseWasm.byteLength);
  const [distributed, rustRelease] = await Promise.all([
    WebAssembly.compile(wasm),
    WebAssembly.compile(rustReleaseWasm),
  ]);
  assert.deepEqual(WebAssembly.Module.imports(distributed), []);
  assert.deepEqual(WebAssembly.Module.imports(rustRelease), []);
});
