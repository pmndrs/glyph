// Counts calls into the text-shaper Wasm module and optionally caps its linear memory.
//
// Import this module before `glyph.init()`. The wrapper stays installed for the life of the
// process so an engine that re-instantiates its module keeps being counted.

const PREFIX = 'pmndrs_glyph_';
/** Exports that move no engine state: arena lookups and allocation. */
const BOOKKEEPING = /alloc|request_ptr|capacity|_ptr$|_len$|_count$|abi_version/;
/** One-time registration and arena growth, which a budget of steady operations leaves out. */
const SETUP = /register_|create_root|reserve_|shaper_initialize/;

let lookup;
const calls = new Map();
const lastArguments = new Map();
let failNext;
let trapWhen;
let instances = 0;
let memory;

/** The two calls that carry one status per root, and where each entry keeps it. */
const BATCH = /^engine_(prepare|update)_batch$/;
let batchEntry;
const nonOk = [];

function recordBatchStatuses(name, status, pointer, count) {
  if (status !== 0) nonOk.push({ name, status });
  const view = new DataView(memory.buffer, pointer, count * batchEntry.size);
  for (let index = 0; index < count; index += 1) {
    const entry = view.getUint32(index * batchEntry.size + batchEntry.status, true);
    if (entry !== 0) nonOk.push({ name, entry: index, status: entry });
  }
}

/**
 * Starts recording every batch crossing whose own status or any root's entry status is not OK. `layout` is
 * `textShaperAbi.layouts.engineUpdateBatchEntry`. Returns the live list.
 */
export function recordNonOkCrossings(layout) {
  batchEntry = layout;
  return nonOk;
}

const NativeInstance = WebAssembly.Instance;
let refuseSynchronousInstantiation = false;

/** The instance's exports with every function counted and open to trap injection, or `undefined` for other modules. */
function countedExports(instance) {
  if (!(`${PREFIX}shaper_abi_version` in instance.exports)) return undefined;
  instances += 1;
  memory = instance.exports.memory;
  lookup = instance.exports[`${PREFIX}engine_request_ptr`];
  const exports = {};
  for (const [name, value] of Object.entries(instance.exports)) {
    if (typeof value !== 'function') {
      exports[name] = value;
      continue;
    }
    const short = name.replace(PREFIX, '');
    exports[name] = (...args) => {
      calls.set(short, (calls.get(short) ?? 0) + 1);
      lastArguments.set(short, args);
      if (failNext !== undefined && failNext.test(short)) {
        failNext = undefined;
        throw new WebAssembly.RuntimeError('unreachable');
      }
      const injected = trapWhen?.(short, args);
      if (injected === true) throw new WebAssembly.RuntimeError('unreachable');
      if (typeof injected === 'number') return injected;
      const result = value(...args);
      if (batchEntry !== undefined && BATCH.test(short)) recordBatchStatuses(short, result, args[0], args[1]);
      return result;
    };
  }
  return exports;
}

const instantiate = WebAssembly.instantiate;
WebAssembly.instantiate = async (source, imports) => {
  const result = await instantiate(source, imports);
  const instance = result instanceof NativeInstance ? result : result.instance;
  const exports = countedExports(instance);
  if (exports === undefined) return result;
  return result instanceof NativeInstance ? { exports } : { module: result.module, instance: { exports } };
};
// An engine that restarts after a trap instantiates synchronously; that instance is counted too.
WebAssembly.Instance = function Instance(module, imports) {
  if (refuseSynchronousInstantiation) {
    throw new RangeError('WebAssembly.Instance is disallowed on the main thread for a module this large');
  }
  const instance = new NativeInstance(module, imports);
  const exports = countedExports(instance);
  return exports === undefined ? instance : { exports };
};

/** Makes `new WebAssembly.Instance` throw, as a browser main thread does for a module this large. */
export function refuseSynchronousInstances(refuse) {
  refuseSynchronousInstantiation = refuse;
}

