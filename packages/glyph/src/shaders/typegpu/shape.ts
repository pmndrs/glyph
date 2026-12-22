/**
 * Fills and strokes in TypeGPU: the maths of `shaders/tsl/shape.ts`, without a host. A host reads the shape's record
 * and state, places the corner {@link shapeCorner} returns, and paints what {@link shapeCoverage} covers.
 */
import tgpu, { d, std } from 'typegpu';

import {
  BAND_OFFSET_BITS,
  STROKE_CLOSED,
  STROKE_FLAG_RANGE,
  STROKE_JOINT_END,
  STROKE_JOINT_START,
  STROKE_SEAM_END,
  STROKE_SEAM_START,
  STROKE_SMOOTH_END,
  STROKE_SMOOTH_START,
} from '../../shape/encode.js';
import {
  SHAPE_CAP_ROUND,
  SHAPE_CAP_SQUARE,
  SHAPE_EVEN_ODD,
  SHAPE_HIDDEN,
  SHAPE_JOIN_MITER,
  SHAPE_JOIN_ROUND,
  SHAPE_SCREEN_WIDTH,
} from '../../shape/state.js';
import { slugDilate } from './slug/core/dilate.js';
import { SlugShaderGlyph, slugRenderAtFootprint } from './slug/slug-render.js';
import { slugCurveCountSlot, slugReferenceOffsetSlot, slugUnpackHalvesSlot } from './slug/slug-texture.js';

/** In pixels: how far the line dividing a joint is moved, and how far each side reaches over it. */
const DIVIDE_OFFSET = 0.0137;
const DIVIDE_OVERLAP = 0.002;
const REFERENCE_MASK = 2 ** BAND_OFFSET_BITS - 1;
const FAR = 1e20;

/** The texels of one record of the table, in order; a fill's has no fifth. `src/shape/encode.ts` documents both. */
export const TypeGpuShapeRecord: d.WgslStruct<{
  first: d.Vec4f;
  second: d.Vec4f;
  third: d.Vec4f;
  own: d.Vec4f;
  others: d.Vec4f;
}> = /* @__PURE__ */ d.struct({
  first: d.vec4f,
  second: d.vec4f,
  third: d.vec4f,
  own: d.vec4f,
  others: d.vec4f,
});
export type TypeGpuShapeRecord = d.InferGPU<typeof TypeGpuShapeRecord>;

const ShapeQuad: d.WgslStruct<{ origin: d.Vec2f; axis: d.Vec2f; low: d.Vec2f; high: d.Vec2f; drawn: d.Bool }> =
  /* @__PURE__ */ d.struct({
    /** Where the quad's own axes start and point, in path units. */
    origin: d.vec2f,
    axis: d.vec2f,
    low: d.vec2f,
    high: d.vec2f,
    drawn: d.bool,
  });
type ShapeQuad = d.InferGPU<typeof ShapeQuad>;

/** What every joint of a segment needs to know of the pixel. */
const StrokePixel: d.WgslStruct<{
  dx: d.Vec2f;
  dy: d.Vec2f;
  radius: d.F32;
  halfWidth: d.F32;
  across: d.F32;
  beside: d.F32;
  beyond: d.F32;
  along: d.F32;
  miterLimit: d.F32;
  style: d.U32;
}> = /* @__PURE__ */ d.struct({
  dx: d.vec2f,
  dy: d.vec2f,
  /** Half the width as the shape states it: path units, or pixels for a screen-width line. */
  radius: d.f32,
  // Half the width across the line, in pixels. Not `half`: GLSL reserves it, and the generator renames no fields.
  halfWidth: d.f32,
  across: d.f32,
  beside: d.f32,
  beyond: d.f32,
  along: d.f32,
  miterLimit: d.f32,
  style: d.u32,
});
type StrokePixel = d.InferGPU<typeof StrokePixel>;

function has(flags: /* u32 */ number, flag: /* u32 */ number): boolean {
  'use gpu';
  return (flags & flag) !== d.u32(0);
}

function cross2(a: d.v2f, b: d.v2f): /* f32 */ number {
  'use gpu';
  return a.x * b.y - a.y * b.x;
}

function perpendicular(v: d.v2f): d.v2f {
  'use gpu';
  return d.vec2f(-v.y, v.x);
}

