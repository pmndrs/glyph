import { GlyphInputError } from '../glyph-error.js';

/** Which side of a self-crossing outline is inside, as SVG's `fill-rule` names it. */
export type ShapeFillRule = 'nonzero' | 'evenodd';

/** The box of a path's exact curves, in path units with y down. All zero for an empty path. */
export interface ShapeBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** A point on a path and the unit direction the path runs in there. */
export interface ShapePathPoint {
  readonly x: number;
  readonly y: number;
  readonly tangentX: number;
  readonly tangentY: number;
}

/** Floats per segment of {@link ShapePath.segments}. */
export const SEGMENT_STRIDE = 6;

/**
 * An immutable vector path: contours of quadratic curves in SVG's coordinates, x right and y down. Create one with
 * {@link path}. A path is a value: show it on any number of shapes, and give a shape another path to change it.
 */
export class ShapePath {
  /** Six numbers per segment: its start, control and end points. A line has its control at the midpoint. */
  readonly segments: Float32Array;
  /** The exclusive end of each contour, as a segment index. */
  readonly contourEnds: Uint32Array;
  /** One entry per contour: 1 when it was closed, 0 when it was left open. Filling closes every contour. */
  readonly closed: Uint8Array;
  /** One entry per segment: 1 when it continues the curve of the one before, so no corner lies between them. */
  readonly smooth: Uint8Array;
  readonly bounds: ShapeBounds;
  #lengths: Float64Array | undefined;

  /** @internal Built by {@link path} from finite numbers. */
  constructor(segments: Float32Array, contourEnds: Uint32Array, closed: Uint8Array, smooth: Uint8Array) {
    this.segments = segments;
    this.contourEnds = contourEnds;
    this.closed = closed;
    this.smooth = smooth;
    this.bounds = curveBounds(segments);
  }

  /** The length of every contour together, in path units. */
  get length(): number {
    return this.lengths().at(-1)!;
  }

  /** @internal The path length before each segment, then the whole length. */
  lengths(): Float64Array {
    if (this.#lengths !== undefined) return this.#lengths;
    const count = this.segments.length / SEGMENT_STRIDE;
    const lengths = new Float64Array(count + 1);
    for (let index = 0; index < count; index += 1) {
      lengths[index + 1] = lengths[index]! + quadraticLength(this.segments, index * SEGMENT_STRIDE, 1);
    }
    this.#lengths = lengths;
    return lengths;
  }

  /** The point `distance` along the path, clamped to its ends. Undefined for an empty path. */
  pointAt(distance: number): ShapePathPoint | undefined {
    const lengths = this.lengths();
    const count = lengths.length - 1;
    if (count === 0) return undefined;
    let low = 0;
    let high = count - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (lengths[middle]! <= distance) low = middle;
      else high = middle - 1;
    }
    const offset = low * SEGMENT_STRIDE;
    const target = Math.min(Math.max(distance - lengths[low]!, 0), lengths[low + 1]! - lengths[low]!);
    return quadraticPoint(this.segments, offset, parameterAt(this.segments, offset, target));
  }

  /** Whether a filled drawing of the path covers the point. */
  contains(x: number, y: number, fillRule: ShapeFillRule = 'nonzero'): boolean {
    const winding = windingAt(this, x, y);
    return fillRule === 'evenodd' ? (winding & 1) !== 0 : winding !== 0;
  }

  /** The distance from the point to the nearest point of the path's line; Infinity for an empty path. */
  distanceTo(x: number, y: number): number {
    let nearest = Infinity;
    for (let offset = 0; offset < this.segments.length; offset += SEGMENT_STRIDE) {
      nearest = Math.min(nearest, segmentDistance(this.segments, offset, x, y));
    }
    return nearest;
  }
}

