import { fontBakerAbi } from '../font-baker/generated/font-baker-abi.js';
import {
  emptyGlyphOutlineView,
  GlyphOutlineStoreBuilder,
  viewGlyphOutline,
  type GlyphOutlineStore,
} from '../glyph-outline.js';
import { loadPackagedWasm } from './compile-wasm-response.js';
import { fontBakerWasmUrl } from '../font-baker/wasm-url.js';
import { cacheSuccessfulPromise } from './successful-promise-cache.js';

/**
 * Outline decoding lives in the font baker, not the text shaper: only fonts baked with `outlines` need it, and it
 * links the glyf/CFF readers the shaper has no other use for. The baker is fetched here, once, the first time such a
 * font loads; the runtime bake worker fetches the same module.
 */
interface OutlineDecoderExports {
  readonly memory: WebAssembly.Memory;
  readonly allocate: (length: number) => number;
  readonly glyphOutline: (sfntPointer: number, sfntLength: number, glyphId: number) => number;
  readonly glyphOutlinePointer: () => number;
  readonly glyphOutlineLength: () => number;
  readonly checkProgram: (
    pointer: number,
    length: number,
    ascender: number,
    descender: number,
    lineGap: number,
  ) => number;
}

/** The font baker module, compiled once per realm; runtime raster source preparation shares it. */
export const loadDecoderModule: () => Promise<WebAssembly.Module> = cacheSuccessfulPromise(() =>
  loadPackagedWasm(new URL(fontBakerWasmUrl), 'glyph outline decoder'),
);

function readDecoderExports(instance: WebAssembly.Instance): OutlineDecoderExports {
  const memory = instance.exports[fontBakerAbi.memory];
  if (!(memory instanceof WebAssembly.Memory)) throw new TypeError('glyph outline decoder is missing memory');
  const exported = (name: string): ((...args: number[]) => number) => {
    const value = instance.exports[name];
    if (typeof value !== 'function') throw new TypeError(`glyph outline decoder is missing export ${name}`);
    return value as (...args: number[]) => number;
  };
  const functions = fontBakerAbi.functions;
  return {
    memory,
    allocate: exported(functions.allocate.export),
    glyphOutline: exported(functions.glyphOutline.export),
    glyphOutlinePointer: exported(functions.glyphOutlinePointer.export),
    glyphOutlineLength: exported(functions.glyphOutlineLength.export),
    checkProgram: exported(functions.checkProgram.export),
  };
}

function memoryView(memory: WebAssembly.Memory, pointer: number, length: number): Uint8Array<ArrayBuffer> {
  if (!Number.isInteger(pointer) || pointer < 0 || !Number.isInteger(length) || length < 0) {
    throw new RangeError('glyph outline decoder returned an invalid memory range');
  }
  if (pointer + length > memory.buffer.byteLength) {
    throw new RangeError('glyph outline decoder memory range is out of bounds');
  }
  return new Uint8Array(memory.buffer as ArrayBuffer, pointer, length);
}

function outlineStatusError(status: number, glyphId: number): Error {
  const statuses = fontBakerAbi.glyphOutline;
  const labels: Record<number, string> = {
    [statuses.invalidFont]: 'its outline data is malformed',
    [statuses.outOfMemory]: 'its outline exceeds available memory',
  };
  return new Error(`glyph outline decoder could not decode glyph ${glyphId}: ${labels[status] ?? `status ${status}`}`);
}

/** A fresh instance with `bytes` in its memory. */
async function decoderHolding(bytes: Uint8Array) {
  const exports = readDecoderExports(await WebAssembly.instantiate(await loadDecoderModule(), {}));
  const length = bytes.byteLength;
  const pointer = exports.allocate(length);
  if (pointer === 0 && length !== 0) throw new RangeError('glyph outline decoder allocation failed');
  memoryView(exports.memory, pointer, length).set(bytes);
  return { exports, pointer, length };
}

/** @internal Whether the runtime's shaper would accept `bytes` as a font, and one with these line metrics. */
export async function checkShapingProgram(
  bytes: Uint8Array,
  { ascender, descender, lineGap }: { ascender: number; descender: number; lineGap: number },
): Promise<'malformed' | 'valid' | 'other-metrics'> {
  const { exports, pointer, length } = await decoderHolding(bytes);
  const answer = exports.checkProgram(pointer, length, ascender, descender, lineGap);
  return (['malformed', 'valid', 'other-metrics'] as const)[answer]!;
}

/**
 * Decodes glyphs `0..glyphCount` of an outline SFNT in a fresh instance, handing each result to `visit`, and returns the
 * first decode failure.
 */
async function decodeGlyphOutlines(
  sfnt: Uint8Array,
  glyphCount: number,
  visit: (exports: OutlineDecoderExports, glyphId: number) => void,
): Promise<Error | undefined> {
  const { exports, pointer, length } = await decoderHolding(sfnt);
  for (let glyphId = 0; glyphId < glyphCount; glyphId += 1) {
    const status = exports.glyphOutline(pointer, length, glyphId);
    if (status !== fontBakerAbi.glyphOutline.ok) return outlineStatusError(status, glyphId);
    visit(exports, glyphId);
  }
  return undefined;
}

/** @internal Returns the error of the first glyph of an outline SFNT that the runtime decoder refuses, if any. */
export function decodeEveryGlyphOutline(sfnt: Uint8Array, glyphCount: number): Promise<Error | undefined> {
  return decodeGlyphOutlines(sfnt, glyphCount, () => {});
}

/**
 * @internal Decodes every glyph of an outline SFNT into one store. The bake validated every glyph with the same
 * decoder, so a failure here means the artifact was corrupted after baking.
 */
export async function decodeGlyphOutlineStore(sfnt: Uint8Array, glyphCount: number): Promise<GlyphOutlineStore> {
  const builder = new GlyphOutlineStoreBuilder(glyphCount);
  const scratch = emptyGlyphOutlineView();
  const failure = await decodeGlyphOutlines(sfnt, glyphCount, (exports, glyphId) => {
    const result = memoryView(exports.memory, exports.glyphOutlinePointer(), exports.glyphOutlineLength());
    builder.append(viewGlyphOutline(result.buffer, result.byteOffset, 0, glyphId, scratch));
  });
  if (failure !== undefined) throw failure;
  return builder.finish();
}
