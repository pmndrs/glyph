// Shared by the row-end scenes of the Three, TypeGPU and PixiJS 3D proofs and their driver scripts.

/**
 * Inter glyphs 795, 1300 and 135 of the committed Slug bake, then 1488, 918, 2438, 307 and 632: each holds a curve
 * whose end point is the last texel of a curve row. A reader that takes a wrong point there draws the curve to the
 * glyph origin.
 */
export const ROW_END_TEXTS = ['\u00f2\u044f\u0401\u201e', '\u01b0\u040e\u1e46\u1e1d'] as const;

/**
 * Pixels one RGBA image lights and the other leaves dark, read from the red channel. Two techniques drawing the same
 * glyphs differ along their edges by less than this; a curve drawn to the wrong point lights or empties a whole region.
 */
export function oppositeCoverage(candidate: ArrayLike<number>, reference: ArrayLike<number>): number {
  let count = 0;
  for (let offset = 0; offset < candidate.length; offset += 4) {
    const low = Math.min(candidate[offset]!, reference[offset]!);
    const high = Math.max(candidate[offset]!, reference[offset]!);
    if (low <= 64 && high >= 192) count += 1;
  }
  return count;
}

/**
 * The most a Slug row-end image may differ from its MSDF twin. At 200 px the eight glyphs differ by 1 pixel when
 * their curves end where they should and by 6,416 when they end at the origin.
 */
export const ROW_END_OPPOSITE_PIXELS = 16;