/** Writes a path. Every method returns the pen, and drawing before a `moveTo` starts at the origin. */
export interface ShapePen {
  moveTo(x: number, y: number): ShapePen;
  lineTo(x: number, y: number): ShapePen;
  quadTo(controlX: number, controlY: number, x: number, y: number): ShapePen;
  cubicTo(control1X: number, control1Y: number, control2X: number, control2Y: number, x: number, y: number): ShapePen;
  /** An elliptical arc to `(x, y)`, as SVG's `A` draws it; `rotation` is in degrees. */
  arcTo(
    radiusX: number,
    radiusY: number,
    rotation: number,
    largeArc: boolean,
    sweep: boolean,
    x: number,
    y: number,
  ): ShapePen;
  /** Closes the open contour with a line back to its start. */
  close(): ShapePen;
  /** A closed rectangle, with corners rounded by `radius`. */
  rect(x: number, y: number, width: number, height: number, radius?: number): ShapePen;
  /** A closed ellipse. */
  ellipse(centerX: number, centerY: number, radiusX: number, radiusY?: number): ShapePen;
  /** A run of straight lines through `x, y` pairs, closed unless `closed` is false. */
  polygon(points: readonly number[], closed?: boolean): ShapePen;
  /** Every contour of another path, moved by `(x, y)` after scaling. */
  add(source: ShapePath, x?: number, y?: number, scale?: number): ShapePen;
  /** The contours of an SVG path `d`. */
  svg(d: string): ShapePen;
}

/**
 * Creates a path from SVG path data (`path('M0 0H10V10Z')`) or by drawing it with a pen
 * (`path((pen) => pen.ellipse(0, 0, 5))`). Cubics and arcs become quadratic curves.
 */
export function path(source: string | ((pen: ShapePen) => unknown)): ShapePath {
  const builder = new PathBuilder();
  if (typeof source === 'string') builder.svg(source);
  else if (typeof source === 'function') source(builder);
  else throw new GlyphInputError(['path'], 'a path is SVG path data or a function that draws one');
  return builder.finish();
}

/** Quadratics of an arc sweep at most this angle: a radial error under 0.02% of the radius. */
const ARC_STEP = 0.4;
/** The furthest a fitted quadratic leaves its cubic, relative to the cubic's own extent. */
const CUBIC_TOLERANCE = 1 / 5000;
const MAX_CUBIC_PIECES = 16;

/** A few steps of single precision, relative to the coordinates. */
const CLOSING_ROUNDING = 2 ** -22;

class PathBuilder implements ShapePen {
  readonly #segments: number[] = [];
  readonly #ends: number[] = [];
  readonly #closed: number[] = [];
  readonly #smooth: number[] = [];
  #startX = 0;
  #startY = 0;
  #x = 0;
  #y = 0;
  #contour = 0;

  moveTo(x: number, y: number): ShapePen {
    finite('moveTo', x, y);
    this.#end(false);
    this.#startX = this.#x = x;
    this.#startY = this.#y = y;
    return this;
  }

  lineTo(x: number, y: number): ShapePen {
    finite('lineTo', x, y);
    this.#segment((this.#x + x) / 2, (this.#y + y) / 2, x, y);
    return this;
  }

  quadTo(controlX: number, controlY: number, x: number, y: number): ShapePen {
    finite('quadTo', controlX, controlY, x, y);
    this.#segment(controlX, controlY, x, y);
    return this;
  }

