/** Paints as the GPU reads them: one encoding for the gradients of shapes, SVG drawings and color glyphs. */

export const PAINT_SOLID = 0;
export const PAINT_LINEAR = 1;
export const PAINT_RADIAL = 2;
export const PAINT_SWEEP = 3;

export const EXTEND_PAD = 0;
export const EXTEND_REPEAT = 1;
export const EXTEND_REFLECT = 2;

/** A paint's first number: the kind, then the extend mode, the premultiplied flag and the stop count above it. */
export const PAINT_EXTEND_SHIFT = 2;
export const PAINT_PREMULTIPLIED = 16;
export const PAINT_COUNT_SHIFT = 5;
/** Texels before the first stop: of a solid, and of a gradient. */
export const PAINT_SOLID_HEAD = 1;
export const PAINT_GRADIENT_HEAD = 4;
/** Red and green share a number, each in this many steps, which a float holds exactly. */
export const PAINT_CHANNEL_RANGE = 4096;

/** Numbers per stop: offset, whether it takes the surrounding text's color, and an sRGB-encoded color with alpha. */
export const STOP_STRIDE = 6;

/** `[xx, yx, xy, yy, dx, dy]`, the order in which SVG and `COLR` both write a 2 by 3 matrix. */
export type Affine = readonly [number, number, number, number, number, number];

export interface PaintDescription {
  readonly kind: number;
  readonly extend: number;
  /** Interpolate stops after multiplying by their alpha. */
  readonly premultiplied: boolean;
  /**
   * Linear `x0, y0, x1, y1, x2, y2`, whose third point turns the lines of one color; radial `x0, y0, r0, x1, y1, r1`;
   * sweep `x, y, start, end` with angles in turns from +x toward +y.
   */
  readonly geometry: ArrayLike<number>;
  /** From the geometry's space to that of the outline it paints. */
  readonly transform: ArrayLike<number>;
  /** {@link STOP_STRIDE} numbers per stop, with rising offsets. */
  readonly stops: ArrayLike<number>;
}

/** The inverse of a 2 by 3 matrix, or undefined for one that flattens the plane. */
export function invertAffine(matrix: ArrayLike<number>): Affine | undefined {
  const [a, b, c, d, e, f] = Array.from(matrix) as unknown as Affine;
  const determinant = a * d - b * c;
  if (!Number.isFinite(1 / determinant)) return undefined;
  return [
    d / determinant,
    -b / determinant,
    -c / determinant,
    a / determinant,
    (c * f - d * e) / determinant,
    (b * e - a * f) / determinant,
  ];
}

/** The matrix that applies `right` first. */
export function multiplyAffine(left: ArrayLike<number>, right: ArrayLike<number>): Affine {
  const [a, b, c, d, e, f] = Array.from(left) as unknown as Affine;
  const [g, h, i, j, k, l] = Array.from(right) as unknown as Affine;
  return [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f];
}

/**
 * A paint's texels, four numbers each, or undefined when it paints nothing: a gradient without extent, on a plane
 * without extent, or whose repeated stops share one offset.
 *
 * A solid, which its owner encodes, is `[0, text, 0, 0]` and red, green, blue and alpha multiplied by alpha; `text` says how
 * much of the text's color to add. A gradient is `[head, firstOffset, 1 / span, 0]`, the matrix from the
 * painted space to its own as `[xx, yx, xy, yy]`, `[dx, dy, start, 1 / turn]`, a radial's `[x, y, r0, r1 - r0]`, and its
 * stops, whose offsets are fractions of the span. A stop is `[offset, red and green, blue, alpha]`; red and green below
 * zero ask for the text's color.
 */
export function encodePaint(paint: PaintDescription): number[] | undefined {
  const { geometry, stops } = paint;
  const count = stops.length / STOP_STRIDE;
  const first = stops[0]!;
  const last = stops[(count - 1) * STOP_STRIDE]!;
  if (last <= first && paint.extend !== EXTEND_PAD) return undefined;
  const placed = gradientTexels(paint, geometry);
  if (placed === undefined) return undefined;
  // Stops that share one offset meet in an edge there: everything before it is the first color, the rest the last.
  if (last <= first) {
    return [head(paint, 2), first, 1e20, 0, ...placed, ...stopTexel(stops, 0, 0), ...stopTexel(stops, count - 1, 1)];
  }
  const texels = [head(paint, count), first, 1 / (last - first), 0, ...placed];
  for (let stop = 0; stop < count; stop += 1) {
    texels.push(...stopTexel(stops, stop, (stops[stop * STOP_STRIDE]! - first) / (last - first)));
  }
  return texels;
}

function head({ kind, extend, premultiplied }: PaintDescription, count: number): number {
  return (
    kind + (extend << PAINT_EXTEND_SHIFT) + (premultiplied ? PAINT_PREMULTIPLIED : 0) + count * 2 ** PAINT_COUNT_SHIFT
  );
}

function stopTexel(stops: ArrayLike<number>, stop: number, offset: number): [number, number, number, number] {
  const base = stop * STOP_STRIDE;
  const channel = (index: number) => Math.min(Math.max(stops[base + index]!, 0), 1);
  const steps = PAINT_CHANNEL_RANGE - 1;
  const pair = Math.round(channel(2) * steps) * PAINT_CHANNEL_RANGE + Math.round(channel(3) * steps);
  return [offset, stops[base + 1] === 0 ? pair : -1, channel(4), channel(5)];
}

function gradientTexels(
  { kind, extend, transform }: PaintDescription,
  geometry: ArrayLike<number>,
): number[] | undefined {
  const toGeometry = invertAffine(transform);
  if (toGeometry === undefined) return undefined;
  const [x0, y0, third, fourth, fifth, sixth] = Array.from(geometry) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  if (kind === PAINT_LINEAR) {
    // Lines of one color run along p0 p2, so only the distance across them counts.
    const acrossX = sixth - y0;
    const acrossY = x0 - fifth;
    const span = (third - x0) * acrossX + (fourth - y0) * acrossY;
    // A right angle at p0 is the common case; close to no angle at all, the gradient has no direction.
    const least = 1e-6 * Math.hypot(acrossX, acrossY) * Math.hypot(third - x0, fourth - y0);
    if (!(Math.abs(span) > least)) return undefined;
    const x = acrossX / span;
    const y = acrossY / span;
    const [a, b, c, d, e, f] = multiplyAffine([x, 0, y, 0, -(x0 * x + y0 * y), 0], toGeometry);
    return [a, b, c, d, e, f, 0, 0, 0, 0, 0, 0];
  }
  if (kind === PAINT_SWEEP) {
    // Without a turn there is an edge at that angle, and nothing to repeat.
    if (third === fourth && extend !== EXTEND_PAD) return undefined;
    const [a, b, c, d, e, f] = multiplyAffine([1, 0, 0, 1, -x0, -y0], toGeometry);
    return [a, b, c, d, e, f, third, third === fourth ? 1e20 : 1 / (fourth - third), 0, 0, 0, 0];
  }
  const [r0, x1, y1, r1] = [third, fourth, fifth, sixth];
  const scale = Math.max(Math.hypot(x1 - x0, y1 - y0), r0, r1);
  if (!(scale > 0) || (x0 === x1 && y0 === y1 && r0 === r1)) return undefined;
  const [a, b, c, d, e, f] = multiplyAffine([1 / scale, 0, 0, 1 / scale, -x0 / scale, -y0 / scale], toGeometry);
  return [a, b, c, d, e, f, 0, 0, (x1 - x0) / scale, (y1 - y0) / scale, r0 / scale, (r1 - r0) / scale];
}
