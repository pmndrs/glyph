/**
 * Decompresses `deflate` raster payloads. Each is one zlib stream, and every decoded length comes from declared,
 * validated dimensions and counts, never from the stream.
 */

/**
 * Inflates one stream into exactly `length` bytes. The caller has checked `length` against its memory budget; a stream
 * that inflates to any other length is rejected, and an oversized one is cancelled at once.
 */
export async function inflateRaster(bytes: Uint8Array, length: number, label: string): Promise<Uint8Array> {
  const output = new Uint8Array(length);
  const reader = new Blob([bytes as Uint8Array<ArrayBuffer>])
    .stream()
    .pipeThrough(new DecompressionStream('deflate'))
    .getReader();
  let filled = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.byteLength > length - filled) throw new RangeError('the stream inflates past its declared size');
      output.set(value, filled);
      filled += value.byteLength;
    }
    if (filled !== length) throw new RangeError('the stream ends short of its declared size');
  } catch (cause) {
    // Cancelling a stream that already failed rejects with that same failure.
    await reader.cancel().catch(() => {});
    throw new TypeError(`invalid compressed ${label}: ${cause instanceof Error ? cause.message : String(cause)}`, {
      cause,
    });
  }
  return output;
}
