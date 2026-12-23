import { GlyphError } from '../glyph-error.js';
import { quadraticLength, SEGMENT_STRIDE, type ShapeBounds, type ShapePath } from './path.js';

/** Floats per texel of the record table. */
export const TEXEL = 4;
/** Texels of one fill record: see {@link encodeFill}. */
export const FILL_RECORD_TEXELS = 4;
/** Texels of one stroke segment record: see {@link encodeStroke}. */
export const STROKE_RECORD_TEXELS = 5;

/** A fill band header holds its curve count above this many bits of reference offset. */
export const BAND_OFFSET_BITS = 20;
const MAX_BAND_CURVES = 2 ** (32 - BAND_OFFSET_BITS) - 1;
const MAX_BANDS = 128;
const UNORM16 = 0xffff;

/** The segment meets another one at its start, or at its end. */
export const STROKE_JOINT_START = 1;
export const STROKE_JOINT_END = 2;
/** That joint is where a closed contour starts and ends, which a trimmed stroke opens. */
export const STROKE_SEAM_START = 4;
export const STROKE_SEAM_END = 8;
/** The segment belongs to a closed contour, whose untrimmed stroke has no ends. */
export const STROKE_CLOSED = 16;
/** The joint lies inside a curve that was split, so it is swept round whatever the stroke's join. */
export const STROKE_SMOOTH_START = 32;
export const STROKE_SMOOTH_END = 64;
/** A record's flag word holds the flags below this, and above it the reach at its start in 65535ths of its length. */
export const STROKE_FLAG_RANGE = 128;

/** A path's fill as the GPU reads it; every offset is relative to the encoding's own first word. */
export interface FillEncoding {
  /** One record, with header and curve bases of zero. */
  readonly record: Float32Array;
  /** `(count << 20) | offset` per band: the horizontal bands, then the vertical ones. */
  readonly headers: Uint32Array;
  /** Four words per band entry: the curve's three points as `unorm2x16` of the path's square em, and zero. */
  readonly curves: Uint32Array;
}

/**
 * Encodes a path's fill for the Slug coverage integral, with every contour closed.
 *
 * Points are stored as 16-bit fractions of a square around the control points, which resolves 1/65535 of the drawing
 * everywhere. A half float, which font outlines use, would resolve 1/2048 of it at the far edges.
 *
 * The record is `[x, y, width, height]` of the drawn box in path units, the band transform `[scaleX, scaleY, offsetX,
 * offsetY]` on em coordinates, `[horizontalHeaders, verticalHeaders, curves, horizontalBands]`, and
 * `[verticalBands, emScale, emOffsetX, emOffsetY]`, where `em = path * emScale + emOffset`.
 */
export function encodeFill(path: ShapePath): FillEncoding | undefined {
  return encodeCurves(closedCurves(path), path.bounds);
}

/** {@link encodeFill} for the segments of closed contours and the box of the exact curves. */
export function encodeCurves(curves: ArrayLike<number>, bounds: ShapeBounds): FillEncoding | undefined {
  const count = curves.length / SEGMENT_STRIDE;
  if (count === 0 || bounds.width === 0 || bounds.height === 0) return undefined;

  const low = [Infinity, Infinity];
  const high = [-Infinity, -Infinity];
  for (let index = 0; index < curves.length; index += 1) {
    const axis = index % 2;
    low[axis] = Math.min(low[axis]!, curves[index]!);
    high[axis] = Math.max(high[axis]!, curves[index]!);
  }
  const emScale = 1 / Math.max(high[0]! - low[0]!, high[1]! - low[1]!);
  const quantized = new Uint16Array(curves.length);
  for (let index = 0; index < curves.length; index += 1) {
    quantized[index] = Math.round((curves[index]! - low[index % 2]!) * emScale * UNORM16);
  }

  const bandCount = Math.min(Math.max(Math.ceil(count / 2), 1), MAX_BANDS);
  const box = [bounds.x, bounds.y].map((value, axis) => (value - low[axis]!) * emScale);
  const extent = [bounds.width * emScale, bounds.height * emScale];
  // Bands run across y for the horizontal ray and across x for the vertical one.
  const horizontal = bandAxis(quantized, 1, box[1]!, extent[1]!, bandCount);
  const vertical = bandAxis(quantized, 0, box[0]!, extent[0]!, bandCount);
  const headers = new Uint32Array(bandCount * 2);
  const references: number[] = [];
  for (const [index, band] of [...horizontal, ...vertical].entries()) {
    if (band.length > MAX_BAND_CURVES || references.length >= 2 ** BAND_OFFSET_BITS) {
      throw new GlyphError(
        'resource-limit',
        `a filled path of ${count} curves is too dense to draw as one shape; split it into several`,
      );
    }
    headers[index] = band.length * 2 ** BAND_OFFSET_BITS + references.length;
    for (const curve of band) references.push(curve);
  }
  const entries = new Uint32Array(references.length * 4);
  for (const [index, curve] of references.entries()) {
    const offset = curve * SEGMENT_STRIDE;
    for (let point = 0; point < 3; point += 1) {
      entries[index * 4 + point] = quantized[offset + point * 2]! + quantized[offset + point * 2 + 1]! * 0x1_0000;
    }
  }
  const scaleX = bandCount / extent[0]!;
  const scaleY = bandCount / extent[1]!;
  return {
    // oxfmt-ignore
    record: new Float32Array([
      bounds.x, bounds.y, bounds.width, bounds.height,
      scaleX, scaleY, -box[0]! * scaleX, -box[1]! * scaleY,
      0, bandCount, 0, bandCount,
      bandCount, emScale, -low[0]! * emScale, -low[1]! * emScale,
    ]),
    headers,
    curves: entries,
  };
}