/** The miter's reach past a joint: the tangent of half the turn. */
function miterReach(entering: d.v2f, leaving: d.v2f, flags: /* u32 */ number, limit: /* f32 */ number): number {
  'use gpu';
  const sum = std.length(entering.add(leaving));
  const drawnMiter = has(flags, d.u32(SHAPE_JOIN_MITER)) && sum * limit >= 2;
  return std.select(d.f32(0), std.length(entering.sub(leaving)) / std.max(sum, 1e-6), drawnMiter);
}

/** Device pixels one path unit spans at `middle` along one of the projection's columns. */
function pixelsAlong(column: d.v4f, middle: d.v4f, viewport: d.v2f): /* f32 */ number {
  'use gpu';
  const step = column.xy.mul(middle.w).sub(middle.xy.mul(column.w)).mul(viewport);
  return std.length(step) / (middle.w * middle.w * 2);
}

/** The box one instance can touch, before the antialiasing fringe. */
function shapeQuad(
  isStroke: boolean,
  record: TypeGpuShapeRecord,
  line: d.v4f,
  dash: d.v4f,
  projection: d.m4x4f,
  viewport: d.v2f,
): ShapeQuad {
  'use gpu';
  const flags = d.u32(line.w + 0.5);
  const shown = !has(flags, d.u32(SHAPE_HIDDEN));
  const first = d.vec4f(record.first);
  if (!isStroke) {
    return ShapeQuad({ origin: first.xy, axis: d.vec2f(1, 0), low: d.vec2f(0), high: first.zw, drawn: shown });
  }
  const second = d.vec4f(record.second);
  const chord = second.xy.sub(first.xy);
  const chordLength = std.length(chord);
  const axis = chord.div(chordLength);
  const control = first.zw.sub(first.xy);
  const controlX = std.dot(control, axis);
  const controlY = cross2(axis, control);
  // A screen-width line is as wide in path units as its pixels are there; the margin covers the change of scale
  // along a segment seen in perspective, and the fragment shader draws the exact width.
  const middle = std.mul(projection, d.vec4f(first.xy.add(second.xy).mul(0.5), 0, 1));
  const scale = std.min(
    pixelsAlong(projection.columns[0], middle, viewport),
    pixelsAlong(projection.columns[1], middle, viewport),
  );
  const halfWidth = std.select(line.x, (line.x * 1.5) / std.max(scale, 1e-6), has(flags, d.u32(SHAPE_SCREEN_WIDTH)));
  const reach = std.max(
    d.f32(1),
    miterReach(record.others.xy, record.own.xy, flags, dash.w),
    miterReach(record.own.zw, record.others.zw, flags, dash.w),
  );
  const pad = halfWidth * std.sqrt(reach * reach + 1);
  // A segment wholly outside the trimmed part draws nothing.
  const start = second.z;
  const end = start + record.third.x + record.third.y;
  const drawn =
    shown && line.x > 0 && line.z > line.y && end + pad >= line.y * second.w && start - pad <= line.z * second.w;
  return ShapeQuad({
    origin: first.xy,
    axis,
    low: d.vec2f(std.min(controlX, 0), std.min(controlY, 0)).sub(pad),
    high: d.vec2f(std.max(controlX, chordLength), std.max(controlY, 0)).add(pad),
    drawn,
  });
}

/**
 * Where corner `unit` of an instance's `[0, 1]` quad lies in path units, widened by the antialiasing fringe. Every
 * corner of an instance that draws nothing is the same point.
 *
 * `line` and `dash` are the shape's sixth and seventh state texels. `projection` takes a path point to the clip space
 * of a `viewport` measured in device pixels.
 */
export function shapeCorner(
  unit: d.v2f,
  isStroke: boolean,
  record: TypeGpuShapeRecord,
  line: d.v4f,
  dash: d.v4f,
  projection: d.m4x4f,
  viewport: d.v2f,
): d.v2f {
  'use gpu';
  const quad = shapeQuad(isStroke, record, line, dash, projection, viewport);
  // A quad's own axes: a segment's lie along its chord, a fill's along the path's.
  const upward = perpendicular(quad.axis);
  const right = std.mul(projection, d.vec4f(quad.axis, 0, 0));
  const up = std.mul(projection, d.vec4f(upward, 0, 0));
  const origin = std.mul(projection, d.vec4f(quad.origin, 0, 1));
  const corner = std.mix(quad.low, quad.high, unit);
  const dilated = slugDilate(
    corner,
    unit.sub(0.5),
    corner,
    d.f32(1),
    d.vec4f(right.x, up.x, 0, origin.x),
    d.vec4f(right.y, up.y, 0, origin.y),
    d.vec4f(right.w, up.w, 0, origin.w),
    viewport,
  );
  const placed = quad.origin.add(quad.axis.mul(dilated.x)).add(upward.mul(dilated.y));
  return std.select(quad.origin, placed, quad.drawn);
}

