// Puts the default text-shaper Wasm request under a test's control. In Node, `glyph.init()` without options reads
// `dist/text-shaper.wasm` with `fs.readFileSync` and compiles it with `WebAssembly.compile`. This counts those reads
// as requests and can hold the compilation open, so a test sees an attempt while it is in flight, then fail it.
import { fileURLToPath } from 'node:url';

const wasmPath = fileURLToPath(new URL('../../dist/text-shaper.wasm', import.meta.url));

export function controlShaperRequests() {
  const fs = process.getBuiltinModule('node:fs');
  const readFileSync = fs.readFileSync;
  const compile = WebAssembly.compile;
  let requests = 0;
  let failing = false;
  let held;
  fs.readFileSync = function (path, ...rest) {
    if ((path instanceof URL ? fileURLToPath(path) : String(path)) !== wasmPath) {
      return readFileSync.call(this, path, ...rest);
    }
    requests += 1;
    return readFileSync.call(this, path, ...rest);
  };
  WebAssembly.compile = async function (...args) {
    // Decided when the compilation starts, so a held attempt fails or succeeds as configured at its request.
    const fails = failing;
    await held?.promise;
    if (fails) throw new Error('simulated text shaper request failure');
    return compile.apply(this, args);
  };
  return {
    get requests() {
      return requests;
    },
    /** Every attempt started from now on fails (`true`) or compiles the real module (`false`). */
    fail(value) {
      failing = value;
    },
    /** Holds every compilation until the returned function is called. */
    hold() {
      held = Promise.withResolvers();
      const gate = held;
      return () => {
        if (held === gate) held = undefined;
        gate.resolve();
      };
    },
    restore() {
      fs.readFileSync = readFileSync;
      WebAssembly.compile = compile;
      held?.resolve();
    },
  };
}