/** The path's segments with the line that closes each open contour. */
function closedCurves(path: ShapePath): number[] {
  const { segments, contourEnds } = path;
  const curves: number[] = [];
  let start = 0;
  for (const end of contourEnds) {
    const first = start * SEGMENT_STRIDE;
    const last = end * SEGMENT_STRIDE;
    for (let index = first; index < last; index += 1) curves.push(segments[index]!);
    const x0 = segments[last - 2]!;
    const y0 = segments[last - 1]!;
    const x1 = segments[first]!;
    const y1 = segments[first + 1]!;
    if (x0 !== x1 || y0 !== y1) curves.push(x0, y0, (x0 + x1) / 2, (y0 + y1) / 2, x1, y1);
    start = end;
  }
  return curves;
}

/** The curves each band's ray may cross, furthest along the ray first, so the shader stops at the first one behind. */
function bandAxis(points: Uint16Array, across: 0 | 1, origin: number, extent: number, bandCount: number): number[][] {
  const along = 1 - across;
  const bands: number[][] = Array.from({ length: bandCount }, () => []);
  const size = extent / bandCount;
  // One quantum: a ray on a band's edge may be rounded into either band.
  const margin = 1 / UNORM16;
  const extreme = (curve: number, axis: number, pick: (...values: number[]) => number) => {
    const offset = curve * SEGMENT_STRIDE + axis;
    return pick(points[offset]!, points[offset + 2]!, points[offset + 4]!);
  };
  const count = points.length / SEGMENT_STRIDE;
  const reach = new Float64Array(count);
  for (let curve = 0; curve < count; curve += 1) {
    reach[curve] = extreme(curve, along, Math.max);
    const low = extreme(curve, across, Math.min);
    const high = extreme(curve, across, Math.max);
    // A curve that runs along the ray never crosses it.
    if (low === high) continue;
    const first = Math.floor((low / UNORM16 - origin - margin) / size);
    const last = Math.floor((high / UNORM16 - origin + margin) / size);
    for (let band = Math.max(first, 0); band <= Math.min(last, bandCount - 1); band += 1) bands[band]!.push(curve);
  }
  for (const band of bands) band.sort((left, right) => reach[right]! - reach[left]!);
  return bands;
}

/** A segment turns at most this far, which the shader's closest-point iteration is measured to need. */
const MAX_TURN_COSINE = Math.cos(Math.PI / 5);
/** The furthest a segment's fitted length may be from its true length at any point, relative to the whole segment. */
const LENGTH_TOLERANCE = 0.005;
const MAX_SPLITS = 5;

/**
 * Encodes a path's centre lines, one record per segment, for the stroke shader. Segments that turn sharply or run at
 * an uneven pace are split first.
 *
 * A record is `[x0, y0, x1, y1]`, `[x2, y2, start, contourLength]`, `[lengthA, lengthB, flags, endReach]` (the
 * length to parameter `t` is `start + lengthA * t + lengthB * t * t`; for reaches see {@link jointReach}),
 * the unit directions at the segment's own start and end, and those of the previous segment's end and the next one's
 * start (the segment's own where there is none).
 */