/** A fill's control point: two 16-bit fractions of the path's em square, by arithmetic both shader languages have. */
function shapePoint(word: /* u32 */ number): d.v2f {
  'use gpu';
  return d.vec2f(d.f32(word & d.u32(0xffff)), d.f32(word >>> d.u32(16))).div(65_535);
}

function shapeReferenceOffset(header: /* u32 */ number): /* u32 */ number {
  'use gpu';
  return header & d.u32(REFERENCE_MASK);
}

function shapeCurveCount(header: /* u32 */ number): /* u32 */ number {
  'use gpu';
  return header >>> d.u32(BAND_OFFSET_BITS);
}

const renderFill: typeof slugRenderAtFootprint = /* @__PURE__ */ tgpu
  .fn(slugRenderAtFootprint)
  .with(slugUnpackHalvesSlot, shapePoint)
  .with(slugReferenceOffsetSlot, shapeReferenceOffset)
  .with(slugCurveCountSlot, shapeCurveCount);

/**
 * How much of a pixel a fill covers. `dx` and `dy` are the coordinate's screen derivatives.
 * @note Uses the resource slots and width accessors exported by `slug-texture`.
 */
export function shapeFillCoverage(
  coordinate: d.v2f,
  dx: d.v2f,
  dy: d.v2f,
  record: TypeGpuShapeRecord,
  line: d.v4f,
): /* f32 */ number {
  'use gpu';
  const starts = d.vec4u(record.third.add(0.5));
  const last = d.vec4f(record.own);
  return renderFill(
    SlugShaderGlyph({
      curveBaseTexel: d.u32(0),
      horizontalHeaderBase: starts.x,
      verticalHeaderBase: starts.y,
      referenceBase: starts.z,
      horizontalBandCount: starts.w,
      verticalBandCount: d.u32(last.x + 0.5),
      bandTransform: record.second,
    }),
    coordinate.mul(last.y).add(last.zw),
    std.abs(dx).add(std.abs(dy)).mul(last.y),
    has(d.u32(line.w + 0.5), d.u32(SHAPE_EVEN_ODD)),
  );
}

/** Path units one pixel spans along a direction, from the plane's own projection. */
function footprint(along: d.v2f, dx: d.v2f, dy: d.v2f): /* f32 */ number {
  'use gpu';
  return std.max(std.length(d.vec2f(std.dot(along, dx), std.dot(along, dy))), 1e-12);
}

/** The part of a pixel-wide window at distance `at` that a band of half width `halfWidth` covers, however thin it is. */
function bandCoverage(halfWidth: /* f32 */ number, at: /* f32 */ number): /* f32 */ number {
  'use gpu';
  return std.saturate(halfWidth - at + 0.5) - std.saturate(-halfWidth - at + 0.5);
}

/**
 * The same for a round end or corner, `forward` pixels along and `sideways` across from its centre. Its radius is a
 * length on the path's plane, which a tilted view foreshortens unequally; a screen-width line's is one of pixels.
 */
function roundCoverage(forward: /* f32 */ number, sideways: /* f32 */ number, pixel: StrokePixel): /* f32 */ number {
  'use gpu';
  const pixels = d.vec2f(forward, sideways);
  if (has(pixel.style, d.u32(SHAPE_SCREEN_WIDTH))) return bandCoverage(pixel.radius, std.length(pixels));
  const spans = d.vec2f(pixel.along, pixel.across);
  const units = pixels.mul(spans);
  const reach = std.max(std.length(units), 1e-12);
  // On the centre itself there is no direction to measure along, so the pixel is at least as wide as at its narrowest.
  const span = std.max(std.length(units.mul(spans)) / reach, std.min(pixel.along, pixel.across));
  return bandCoverage(pixel.radius / span, reach / span);
}