  cubicTo(x1: number, y1: number, x2: number, y2: number, x: number, y: number): ShapePen {
    finite('cubicTo', x1, y1, x2, y2, x, y);
    const x0 = this.#x;
    const y0 = this.#y;
    // A cubic's distance from its fitted quadratic falls with the cube of the piece count, from its third difference.
    const third = Math.hypot(x - 3 * x2 + 3 * x1 - x0, y - 3 * y2 + 3 * y1 - y0);
    const extent = Math.max(
      Math.max(x0, x1, x2, x) - Math.min(x0, x1, x2, x),
      Math.max(y0, y1, y2, y) - Math.min(y0, y1, y2, y),
    );
    const error = (Math.sqrt(3) / 36) * third;
    const pieces = extent === 0 ? 1 : Math.ceil(Math.cbrt(error / (extent * CUBIC_TOLERANCE)));
    const count = Math.min(Math.max(pieces, 1), MAX_CUBIC_PIECES);
    const at = (t: number, a: number, b: number, c: number, d: number) => {
      const s = 1 - t;
      return s * s * s * a + 3 * s * s * t * b + 3 * s * t * t * c + t * t * t * d;
    };
    let previousX = x0;
    let previousY = y0;
    for (let index = 1; index <= count; index += 1) {
      const end = index / count;
      const middle = (index - 0.5) / count;
      const nextX = index === count ? x : at(end, x0, x1, x2, x);
      const nextY = index === count ? y : at(end, y0, y1, y2, y);
      this.#segment(
        2 * at(middle, x0, x1, x2, x) - (previousX + nextX) / 2,
        2 * at(middle, y0, y1, y2, y) - (previousY + nextY) / 2,
        nextX,
        nextY,
        index > 1,
      );
      previousX = nextX;
      previousY = nextY;
    }
    return this;
  }

  arcTo(
    radiusX: number,
    radiusY: number,
    rotation: number,
    largeArc: boolean,
    sweep: boolean,
    x: number,
    y: number,
  ): ShapePen {
    finite('arcTo', radiusX, radiusY, rotation, x, y);
    if (x === this.#x && y === this.#y) return this;
    if (Math.fround(radiusX) === 0 || Math.fround(radiusY) === 0) return this.lineTo(x, y);
    // SVG 2, appendix B.2.4: the center from the endpoints, in the ellipse's own axes.
    const angle = (rotation * Math.PI) / 180;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const halfX = (this.#x - x) / 2;
    const halfY = (this.#y - y) / 2;
    const u = cos * halfX + sin * halfY;
    const v = cos * halfY - sin * halfX;
    let rx = Math.abs(radiusX);
    let ry = Math.abs(radiusY);
    const excess = (u / rx) ** 2 + (v / ry) ** 2;
    if (excess > 1) {
      rx *= Math.sqrt(excess);
      ry *= Math.sqrt(excess);
    }
    const ratio = Math.min(excess, 1);
    const offset = (largeArc === sweep ? -1 : 1) * Math.sqrt((1 - ratio) / ratio);
    const centerU = (offset * rx * v) / ry;
    const centerV = (-offset * ry * u) / rx;
    const from = Math.atan2((v - centerV) / ry, (u - centerU) / rx);
    let delta = Math.atan2((-v - centerV) / ry, (-u - centerU) / rx) - from;
    if (sweep && delta < 0) delta += 2 * Math.PI;
    if (!sweep && delta > 0) delta -= 2 * Math.PI;
    const middleX = (this.#x + x) / 2;
    const middleY = (this.#y + y) / 2;
    const place = (theta: number, radius: number): readonly [number, number] => {
      const px = centerU + rx * radius * Math.cos(theta);
      const py = centerV + ry * radius * Math.sin(theta);
      return [cos * px - sin * py + middleX, sin * px + cos * py + middleY];
    };
    const count = Math.max(1, Math.ceil(Math.abs(delta) / ARC_STEP));
    const half = delta / count / 2;
    for (let index = 0; index < count; index += 1) {
      const control = place(from + (2 * index + 1) * half, 1 / Math.cos(half));
      const end = index === count - 1 ? ([x, y] as const) : place(from + (2 * index + 2) * half, 1);
      this.#segment(control[0], control[1], end[0], end[1], index > 0);
    }
    return this;
  }

  close(): ShapePen {
    const gap = Math.hypot(this.#x - this.#startX, this.#y - this.#startY);
    // Relative commands come back to within a rounding error of the start. A line over that has no real direction.
    const rounding = CLOSING_ROUNDING * Math.max(Math.abs(this.#startX), Math.abs(this.#startY));
    if (gap > rounding) this.lineTo(this.#startX, this.#startY);
    else if (gap > 0) this.#endAtStart();
    this.#end(true);
    return this;
  }

  rect(x: number, y: number, width: number, height: number, radius = 0): ShapePen {
    finite('rect', x, y, width, height, radius);
    const r = Math.min(Math.max(radius, 0), Math.abs(width) / 2, Math.abs(height) / 2);
    const rx = r * Math.sign(width);
    const ry = r * Math.sign(height);
    const right = x + width;
    const bottom = y + height;
    this.moveTo(x + rx, y);
    this.lineTo(right - rx, y);
    if (r === 0) return this.lineTo(right, bottom).lineTo(x, bottom).close();
    const sweep = rx > 0 === ry > 0;
    return this.arcTo(r, r, 0, false, sweep, right, y + ry)
      .lineTo(right, bottom - ry)
      .arcTo(r, r, 0, false, sweep, right - rx, bottom)
      .lineTo(x + rx, bottom)
      .arcTo(r, r, 0, false, sweep, x, bottom - ry)
      .lineTo(x, y + ry)
      .arcTo(r, r, 0, false, sweep, x + rx, y)
      .close();
  }

  ellipse(centerX: number, centerY: number, radiusX: number, radiusY = radiusX): ShapePen {
    finite('ellipse', centerX, centerY, radiusX, radiusY);
    const left = centerX - radiusX;
    const right = centerX + radiusX;
    return this.moveTo(right, centerY)
      .arcTo(radiusX, radiusY, 0, false, true, left, centerY)
      .arcTo(radiusX, radiusY, 0, false, true, right, centerY)
      .close();
  }

  polygon(points: readonly number[], closed = true): ShapePen {
    if (points.length % 2 !== 0) throw new GlyphInputError(['path', 'polygon'], 'polygon takes x, y pairs');
    for (let index = 0; index < points.length; index += 2) {
      if (index === 0) this.moveTo(points[0]!, points[1]!);
      else this.lineTo(points[index]!, points[index + 1]!);
    }
    return closed && points.length > 0 ? this.close() : this;
  }

  add(source: ShapePath, x = 0, y = 0, scale = 1): ShapePen {
    finite('add', x, y, scale);
    let segment = 0;
    for (const [contour, end] of source.contourEnds.entries()) {
      for (const first = segment; segment < end; segment += 1) {
        const offset = segment * SEGMENT_STRIDE;
        const p = (index: number) => source.segments[offset + index]! * scale + (index % 2 === 0 ? x : y);
        if (segment === first) this.moveTo(p(0), p(1));
        this.#segment(p(2), p(3), p(4), p(5), source.smooth[segment] === 1);
      }
      if (source.closed[contour] === 1) this.close();
    }
    return this;
  }

  svg(d: string): ShapePen {
    drawPathData(this, d, () => [this.#x, this.#y]);
    return this;
  }

  finish(): ShapePath {
    this.#end(false);
    return new ShapePath(
      new Float32Array(this.#segments),
      new Uint32Array(this.#ends),
      new Uint8Array(this.#closed),
      new Uint8Array(this.#smooth),
    );
  }

  /** Moves the end of the contour's last segment onto its start. */
  #endAtStart(): void {
    if (this.#segments.length / SEGMENT_STRIDE === this.#contour) return;
    const smooth = this.#smooth.pop() === 1;
    const [x, y, controlX, controlY] = this.#segments.splice(-SEGMENT_STRIDE) as [number, number, number, number];
    this.#x = x;
    this.#y = y;
    this.#segment(controlX, controlY, this.#startX, this.#startY, smooth);
  }

  /** A segment without extent once stored draws nothing and has no direction, so it is left out. */
  #segment(controlX: number, controlY: number, x: number, y: number, smooth = false): void {
    const startX = Math.fround(this.#x);
    const startY = Math.fround(this.#y);
    const still =
      Math.fround(controlX) === startX &&
      Math.fround(controlY) === startY &&
      Math.fround(x) === startX &&
      Math.fround(y) === startY;
    if (!still) {
      this.#segments.push(this.#x, this.#y, controlX, controlY, x, y);
      this.#smooth.push(smooth ? 1 : 0);
    }
    this.#x = x;
    this.#y = y;
  }

  #end(closed: boolean): void {
    const end = this.#segments.length / SEGMENT_STRIDE;
    if (end > this.#contour) {
      this.#ends.push(end);
      this.#closed.push(closed ? 1 : 0);
      this.#contour = end;
    }
    this.#x = this.#startX;
    this.#y = this.#startY;
  }
}

function finite(method: string, ...values: readonly number[]): void {
  // A path is stored in single precision, which must hold them too.
  if (!values.every((value) => Number.isFinite(Math.fround(value)))) {
    throw new GlyphInputError(['path', method], `${method} takes finite numbers, not ${values.join(', ')}`);
  }
}

const ARGUMENT_COUNTS: Readonly<Record<string, number>> = {
  M: 2,
  L: 2,
  H: 1,
  V: 1,
  Q: 4,
  T: 2,
  C: 6,
  S: 4,
  A: 7,
  Z: 0,
};
const NUMBER = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;
const SEPARATOR = /[\s,]*/y;

/** Draws SVG path data (SVG 2, chapter 9), throwing where the grammar stops. */
function drawPathData(pen: ShapePen, d: string, position: () => readonly [number, number]): void {
  let index = 0;
  const skip = () => {
    SEPARATOR.lastIndex = index;
    SEPARATOR.exec(d);
    index = SEPARATOR.lastIndex;
  };
  const refuse = (): never => {
    throw new GlyphInputError(
      ['path'],
      `SVG path data is not valid at character ${index}: "${d.slice(index, index + 12)}"`,
    );
  };
  // An arc's flags are single digits that need no separator after them.
  const number = (flag: boolean): number => {
    skip();
    if (flag) {
      const digit = d[index];
      if (digit !== '0' && digit !== '1') refuse();
      index += 1;
      return Number(digit);
    }
    NUMBER.lastIndex = index;
    const match = NUMBER.exec(d);
    if (match === null) return refuse();
    index = NUMBER.lastIndex;
    return Number(match[0]);
  };

  // The last control point of the previous curve, which T and S reflect.
  let quadratic: readonly [number, number] | undefined;
  let cubic: readonly [number, number] | undefined;
  let first = true;
  for (skip(); index < d.length; skip()) {
    let command = d[index]!;
    let name = command.toUpperCase();
    const count = ARGUMENT_COUNTS[name];
    if (count === undefined || (first && name !== 'M')) refuse();
    first = false;
    index += 1;
    do {
      const relative = command !== name;
      const [x0, y0] = position();
      const values: number[] = [];
      for (let argument = 0; argument < count!; argument += 1) {
        values.push(number(name === 'A' && (argument === 3 || argument === 4)));
      }
      const ox = relative ? x0 : 0;
      const oy = relative ? y0 : 0;
      const [a = 0, b = 0, c = 0, e = 0, f = 0, g = 0, h = 0] = values;
      let nextQuadratic: typeof quadratic;
      let nextCubic: typeof cubic;
      switch (name) {
        case 'M':
          pen.moveTo(a + ox, b + oy);
          // Further pairs after a moveto are lines.
          name = 'L';
          command = relative ? 'l' : 'L';
          break;
        case 'L':
          pen.lineTo(a + ox, b + oy);
          break;
        case 'H':
          pen.lineTo(a + ox, y0);
          break;
        case 'V':
          pen.lineTo(x0, a + oy);
          break;
        case 'Q':
          nextQuadratic = [a + ox, b + oy];
          pen.quadTo(a + ox, b + oy, c + ox, e + oy);
          break;
        case 'T':
          nextQuadratic = quadratic === undefined ? [x0, y0] : [2 * x0 - quadratic[0], 2 * y0 - quadratic[1]];
          pen.quadTo(nextQuadratic[0], nextQuadratic[1], a + ox, b + oy);
          break;
        case 'C':
          nextCubic = [c + ox, e + oy];
          pen.cubicTo(a + ox, b + oy, c + ox, e + oy, f + ox, g + oy);
          break;
        case 'S': {
          const control = cubic === undefined ? [x0, y0] : [2 * x0 - cubic[0], 2 * y0 - cubic[1]];
          nextCubic = [a + ox, b + oy];
          pen.cubicTo(control[0]!, control[1]!, a + ox, b + oy, c + ox, e + oy);
          break;
        }
        case 'A':
          pen.arcTo(a, b, c, e === 1, f === 1, g + ox, h + oy);
          break;
        default:
          pen.close();
      }
      quadratic = nextQuadratic;
      cubic = nextCubic;
      skip();
      // Numbers that follow are the same command again; one without numbers never repeats.
      if (count === 0) break;
    } while (index < d.length && /[\d.+-]/.test(d[index]!));
  }
}

export function curveBounds(segments: Float32Array): ShapeBounds {
  if (segments.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
  const low = [Infinity, Infinity];
  const high = [-Infinity, -Infinity];
  for (let offset = 0; offset < segments.length; offset += SEGMENT_STRIDE) {
    for (const axis of [0, 1]) {
      const start = segments[offset + axis]!;
      const control = segments[offset + 2 + axis]!;
      const end = segments[offset + 4 + axis]!;
      const include = (value: number) => {
        low[axis] = Math.min(low[axis]!, value);
        high[axis] = Math.max(high[axis]!, value);
      };
      include(start);
      include(end);
      const curvature = start - 2 * control + end;
      const t = curvature === 0 ? 0 : (start - control) / curvature;
      if (t > 0 && t < 1) include((1 - t) * (1 - t) * start + 2 * (1 - t) * t * control + t * t * end);
    }
  }
  return { x: low[0]!, y: low[1]!, width: high[0]! - low[0]!, height: high[1]! - low[1]! };
}

/** Gauss-Legendre nodes and weights on [-1, 1], ten points. */
const NODES = [0.1488743389816312, 0.4333953941292472, 0.6794095682990244, 0.8650633666889845, 0.9739065285171717];
const WEIGHTS = [0.2955242247147529, 0.2692667193099963, 0.219086362515982, 0.1494513491505806, 0.0666713443086881];

/** The length of the quadratic at `offset` from its start to parameter `end`. */
export function quadraticLength(segments: ArrayLike<number>, offset: number, end: number): number {
  const dx0 = 2 * (segments[offset + 2]! - segments[offset]!);
  const dy0 = 2 * (segments[offset + 3]! - segments[offset + 1]!);
  const ddx = 2 * (segments[offset + 4]! - segments[offset + 2]!) - dx0;
  const ddy = 2 * (segments[offset + 5]! - segments[offset + 3]!) - dy0;
  const pull = ddx * ddx + ddy * ddy;
  const slowest = -(dx0 * ddx + dy0 * ddy) / pull;
  if (slowest > -1 && slowest < 2) {
    // The curve is slowest near this piece of it, which samples would step over: the exact integral, taken from there.
    const least = (dx0 * ddy - dy0 * ddx) ** 2 / pull;
    const root = Math.sqrt(pull);
    const from = (t: number) => {
      const u = t - slowest;
      const bend = least === 0 ? 0 : (least / root) * Math.asinh(u * (pull / Math.sqrt(least * pull)));
      return (u * Math.sqrt(pull * u * u + least) + bend) / 2;
    };
    return from(end) - from(0);
  }
  const speed = (t: number) => Math.hypot(dx0 + ddx * t, dy0 + ddy * t);
  const half = end / 2;
  let sum = 0;
  for (let index = 0; index < NODES.length; index += 1) {
    const step = NODES[index]! * half;
    sum += WEIGHTS[index]! * (speed(half - step) + speed(half + step));
  }
  return sum * half;
}

function parameterAt(segments: Float32Array, offset: number, distance: number): number {
  let low = 0;
  let high = 1;
  // Length grows with the parameter, so halving converges; 30 steps pass float precision.
  for (let step = 0; step < 30; step += 1) {
    const middle = (low + high) / 2;
    if (quadraticLength(segments, offset, middle) < distance) low = middle;
    else high = middle;
  }
  return (low + high) / 2;
}

function quadraticPoint(segments: Float32Array, offset: number, t: number): ShapePathPoint {
  const s = 1 - t;
  const [x0, y0, x1, y1, x2, y2] = segments.subarray(offset, offset + SEGMENT_STRIDE) as unknown as readonly [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  let dx = s * (x1 - x0) + t * (x2 - x1);
  let dy = s * (y1 - y0) + t * (y2 - y1);
  let speed = Math.hypot(dx, dy);
  // A control on an endpoint has no velocity there; the chord gives the direction.
  if (speed === 0) {
    dx = x2 - x0;
    dy = y2 - y0;
    speed = Math.hypot(dx, dy) || 1;
  }
  return {
    x: s * s * x0 + 2 * s * t * x1 + t * t * x2,
    y: s * s * y0 + 2 * s * t * y1 + t * t * y2,
    tangentX: dx / speed,
    tangentY: dy / speed,
  };
}

/** The winding number at a point: signed crossings of the ray towards +x, with every contour closed. */
function windingAt(source: ShapePath, x: number, y: number): number {
  const { segments, contourEnds } = source;
  let winding = 0;
  let segment = 0;
  for (const end of contourEnds) {
    const start = segment * SEGMENT_STRIDE;
    for (; segment < end; segment += 1) winding += crossings(segments, segment * SEGMENT_STRIDE, x, y);
    const last = (end - 1) * SEGMENT_STRIDE;
    const x0 = segments[last + 4]!;
    const y0 = segments[last + 5]!;
    const x2 = segments[start]!;
    const y2 = segments[start + 1]!;
    winding += crossings([x0, y0, (x0 + x2) / 2, (y0 + y2) / 2, x2, y2], 0, x, y);
  }
  return winding;
}

function crossings(segments: ArrayLike<number>, offset: number, x: number, y: number): number {
  const y0 = segments[offset + 1]! - y;
  const y1 = segments[offset + 3]! - y;
  const y2 = segments[offset + 5]! - y;
  const a = y0 - 2 * y1 + y2;
  const b = y0 - y1;
  let winding = 0;
  // Half-open on each monotonic piece, so a crossing at a shared endpoint counts once.
  const split = a === 0 ? -1 : b / a;
  const pieces = split > 0 && split < 1 ? [0, split, 1] : [0, 1];
  const at = (t: number) => (t === 0 ? y0 : t === 1 ? y2 : a * t * t - 2 * b * t + y0);
  for (let index = 1; index < pieces.length; index += 1) {
    let from = pieces[index - 1]!;
    let to = pieces[index]!;
    const rises = at(from) < 0;
    if (rises === at(to) < 0) continue;
    for (let step = 0; step < 40; step += 1) {
      const middle = (from + to) / 2;
      if (at(middle) < 0 === rises) from = middle;
      else to = middle;
    }
    const s = 1 - to;
    const hit = s * s * segments[offset]! + 2 * s * to * segments[offset + 2]! + to * to * segments[offset + 4]!;
    if (hit > x) winding += rises ? 1 : -1;
  }
  return winding;
}

const SAMPLES = 16;

function segmentDistance(segments: Float32Array, offset: number, x: number, y: number): number {
  const px = segments[offset]! - x;
  const py = segments[offset + 1]! - y;
  const ax = segments[offset + 2]! - segments[offset]!;
  const ay = segments[offset + 3]! - segments[offset + 1]!;
  const bx = segments[offset + 4]! - 2 * segments[offset + 2]! + segments[offset]!;
  const by = segments[offset + 5]! - 2 * segments[offset + 3]! + segments[offset + 1]!;
  const distance = (t: number) => Math.hypot(px + 2 * ax * t + bx * t * t, py + 2 * ay * t + by * t * t);
  // The squared distance is a quartic with at most two minima: sample, then narrow around each sample below its
  // neighbors, since the lower of two such samples need not be next to the lower minimum.
  const sampled = Array.from({ length: SAMPLES + 1 }, (_, index) => distance(index / SAMPLES));
  let nearest = Math.min(...sampled);
  for (const [index, value] of sampled.entries()) {
    if (value > (sampled[index - 1] ?? Infinity) || value > (sampled[index + 1] ?? Infinity)) continue;
    let low = Math.max(index - 1, 0) / SAMPLES;
    let high = Math.min(index + 1, SAMPLES) / SAMPLES;
    for (let step = 0; step < 24; step += 1) {
      const left = low + (high - low) / 3;
      const right = high - (high - low) / 3;
      if (distance(left) < distance(right)) high = right;
      else low = left;
    }
    nearest = Math.min(nearest, distance((low + high) / 2));
  }
  return nearest;
}