export function encodeStroke(path: ShapePath): Float32Array | undefined {
  const records: number[] = [];
  const tolerance = Math.max(path.bounds.width, path.bounds.height) * REACH_TOLERANCE;
  let segment = 0;
  for (const [contour, end] of path.contourEnds.entries()) {
    const pieces: number[] = [];
    const smooth: boolean[] = [];
    for (; segment < end; segment += 1) {
      const first = smooth.length;
      splitSegment(path.segments, segment * SEGMENT_STRIDE, pieces, 0);
      while (smooth.length < pieces.length / SEGMENT_STRIDE)
        smooth.push(smooth.length > first || path.smooth[segment] === 1);
    }
    encodeContour(pieces, smooth, path.closed[contour] === 1, tolerance, records);
  }
  return records.length === 0 ? undefined : new Float32Array(records);
}

function encodeContour(
  pieces: readonly number[],
  smooth: readonly boolean[],
  closed: boolean,
  tolerance: number,
  records: number[],
): void {
  const count = pieces.length / SEGMENT_STRIDE;
  const lengths = Array.from({ length: count }, (_, index) => quadraticLength(pieces, index * SEGMENT_STRIDE, 1));
  const directions = Array.from({ length: count }, (_, index) => endDirections(pieces, index * SEGMENT_STRIDE));
  const total = lengths.reduce((sum, length) => sum + length, 0);
  // The reach at each segment's end, where it meets the next one.
  const reaches = lengths.map((length, index) => {
    const next = index < count - 1 ? index + 1 : closed ? 0 : undefined;
    if (next === undefined) return 0;
    const turn = [...directions[index]!.slice(2), ...directions[next]!.slice(0, 2)];
    return jointReach(pieces, index, next, turn, Math.min(length, lengths[next]!), tolerance);
  });
  let start = 0;
  for (let index = 0; index < count; index += 1) {
    const offset = index * SEGMENT_STRIDE;
    const length = lengths[index]!;
    const half = quadraticLength(pieces, offset, 0.5);
    const previous = index > 0 ? index - 1 : closed ? count - 1 : undefined;
    const next = index < count - 1 ? index + 1 : closed ? 0 : undefined;
    const [startX, startY, endX, endY] = directions[index]!;
    let flags = closed ? STROKE_CLOSED : 0;
    if (previous !== undefined) flags |= STROKE_JOINT_START | (index === 0 ? STROKE_SEAM_START : 0);
    if (next !== undefined) flags |= STROKE_JOINT_END | (index === count - 1 ? STROKE_SEAM_END : 0);
    if (smooth[index]!) flags |= STROKE_SMOOTH_START;
    if (next !== undefined && smooth[next]!) flags |= STROKE_SMOOTH_END;
    const startReach = previous === undefined ? 0 : Math.floor((reaches[previous]! / length) * UNORM16);
    const before = previous === undefined ? [startX, startY] : directions[previous]!.slice(2);
    const after = next === undefined ? [endX, endY] : directions[next]!.slice(0, 2);
    // oxfmt-ignore
    records.push(
      pieces[offset]!, pieces[offset + 1]!, pieces[offset + 2]!, pieces[offset + 3]!,
      pieces[offset + 4]!, pieces[offset + 5]!, start, total,
      4 * half - length, 2 * length - 4 * half, flags + startReach * STROKE_FLAG_RANGE, reaches[index]!,
      startX, startY, endX, endY,
      before[0]!, before[1]!, after[0]!, after[1]!,
    );
    start += length;
  }
}

/** How far, relative to the drawing, two segments may be from mirroring each other within a joint's reach. */
const REACH_TOLERANCE = 1 / 4000;

/**
 * How far from a joint its two segments share out what lies between them along the line that halves the turn.
 *
 * On that line a point is equally far from both segments only while they mirror each other in it, as straight ones do
 * for as long as both run. Further out a point one segment gives up might not be covered by the other, so each then
 * draws all it covers, and a translucent stroke is a little denser there.
 */
function jointReach(
  pieces: readonly number[],
  entering: number,
  leaving: number,
  turn: readonly number[],
  shorter: number,
  tolerance: number,
): number {
  const [inX, inY, outX, outY] = turn as [number, number, number, number];
  // Around a joint this smooth the segments run away from the dividing line instead of along it.
  if (inX * outX + inY * outY > 0.999) return shorter;
  let normalX = inX + outX;
  let normalY = inY + outY;
  if (normalX * normalX + normalY * normalY < 1e-8) [normalX, normalY] = [-inY, inX];
  const square = normalX * normalX + normalY * normalY;
  const jointX = pieces[leaving * SEGMENT_STRIDE]!;
  const jointY = pieces[leaving * SEGMENT_STRIDE + 1]!;
  let reach = shorter;
  for (let step = 0; step < 8; step += 1, reach /= 2) {
    const [ax, ay] = pointFromEnd(pieces, entering, reach, true);
    const [bx, by] = pointFromEnd(pieces, leaving, reach, false);
    const across = (2 * ((ax - jointX) * normalX + (ay - jointY) * normalY)) / square;
    if (Math.hypot(ax - across * normalX - bx, ay - across * normalY - by) <= tolerance) return reach;
  }
  return 0;
}

