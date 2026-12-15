/** How far two RGBA captures of one scene are apart. */
export interface PixelDifference {
  readonly differing: number;
  readonly over: number;
  readonly max: number;
  readonly lost: number;
  readonly lit: number;
  /** The first pixels over the tolerance as `x,y candidate/reference`, for --where. */
  readonly where: readonly string[];
}

/** Compares two RGBA captures of `width` pixels a row; a pixel is `over` when a colour channel differs by more than `tolerance`. */
export function comparePixels(
  candidate: Uint8Array,
  reference: Uint8Array,
  width: number,
  tolerance: number,
): PixelDifference {
  let differing = 0;
  let over = 0;
  let max = 0;
  let lost = 0;
  let lit = 0;
  const where: string[] = [];
  for (let offset = 0; offset < candidate.length; offset += 4) {
    let delta = 0;
    let candidateLit = 0;
    let referenceLit = 0;
    for (let channel = 0; channel < 3; channel += 1) {
      delta = Math.max(delta, Math.abs(candidate[offset + channel]! - reference[offset + channel]!));
      candidateLit = Math.max(candidateLit, candidate[offset + channel]!);
      referenceLit = Math.max(referenceLit, reference[offset + channel]!);
    }
    if (candidateLit > 0) lit += 1;
    if (delta > 0) differing += 1;
    if (delta > tolerance) {
      over += 1;
      if (where.length < 12) {
        const pixel = offset / 4;
        const rgb = (bytes: Uint8Array): string => Array.from(bytes.subarray(offset, offset + 3)).join(' ');
        where.push(
          `${String(pixel % width)},${String(Math.floor(pixel / width))} ${rgb(candidate)} / ${rgb(reference)}`,
        );
      }
    }
    if (referenceLit > tolerance && candidateLit === 0) lost += 1;
    max = Math.max(max, delta);
  }
  return { differing, over, max, lost, lit, where };
}