/** A snapshot to pass to `crossingsSince`. */
export function crossingSnapshot() {
  return new Map(calls);
}

/** Engine crossings since `snapshot`, by short export name, without arena bookkeeping or one-time setup. */
export function crossingsSince(snapshot, { setup = false } = {}) {
  const difference = {};
  for (const [name, count] of calls) {
    const delta = count - (snapshot.get(name) ?? 0);
    if (delta !== 0 && !BOOKKEEPING.test(name) && (setup || !SETUP.test(name))) difference[name] = delta;
  }
  return difference;
}

/** Runs `operation` and returns the engine crossings it made. */
export function crossingsOf(operation) {
  const snapshot = crossingSnapshot();
  operation();
  return crossingsSince(snapshot);
}

/** The arguments of the most recent call to one export, by short name. */
export function lastCallArguments(name) {
  return lastArguments.get(name);
}

/** Makes the next call to an export matching `pattern` trap as a panic in shipped Wasm does. */
export function trapNextCall(pattern) {
  failNext = pattern;
}

/**
 * Makes every call for which `predicate(name, args)` answers true trap, and answers the others with the number it gives,
 * until cleared with `undefined`.
 */
export function trapCallsWhen(predicate) {
  trapWhen = predicate;
}

/** How many shaper modules have been instantiated in this process. */
export function shaperInstanceCount() {
  return instances;
}

/** Linear-memory pages of the most recently instantiated shaper. */
export function shaperMemoryPages() {
  return memory.buffer.byteLength / 65_536;
}

/** Grows the memory of the most recently instantiated shaper, which detaches every view made before. */
export function growShaperMemory() {
  memory.grow(1);
}

/** Rewrites a Wasm module's memory section so its linear memory cannot grow past `maxPages`. */
export function capWasmMemory(bytes, maxPages) {
  let offset = 8;
  const leb = () => {
    let result = 0;
    let shift = 0;
    let byte;
    do {
      byte = bytes[offset++];
      result |= (byte & 0x7f) << shift;
      shift += 7;
    } while (byte & 0x80);
    return result >>> 0;
  };
  const encode = (value) => {
    const out = [];
    do {
      let byte = value & 0x7f;
      value >>>= 7;
      if (value) byte |= 0x80;
      out.push(byte);
    } while (value);
    return out;
  };
  while (offset < bytes.length) {
    const sectionStart = offset;
    const id = bytes[offset++];
    const size = leb();
    const body = offset;
    const end = body + size;
    if (id === 5) {
      offset = body;
      leb();
      leb();
      const minimum = leb();
      const content = [1, 1, ...encode(minimum), ...encode(maxPages)];
      return Buffer.concat([
        bytes.subarray(0, sectionStart),
        Buffer.from([5, ...encode(content.length), ...content]),
        bytes.subarray(end),
      ]);
    }
    offset = end;
  }
  throw new Error('Wasm module has no memory section');
}

/**
 * Traps every preparation or update whose request holds `text`, as an engine that cannot hold one input does. `layout`
 * is `textShaperAbi.layouts.engineUpdateBatchEntry`. `trapCallsWhen(undefined)` stops it.
 */
export function trapRequestsHolding(text, layout) {
  const encodings = [Buffer.from(text, 'utf8'), Buffer.from(text, 'utf16le')];
  const holds = (pointer, length) => {
    const request = Buffer.from(memory.buffer, pointer, length);
    return encodings.some((bytes) => request.includes(bytes));
  };
  trapCallsWhen((name, args) => {
    if (name === 'engine_measure_paragraph') return holds(args[1], args[2]);
    if (!BATCH.test(name)) return false;
    const [entries, count] = args;
    for (let index = 0; index < count; index += 1) {
      const view = new DataView(memory.buffer, entries + index * layout.size, layout.size);
      const root = view.getUint32(layout.rootId, true);
      if (holds(lookup(root), view.getUint32(layout.requestLength, true))) return true;
    }
    return false;
  });
}
