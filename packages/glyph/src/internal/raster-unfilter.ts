/**
 * Undoes the filtered payload encodings, on bytes that are already decompressed. Which algorithm compressed them does
 * not matter here.
 */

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

/**
 * One RGBA8 page stored as, for each row, its R, G, B and A runs, each byte minus the one above it.
 */
export function unfilterRows(filtered: Uint8Array, width: number, height: number): Uint8Array {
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
export function undoXyDeltas(split: Uint8Array): Uint8Array {
  const count = split.byteLength / 2;
  const values = new Uint16Array(count);
  for (let index = 0; index < count; index += 1) {
    values[index] = (split[index]! | (split[count + index]! << 8)) + (index < 2 ? 0 : values[index - 2]!);
  }
  return new Uint8Array(values.buffer);
}

/** u32 values stored as differences from the value before. */
export function undoDeltas(split: Uint8Array): Uint8Array {
  const count = split.byteLength / 4;
  const values = new Uint32Array(count);
  let previous = 0;
  for (let index = 0; index < count; index += 1) {
    const high = (split[2 * count + index]! << 16) | (split[3 * count + index]! << 24);
    previous = (previous + (split[index]! | (split[count + index]! << 8) | high)) | 0;
    values[index] = previous;
  }
  return new Uint8Array(values.buffer);
}

/** u16 values stored as differences from the value before, zigzag-mapped so both signs stay small. */
export function undoZigzagDeltas(split: Uint8Array): Uint8Array {
  const count = split.byteLength / 2;
  const values = new Uint16Array(count);
  let previous = 0;
  for (let index = 0; index < count; index += 1) {
    const mapped = split[index]! | (split[count + index]! << 8);
    previous = (previous + ((mapped >>> 1) ^ -(mapped & 1))) | 0;
    values[index] = previous;
  }
  return new Uint8Array(values.buffer);
}
