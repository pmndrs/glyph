import { loadPackagedWasm } from './compile-wasm-response.js';
import { cacheSuccessfulPromise } from './successful-promise-cache.js';

/** The decoder reads a frame's last bits a word at a time. */
const INPUT_PADDING = 8;
const WASM_PAGE = 65_536;

/** Fetched the first time a font declares `zstd`. A failed attempt is forgotten, so the next load starts another. */
const loadDecoder = cacheSuccessfulPromise(() =>
  loadPackagedWasm(new URL('../../dist/zstd-decoder.wasm', import.meta.url), 'Zstandard decoder'),
);

/**
 * Decompresses one Zstandard frame into exactly `length` bytes, which the caller has checked against its memory
 * budget. The result is a view of the memory of an instance made for this frame, so all of it is released with the
 * result: a caller that keeps the bytes copies them.
 */
export async function unzstdRaster(bytes: Uint8Array, length: number, label: string): Promise<Uint8Array> {
  const decoder = await loadDecoder();
  await nextTask();
  const instance = await WebAssembly.instantiate(decoder, {});
  const { memory, decode } = instance.exports as {
    readonly memory: WebAssembly.Memory;
    readonly decode: (input: number, inputLength: number, output: number, outputLength: number) => number;
  };
  const output = memory.grow(Math.ceil((length + bytes.byteLength + INPUT_PADDING) / WASM_PAGE)) * WASM_PAGE;
  const input = output + length;
  new Uint8Array(memory.buffer).set(bytes, input);
  if (decode(input, bytes.byteLength, output, length) !== 1) {
    throw new TypeError(`invalid compressed ${label}: the Zstandard frame is damaged or does not hold ${length} bytes`);
  }
  return new Uint8Array(memory.buffer, output, length);
}

/**
 * Unlike `DecompressionStream`, the decoder runs on the calling thread. A font has many payloads, so each starts in a
 * task of its own and a page can draw a frame between them. A message, because timers are clamped and throttled.
 */
function nextTask(): Promise<void> {
  const { port1, port2 } = new MessageChannel();
  return new Promise((resolve) => {
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(undefined);
  });
}