/** How far outside one dash the pixel lies; only a dash with a part inside the drawn interval exists. */
function outsideDash(
  start: /* f32 */ number,
  size: /* f32 */ number,
  s: /* f32 */ number,
  begin: /* f32 */ number,
  finish: /* f32 */ number,
  total: /* f32 */ number,
): /* f32 */ number {
  'use gpu';
  const low = std.max(start, begin);
  const high = std.min(start + size, finish);
  const exists = low <= high && start < total && start + size > 0;
  return std.select(d.f32(FAR), std.max(low - s, s - high), exists);
}

/** What is left of a segment's coverage at a joint, whose two segments share out the pixels around it. */
function jointCoverage(
  covered: /* f32 */ number,
  entering: d.v2f,
  leaving: d.v2f,
  toJoint: d.v2f,
  isBeyond: boolean,
  side: /* f32 */ number,
  reach: /* f32 */ number,
  isSmooth: boolean,
  pixel: StrokePixel,
): /* f32 */ number {
  'use gpu';
  const turn = entering.add(leaving);
  // A path that doubles straight back has no middle direction: its two segments then share the line lengthwise.
  const doubles = std.dot(turn, turn) < 1e-8;
  const middle = std.select(turn, perpendicular(entering), doubles);
  // The two segments interpolate a pixel's place apart, so on the dividing line itself both could disown it. The
  // line is moved off the places symmetric drawings put pixels, and what rounding could still lose, both keep.
  const moved = std.select(DIVIDE_OFFSET * side + DIVIDE_OVERLAP, d.f32(DIVIDE_OVERLAP), doubles);
  const past = std.dot(toJoint, middle) * side - footprint(middle, pixel.dx, pixel.dy) * moved;
  // The inner side of a turn is shared out only as far as both segments run; past that they may cover alone.
  if (past > 0 && (isBeyond || std.dot(toJoint, toJoint) < reach * reach)) return d.f32(0);
  const cosine = std.length(turn) * 0.5;
  // A turn this slight has no corner to shape.
  if (!isBeyond || cosine >= 0.9999) return covered;
  if (isSmooth || has(pixel.style, d.u32(SHAPE_JOIN_ROUND))) {
    return roundCoverage(pixel.beyond / pixel.along, pixel.beside, pixel);
  }
  if (has(pixel.style, d.u32(SHAPE_JOIN_MITER)) && cosine * pixel.miterLimit >= 1) return covered;
  const outward = std.normalize(entering.sub(leaving));
  const width = footprint(outward, pixel.dx, pixel.dy);
  return covered * std.saturate((pixel.halfWidth * pixel.across * cosine - std.dot(toJoint, outward)) / width + 0.5);
}

/**
 * How much of a pixel one stroke segment covers, and its distance along the contour in path units. `dx` and `dy` are
 * the coordinate's screen derivatives.
 *
 * The pixel is placed by how far along the contour it lies (`s`) and how far beside it, which turns every end, dash
 * and trim into an interval test on `s`. At a joint each segment draws only its own side of the line that halves the
 * turn, so no pixel is painted twice and a translucent stroke stays even.
 */
