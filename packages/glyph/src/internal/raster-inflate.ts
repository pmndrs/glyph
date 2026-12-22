/**
 * The decoding half of compressed raster payloads. Each payload is one zlib stream over filtered bytes, and every
 * decoded length comes from declared, validated dimensions and counts, never from the stream.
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

/** Undoes a byte transpose of `stride`-byte elements, stored as every byte 0, then every byte 1, and so on. */
export function mergeBytes(split: Uint8Array, stride: number): Uint8Array {
  const count = split.byteLength / stride;
  const output = new Uint8Array(split.byteLength);
  for (let byte = 0; byte < stride; byte += 1) {
    const start = byte * count;
    for (let index = 0; index < count; index += 1) output[index * stride + byte] = split[start + index]!;
  }
  return output;
}

/** The dense glyph records of any format: byte-transposed by their stride. */
export async function inflateRecords(
  bytes: Uint8Array,
  glyphCount: number,
  stride: number,
  label: string,
): Promise<Uint8Array> {
  return mergeBytes(await inflateRaster(bytes, glyphCount * stride, `${label} records`), stride);
}

/**
 * One RGBA8 page stored as, for each row, its R, G, B and A runs, each byte minus the one above it.
 */
export async function inflateRowFilteredPage(
  bytes: Uint8Array,
  width: number,
  height: number,
  label: string,
): Promise<Uint8Array> {
  const filtered = await inflateRaster(bytes, width * height * 4, label);
  // Words are written little-endian, which lands as R, G, B, A.
  const pixels = new Uint32Array(width * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    const r = row * 4;
    const g = r + width;
    const b = g + width;
    const a = b + width;
    for (let x = 0; x < width; x += 1) {
      const delta = filtered[r + x]! | (filtered[g + x]! << 8) | (filtered[b + x]! << 16) | (filtered[a + x]! << 24);
      const above = y === 0 ? 0 : pixels[row + x - width]!;
      // Adds the four bytes of both words at once, mod 256, with no carry between channels.
      pixels[row + x] = ((delta & 0x7f7f7f7f) + (above & 0x7f7f7f7f)) ^ ((delta ^ above) & 0x80808080);
    }
  }
  return new Uint8Array(pixels.buffer);
}

/** u16 values stored as differences from the value two before, so x follows x and y follows y. */
export async function inflateXyDeltas(bytes: Uint8Array, length: number, label: string): Promise<Uint8Array> {
  const merged = mergeBytes(await inflateRaster(bytes, length, label), 2);
  const values = new Uint16Array(merged.buffer);
  for (let index = 2; index < values.length; index += 1) values[index]! += values[index - 2]!;
  return merged;
}

/** u32 values stored as differences from the value before. */
export async function inflateDeltas(bytes: Uint8Array, length: number, label: string): Promise<Uint8Array> {
  const merged = mergeBytes(await inflateRaster(bytes, length, label), 4);
  const values = new Uint32Array(merged.buffer);
  for (let index = 1; index < values.length; index += 1) values[index]! += values[index - 1]!;
  return merged;
}

/** u16 values stored as differences from the value before, zigzag-mapped so both signs stay small. */
export async function inflateZigzagDeltas(bytes: Uint8Array, length: number, label: string): Promise<Uint8Array> {
  const merged = mergeBytes(await inflateRaster(bytes, length, label), 2);
  const values = new Uint16Array(merged.buffer);
  let previous = 0;
  for (let index = 0; index < values.length; index += 1) {
    const mapped = values[index]!;
    previous += (mapped >>> 1) ^ -(mapped & 1);
    values[index] = previous;
  }
  return merged;
}
