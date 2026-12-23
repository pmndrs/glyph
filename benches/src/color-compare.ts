export interface Difference {
  /** The largest difference of a channel, of 255, where the reference has no edge. */
  readonly inside: number;
  /** Channels more than 64 of 255 apart at an edge, where antialiasing may differ. */
  readonly atEdges: number;
  readonly mean: number;
}

/** Holds square pictures of `size` pixels, multiplied by alpha, against each other. */
export function difference(ours: Uint8Array, reference: Uint8Array, size: number): Difference {
  const edge = edges(reference, size);
  let [inside, sum, atEdges] = [0, 0, 0];
  for (let at = 0; at < ours.length; at += 1) {
    const apart = Math.abs(ours[at]! - reference[at]!);
    sum += apart;
    if (edge[at >> 2] === 0) inside = Math.max(inside, apart);
    else if (apart > 64) atEdges += 1;
  }
  return { inside, atEdges, mean: sum / ours.length };
}

/** Pixels beside another color in the reference: an outline or an edge of a gradient, where antialiasing may differ. */
function edges(pixels: Uint8Array, size: number): Uint8Array {
  const result = new Uint8Array(size * size);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const at = y * size + x;
      for (const [dx, dy] of [
        [1, 0],
        [0, 1],
        [-1, 0],
        [0, -1],
        [1, 1],
        [-1, -1],
        [1, -1],
        [-1, 1],
      ] as const) {
        if (x + dx < 0 || y + dy < 0 || x + dx >= size || y + dy >= size) continue;
        const other = at + dy * size + dx;
        for (let channel = 0; channel < 4; channel += 1) {
          if (Math.abs(pixels[at * 4 + channel]! - pixels[other * 4 + channel]!) > 24) result[at] = 1;
        }
      }
    }
  }
  return result;
}

/** A picture `scale` times as large, averaged down: what a pixel would show if it were sampled without end. */
export function averaged(pixels: Uint8Array, size: number, scale: number): Uint8Array {
  const sums = new Float64Array(size * size * 4);
  const wide = size * scale;
  for (let at = 0; at < pixels.length; at += 1) {
    const pixel = at >> 2;
    const cell = Math.floor(Math.floor(pixel / wide) / scale) * size + Math.floor((pixel % wide) / scale);
    sums[cell * 4 + (at & 3)]! += pixels[at]!;
  }
  return Uint8Array.from(sums, (sum) => Math.round(sum / scale ** 2));
}