export function shapeStrokeCoverage(
  coordinate: d.v2f,
  dx: d.v2f,
  dy: d.v2f,
  record: TypeGpuShapeRecord,
  line: d.v4f,
  dash: d.v4f,
): d.v2f {
  'use gpu';
  const second = d.vec4f(record.second);
  const third = d.vec4f(record.third);
  const own = d.vec4f(record.own);
  const others = d.vec4f(record.others);
  const word = d.u32(third.z + 0.5);
  const flags = word & d.u32(STROKE_FLAG_RANGE - 1);
  const startReach = (d.f32(std.intdiv(word, d.u32(STROKE_FLAG_RANGE))) / 65_535) * (third.x + third.y);
  const style = d.u32(line.w + 0.5);
  const p0 = record.first.xy;
  const p2 = second.xy;
  const a = record.first.zw.sub(p0);
  const b = p2.sub(record.first.zw).sub(a);
  const from = coordinate.sub(p0);

  // Newton steps on the squared distance, from the nearest point of the chord. A segment turns at most 36 degrees, and
  // a line converges in one.
  const chord = p2.sub(p0);
  let t = std.saturate(std.dot(from, chord) / std.dot(chord, chord));
  for (let step = 0; step < 3; step++) {
    const apart = a.mul(2).add(b.mul(t)).mul(t).sub(from);
    const pace = a.add(b.mul(t)).mul(2);
    const speed = std.dot(pace, pace);
    const curvature = std.max(speed + std.dot(apart, b) * 2, speed * 0.25, 1e-20);
    t = std.saturate(t - std.dot(apart, pace) / curvature);
  }
  const atStart = t <= 0;
  const atEnd = t >= 1;
  const velocity = a.add(b.mul(t)).mul(2);
  const direction = std.select(std.select(std.normalize(velocity), own.zw, atEnd), own.xy, atStart);
  const offset = from.sub(a.mul(2).add(b.mul(t)).mul(t));
  const beyond = std.dot(offset, direction);

  const across = footprint(perpendicular(direction), dx, dy);
  const along = footprint(direction, dx, dy);
  const beside = std.abs(cross2(direction, offset)) / across;
  const halfWidth = std.select(line.x / across, line.x, has(style, d.u32(SHAPE_SCREEN_WIDTH)));

  const s = second.z + t * (third.x + t * third.y) + beyond;
  const total = second.w;
  const trimmed = line.y > 0 || line.z < 1;

  // How far outside the drawn interval the pixel lies along the contour; negative inside it. A closed contour has no
  // ends until it is trimmed.
  const endless = has(flags, d.u32(STROKE_CLOSED)) && !trimmed;
  const begin = std.select(line.y * total, d.f32(-FAR), endless);
  const finish = std.select(line.z * total, d.f32(FAR), endless);
  let outside = std.max(begin - s, s - finish);
  if (dash.y > 0) {
    const period = dash.x + dash.y;
    const current = s - std.fract((s + dash.z) / period) * period;
    outside = std.min(
      outsideDash(current, dash.x, s, begin, finish, total),
      outsideDash(current + period, dash.x, s, begin, finish, total),
    );
  }
  // Beside a bend a pixel's step along the line is longer or shorter than along its centre.
  const stretch = std.max(1 - (std.dot(offset, b) * 2) / std.dot(velocity, velocity), 0);
  outside = (outside * std.select(stretch, d.f32(1), atStart || atEnd)) / along;

  const pixel = StrokePixel({
    dx,
    dy,
    radius: line.x,
    halfWidth,
    across,
    beside,
    beyond,
    along,
    miterLimit: dash.w,
    style,
  });
  let covered = bandCoverage(halfWidth, beside);
  if (has(style, d.u32(SHAPE_CAP_ROUND))) {
    covered = roundCoverage(std.max(outside, 0), beside, pixel);
  } else if (has(style, d.u32(SHAPE_CAP_SQUARE))) {
    const reach = std.select(line.x / along, line.x, has(style, d.u32(SHAPE_SCREEN_WIDTH)));
    covered = covered * std.saturate(reach - outside + 0.5);
  } else {
    covered = covered * std.saturate(0.5 - outside);
  }

  if (has(flags, d.u32(STROKE_JOINT_START)) && !(trimmed && has(flags, d.u32(STROKE_SEAM_START)))) {
    const isSmooth = has(flags, d.u32(STROKE_SMOOTH_START));
    const isBeyond = atStart && beyond < 0;
    covered = jointCoverage(covered, others.xy, own.xy, from, isBeyond, d.f32(-1), startReach, isSmooth, pixel);
  }
  if (has(flags, d.u32(STROKE_JOINT_END)) && !(trimmed && has(flags, d.u32(STROKE_SEAM_END)))) {
    const isSmooth = has(flags, d.u32(STROKE_SMOOTH_END));
    const isBeyond = atEnd && beyond > 0;
    const toEnd = coordinate.sub(p2);
    covered = jointCoverage(covered, own.zw, others.zw, toEnd, isBeyond, d.f32(1), third.w, isSmooth, pixel);
  }
  return d.vec2f(covered, s);
}

/**
 * How much of a pixel a fill or stroke covers, before paint alpha, and on a stroke the distance along the contour.
 * Takes derivatives, so call it outside control flow.
 * @note Uses the resource slots and width accessors exported by `slug-texture`.
 */
export function shapeCoverage(
  coordinate: d.v2f,
  isStroke: boolean,
  record: TypeGpuShapeRecord,
  line: d.v4f,
  dash: d.v4f,
): d.v2f {
  'use gpu';
  const dx = std.dpdx(coordinate);
  const dy = std.dpdy(coordinate);
  if (isStroke) return shapeStrokeCoverage(coordinate, dx, dy, record, line, dash);
  return d.vec2f(shapeFillCoverage(coordinate, dx, dy, record, line), 0);
}