/** The point a length along a segment from its start, or back from its end. */
function pointFromEnd(pieces: readonly number[], index: number, distance: number, back: boolean): [number, number] {
  const offset = index * SEGMENT_STRIDE;
  const length = quadraticLength(pieces, offset, 1);
  const half = quadraticLength(pieces, offset, 0.5);
  const target = back ? length - distance : distance;
  // The inverse of the fitted length, which is what the shader measures by.
  const a = 4 * half - length;
  const b = 2 * length - 4 * half;
  const t = Math.min(Math.max((2 * target) / (a + Math.sqrt(Math.max(a * a + 4 * b * target, 0))), 0), 1);
  const at = (axis: number) => {
    const from = pieces[offset + axis]!;
    const control = pieces[offset + 2 + axis]!;
    const to = pieces[offset + 4 + axis]!;
    return from + 2 * t * (control - from) + t * t * (from - 2 * control + to);
  };
  return [at(0), at(1)];
}

function splitSegment(source: ArrayLike<number>, offset: number, pieces: number[], depth: number): void {
  const [startX, startY, endX, endY] = endDirections(source, offset);
  const straight = startX * endX + startY * endY >= MAX_TURN_COSINE;
  if (depth === MAX_SPLITS || (straight && evenlyPaced(source, offset))) {
    for (let index = 0; index < SEGMENT_STRIDE; index += 1) pieces.push(source[offset + index]!);
    return;
  }
  const [x0, y0, x1, y1, x2, y2] = Array.from({ length: SEGMENT_STRIDE }, (_, index) => source[offset + index]!) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  // A bend is split where the curve is slowest: to either side its pace is even, however sharp the bend. Halving
  // would only ever close in on it.
  const bendX = x0 - 2 * x1 + x2;
  const bendY = y0 - 2 * y1 + y2;
  const slowest = ((x0 - x1) * bendX + (y0 - y1) * bendY) / (bendX * bendX + bendY * bendY);
  const t = slowest > 0.02 && slowest < 0.98 ? slowest : 0.5;
  const ax = x0 + (x1 - x0) * t;
  const ay = y0 + (y1 - y0) * t;
  const bx = x1 + (x2 - x1) * t;
  const by = y1 + (y2 - y1) * t;
  const mx = ax + (bx - ax) * t;
  const my = ay + (by - ay) * t;
  splitSegment([x0, y0, ax, ay, mx, my], 0, pieces, depth + 1);
  splitSegment([mx, my, bx, by, x2, y2], 0, pieces, depth + 1);
}

/** Whether a parabola through the length at the middle and the end gives the length everywhere between. */
function evenlyPaced(source: ArrayLike<number>, offset: number): boolean {
  const length = quadraticLength(source, offset, 1);
  const half = quadraticLength(source, offset, 0.5);
  return [0.25, 0.75].every((t) => {
    const fitted = (4 * half - length) * t + (2 * length - 4 * half) * t * t;
    return Math.abs(fitted - quadraticLength(source, offset, t)) <= length * LENGTH_TOLERANCE;
  });
}

/** Below this part of the chord, the way from an end to its control is a rounding error, not a direction. */
const LEAST_LEG = 1e-4;

/** Unit directions at a segment's start and end; an end whose control lies on it takes the chord's. */
function endDirections(source: ArrayLike<number>, offset: number): [number, number, number, number] {
  const at = (index: number) => source[offset + index]!;
  const chordX = at(4) - at(0);
  const chordY = at(5) - at(1);
  const chord = Math.hypot(chordX, chordY);
  const unit = (x: number, y: number): [number, number] => {
    const length = Math.hypot(x, y);
    return length > chord * LEAST_LEG ? [x / length, y / length] : [chordX / chord, chordY / chord];
  };
  return [...unit(at(2) - at(0), at(3) - at(1)), ...unit(at(4) - at(2), at(5) - at(3))];
}
