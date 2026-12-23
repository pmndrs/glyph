/** The shapers that `build.mts` made, each for this machine and for Wasm, behind one interface. */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { tag, UNITS, units, type Workload } from './texts.ts';

export const builds = ['native', 'wasm'] as const;
export type Build = (typeof builds)[number];

export interface Arms {
  /** Commit the VM was built from. */
  readonly vm: string;
  readonly addon: string;
  readonly shapers: Readonly<Record<string, Readonly<Record<Build, string>>>>;
  /** Fonts compiled to programs by the VM's own compiler, by the font's name. */
  readonly programs: Readonly<Record<string, string>>;
  /** A shaper module that holds today's layout engine and the flat one, and the script that drives both. */
  readonly flat?: { readonly revision: string; readonly session: string; readonly wasm: string };
  readonly variable?: {
    readonly sfnt: string;
    readonly axis: string;
    readonly from: number;
    readonly to: number;
  };
}

export interface Shaper {
  /** Shapes the whole text in pieces of `window` units; the number of glyphs. */
  run(window: number): number;
  /** A number that differs when any glyph, cluster, advance or offset does. */
  checksum(window: number): number;
  place(axis: number, value: number): void;
  dispose(): void;
}

interface Functions<Handle, Text> {
  create(font: Uint8Array, script: number, rightToLeft: number, units: number): Handle;
  destroy(handle: Handle): void;
  place(handle: Handle, axis: number, value: number): void;
  run(handle: Handle, text: Text, window: number): number;
  checksum(handle: Handle, text: Text, window: number): number;
}

export const arms = JSON.parse(
  readFileSync(fileURLToPath(new URL('../.cache/labs-engine/arms.json', import.meta.url)), 'utf8'),
) as Arms;

/** Reads the font once; each call of the result loads it anew, makes its plan and holds `text`. */
export function shaperFor(arm: string, build: Build, workload: Workload, text = workload.text): () => Shaper {
  const paths = arms.shapers[arm];
  if (paths === undefined) throw new Error(`build.mts made no ${arm}`);
  const font = new Uint8Array(readFileSync(arm === 'vm' ? arms.programs[workload.font]! : workload.sfnt));
  return build === 'native'
    ? open(nativeFunctions(paths.native), font, units(text), workload)
    : openWasm(paths.wasm, font, units(text), workload);
}

function open<Handle, Text>(
  functions: Functions<Handle, Text>,
  font: Uint8Array,
  text: Text,
  workload: Workload,
): () => Shaper {
  const script = tag(workload.script);
  return () => {
    const handle = functions.create(font, script, workload.rightToLeft ? 1 : 0, UNITS);
    return {
      run: (window) => functions.run(handle, text, window),
      checksum: (window) => functions.checksum(handle, text, window),
      place: (axis, value) => functions.place(handle, axis, value),
      dispose: () => functions.destroy(handle),
    };
  };
}

const loaded = new Map<string, Functions<unknown, Uint16Array>>();

function nativeFunctions(path: string): Functions<unknown, Uint16Array> {
  let functions = loaded.get(path);
  if (functions === undefined) {
    const addon = createRequire(import.meta.url)(arms.addon) as {
      load(path: string): Functions<unknown, Uint16Array>;
    };
    functions = addon.load(path);
    loaded.set(path, functions);
  }
  return functions;
}

interface WasmExports {
  readonly memory: WebAssembly.Memory;
  readonly _initialize?: () => void;
  reserve(bytes: number): number;
  create(font: number, length: number, script: number, rightToLeft: number, units: number): number;
  destroy(handle: number): void;
  place(handle: number, axis: number, value: number): void;
  run(handle: number, text: number, units: number, window: number): number;
  checksum(handle: number, text: number, units: number, window: number): number;
}

function openWasm(path: string, font: Uint8Array, text: Uint16Array, workload: Workload): () => Shaper {
  const module = new WebAssembly.Module(readFileSync(path));
  // HarfBuzz's C library names a few system calls that shaping never makes.
  const imports: Record<string, Record<string, () => never>> = {};
  for (const { module: from, name } of WebAssembly.Module.imports(module)) {
    (imports[from] ??= {})[name] = () => {
      throw new Error(`${path} called ${name}`);
    };
  }
  const wasm = new WebAssembly.Instance(module, imports).exports as unknown as WasmExports;
  const { _initialize: initialize } = wasm;
  initialize?.();
  const put = (bytes: Uint8Array) => {
    const at = wasm.reserve(bytes.byteLength);
    new Uint8Array(wasm.memory.buffer).set(bytes, at);
    return at;
  };
  const fontAt = put(font);
  const textAt = put(new Uint8Array(text.buffer, text.byteOffset, text.byteLength));
  const functions: Functions<number, Uint16Array> = {
    create(_font, script, rightToLeft, count) {
      const handle = wasm.create(fontAt, font.length, script, rightToLeft, count);
      if (handle === 0) throw new Error(`${path} refused the font`);
      return handle;
    },
    destroy: (handle) => wasm.destroy(handle),
    place: (handle, axis, value) => wasm.place(handle, axis, value),
    run: (handle, held, window) => wasm.run(handle, textAt, held.length, window),
    checksum: (handle, held, window) => wasm.checksum(handle, textAt, held.length, window) >>> 0,
  };
  return open(functions, font, text, workload);
}
