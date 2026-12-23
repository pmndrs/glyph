import * as TSL from 'three/tsl';
import type { Node } from 'three/webgpu';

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
import { gridLoad, paintColor } from './paint.js';
import {
  shapeNodes,
  type TslShapeInstance,
  type TslShapeResources,
  type TslShapeShaderOutput,
  type TslShapeTexels,
} from '../shared/shape-tsl.js';
import { slugDilateMatrix } from './slug/slug-dilate.js';
import { slugRender } from './slug/slug-render.js';
import type { SlugShaderPage } from './slug/slug-texture.js';

/** In pixels: how far the line dividing a joint is moved, and how far each side reaches over it. */
const DIVIDE_OFFSET = 0.0137;
const DIVIDE_OVERLAP = 0.002;

const has = (flags: Node<'uint'>, flag: number): Node<'bool'> => flags.bitAnd(TSL.uint(flag)).notEqual(TSL.uint(0));
const cross = (a: Node<'vec2'>, b: Node<'vec2'>): Node<'float'> => a.x.mul(b.y).sub(a.y.mul(b.x));
const perpendicular = (v: Node<'vec2'>): Node<'vec2'> => TSL.vec2(v.y.negate(), v.x);

/** The shape shader in TSL. */
export function shapeShader(instance: TslShapeInstance, resources: TslShapeResources): TslShapeShaderOutput {
  return shapeNodes(instance, resources, {
    corner: shapeCorner,
    coverage: shapeCoverage,
    gradient: (address, coordinate, paints, width) =>
      paintColor(gridLoad(paints, width), address, coordinate, TSL.vec3(0)),
  });
}

function shapeCorner(texels: TslShapeTexels, projection: Node<'mat4'>, viewport: Node<'vec2'>): Node<'vec2'> {
  const quad = shapeQuad(texels, projection, viewport);
  // A quad's own axes: a segment's lie along its chord, a fill's along the path's.
  const frame = projection.mul(
    TSL.mat4(
      TSL.vec4(quad.axis, 0, 0),
      TSL.vec4(perpendicular(quad.axis), 0, 0),
      TSL.vec4(0, 0, 1, 0),
      TSL.vec4(quad.origin, 0, 1),
    ),
  );
  const unit = TSL.positionGeometry.xy;
  const corner = TSL.mix(quad.low, quad.high, unit).toVar('shapeCorner');
  const dilated = slugDilateMatrix(corner, unit.sub(0.5), corner, TSL.float(1), frame, viewport);
  const placed = quad.origin
    .add(quad.axis.mul(dilated.position.x))
    .add(perpendicular(quad.axis).mul(dilated.position.y));
  return TSL.select(quad.drawn, placed, quad.origin);
}

function shapeCoverage(
  { isStroke, record, line, dash }: TslShapeTexels,
  coordinate: Node<'vec2'>,
  resources: TslShapeResources,
): { readonly coverage: Node<'float'>; readonly distance: Node<'float'> } {
  // Derivatives may not be taken under a condition, so both are taken here.
  const dx = TSL.dFdx(coordinate).toVar('shapeDx');
  const dy = TSL.dFdy(coordinate).toVar('shapeDy');
  const coverage = TSL.float(0).toVar('shapeCoverage');
  const distance = TSL.float(0).toVar('shapeDistance');
  TSL.If(isStroke, () => {
    const stroke = strokeCoverage(coordinate, dx, dy, record, line, dash);
    coverage.assign(stroke.coverage);
    distance.assign(stroke.distance);
  }).Else(() => {
    coverage.assign(fillCoverage(coordinate, dx, dy, record, line, resources));
  });
  return { coverage, distance };
}

interface ShapeQuad {
  /** Where the quad's own axes start and point, in path units. */
  readonly origin: Node<'vec2'>;
  readonly axis: Node<'vec2'>;
  readonly low: Node<'vec2'>;
  readonly high: Node<'vec2'>;
  readonly drawn: Node<'bool'>;
}

/** The box one instance can touch, before the antialiasing fringe. */
function shapeQuad(texels: TslShapeTexels, projection: Node<'mat4'>, viewport: Node<'vec2'>): ShapeQuad {
  const { isStroke, record, dash } = texels;
  const first = record[0].toVar('shapeRecord0');
  const line = texels.line.toVar('shapeLine');
  const flags = TSL.uint(line.w.add(0.5)).toVar('shapeFlags');
  const origin = first.xy.toVar('shapeOrigin');
  const axis = TSL.vec2(1, 0).toVar('shapeAxis');
  const low = TSL.vec2(0, 0).toVar('shapeLow');
  const high = first.zw.toVar('shapeHigh');
  const drawn = has(flags, SHAPE_HIDDEN).not().toVar('shapeDrawn');
  TSL.If(isStroke, () => {
    const second = record[1].toVar('shapeRecord1');
    const third = record[2];
    const own = record[3].toVar('shapeOwn');
    const others = record[4].toVar('shapeOthers');
    const chord = second.xy.sub(first.xy).toVar('shapeChord');
    const chordLength = TSL.length(chord).toVar('shapeChordLength');
    axis.assign(chord.div(chordLength));
    const control = first.zw.sub(first.xy).toVar('shapeControl');
    const controlX = TSL.dot(control, axis);
    const controlY = cross(axis, control);
    // A screen-width line is as wide in path units as its pixels are there; the margin covers the change of scale
    // along a segment seen in perspective, and the fragment shader draws the exact width.
    const middle = projection.mul(TSL.vec4(first.xy.add(second.xy).mul(0.5), 0, 1)).toVar('shapeMiddle');
    const pixels = (column: Node<'vec4'>) =>
      TSL.length(middle.w.mul(column.xy).sub(column.w.mul(middle.xy)).mul(viewport)).div(middle.w.mul(middle.w).mul(2));
    const scale = TSL.min(
      pixels(projection.mul(TSL.vec4(1, 0, 0, 0)) as Node<'vec4'>),
      pixels(projection.mul(TSL.vec4(0, 1, 0, 0)) as Node<'vec4'>),
    );
    const half = TSL.select(has(flags, SHAPE_SCREEN_WIDTH), line.x.mul(1.5).div(TSL.max(scale, 1e-6)), line.x).toVar(
      'shapeHalf',
    );
    // A miter reaches past its joint by the tangent of half the turn.
    const limit = dash.w;
    const miter = (entering: Node<'vec2'>, leaving: Node<'vec2'>) => {
      const sum = TSL.length(entering.add(leaving));
      const drawnMiter = has(flags, SHAPE_JOIN_MITER).and(sum.mul(limit).greaterThanEqual(2));
      return TSL.select(drawnMiter, TSL.length(entering.sub(leaving)).div(TSL.max(sum, 1e-6)), 0);
    };
    const reach = TSL.max(1, TSL.max(miter(others.xy, own.xy), miter(own.zw, others.zw)));
    const pad = half.mul(TSL.sqrt(reach.mul(reach).add(1))).toVar('shapePad');
    low.assign(TSL.vec2(TSL.min(controlX, 0), TSL.min(controlY, 0)).sub(pad));
    high.assign(TSL.vec2(TSL.max(controlX, chordLength), TSL.max(controlY, 0)).add(pad));
    // A segment wholly outside the trimmed part draws nothing.
    const start = second.z;
    const end = start.add(third.x).add(third.y);
    drawn.assign(
      drawn
        .and(line.x.greaterThan(0))
        .and(line.z.greaterThan(line.y))
        .and(end.add(pad).greaterThanEqual(line.y.mul(second.w)))
        .and(start.sub(pad).lessThanEqual(line.z.mul(second.w))),
    );
  });
  return { origin, axis, low, high, drawn };
}

function fillCoverage(
  coordinate: Node<'vec2'>,
  dx: Node<'vec2'>,
  dy: Node<'vec2'>,
  records: TslShapeTexels['record'],
  line: Node<'vec4'>,
  resources: TslShapeResources,
): Node<'float'> {
  const page: SlugShaderPage = {
    headerTexture: resources.headers,
    headerWidth: resources.atlasWidth,
    bandCurveTexture: resources.curves,
    bandCurveWidth: resources.atlasWidth,
    packing: {
      point: (word) => TSL.unpackUnorm2x16(word) as unknown as Node<'vec2'>,
      offsetBits: BAND_OFFSET_BITS,
    },
  };
  const [, bandTransform, starts, last] = records;
  const integer = (value: Node<'float'>) => TSL.uint(value.add(0.5));
  return slugRender(
    page,
    {
      curveBaseTexel: TSL.uint(0),
      horizontalHeaderBase: integer(starts.x),
      verticalHeaderBase: integer(starts.y),
      referenceBase: integer(starts.z),
      horizontalBandCount: integer(starts.w),
      verticalBandCount: integer(last.x),
      bandTransform,
    },
    coordinate.mul(last.y).add(last.zw).toVar('shapeEm'),
    {
      evenOdd: has(integer(line.w), SHAPE_EVEN_ODD),
      weightBoost: TSL.bool(false),
      emsPerPixel: TSL.abs(dx).add(TSL.abs(dy)).mul(last.y),
    },
  );
}

/**
 * How much of a pixel one stroke segment covers.
 *
 * The pixel is placed by how far along the contour it lies (`s`) and how far beside it (`v`), which turns every end,
 * dash and trim into an interval test on `s`. At a joint each segment draws only its own side of the line that halves
 * the turn, so no pixel is painted twice and a translucent stroke stays even.
 */
function strokeCoverage(
  q: Node<'vec2'>,
  dx: Node<'vec2'>,
  dy: Node<'vec2'>,
  records: TslShapeTexels['record'],
  line: Node<'vec4'>,
  dash: Node<'vec4'>,
): { readonly coverage: Node<'float'>; readonly distance: Node<'float'> } {
  const [first, second, third, own, others] = records;
  const word = TSL.uint(third.z.add(0.5)).toVar('strokeSegmentWord');
  const flags = word.bitAnd(TSL.uint(STROKE_FLAG_RANGE - 1)).toVar('strokeSegmentFlags');
  const startReach = TSL.float(word.div(TSL.uint(STROKE_FLAG_RANGE)))
    .div(0xffff)
    .mul(third.x.add(third.y));
  const style = TSL.uint(line.w.add(0.5)).toVar('strokeStyle');
  const p0 = first.xy;
  const p2 = second.xy;
  const a = first.zw.sub(p0).toVar('strokeA');
  const b = p2.sub(first.zw).sub(a).toVar('strokeB');
  const from = q.sub(p0).toVar('strokeFrom');

  // Newton steps on the squared distance, from the nearest point of the chord. A segment turns at most 36 degrees, and
  // a line converges in one.
  const chord = p2.sub(p0);
  const t = TSL.clamp(TSL.dot(from, chord).div(TSL.dot(chord, chord)), 0, 1).toVar('strokeT');
  for (let step = 0; step < 3; step += 1) {
    const offset = a.mul(2).add(b.mul(t)).mul(t).sub(from).toVar(`strokeOffset${step}`);
    const velocity = a.add(b.mul(t)).mul(2).toVar(`strokeVelocity${step}`);
    const speed = TSL.dot(velocity, velocity).toVar(`strokeSpeed${step}`);
    const curvature = TSL.max(speed.add(TSL.dot(offset, b).mul(2)), TSL.max(speed.mul(0.25), 1e-20));
    t.assign(TSL.clamp(t.sub(TSL.dot(offset, velocity).div(curvature)), 0, 1));
  }
  const atStart = t.lessThanEqual(0).toVar('strokeAtStart');
  const atEnd = t.greaterThanEqual(1).toVar('strokeAtEnd');
  const direction = TSL.select(atStart, own.xy, TSL.select(atEnd, own.zw, TSL.normalize(a.add(b.mul(t))))).toVar(
    'strokeDirection',
  );
  const offset = from.sub(a.mul(2).add(b.mul(t)).mul(t)).toVar('strokeBeside');
  const beyond = TSL.dot(offset, direction).toVar('strokeBeyond');

  // Path units per pixel along and across the line, from the plane's own projection.
  const footprint = (along: Node<'vec2'>) =>
    TSL.max(TSL.length(TSL.vec2(TSL.dot(along, dx), TSL.dot(along, dy))), 1e-12);
  const across = footprint(perpendicular(direction)).toVar('strokeAcross');
  const along = footprint(direction).toVar('strokeAlong');
  const beside = TSL.abs(cross(direction, offset)).div(across).toVar('strokeV');
  const half = TSL.select(has(style, SHAPE_SCREEN_WIDTH), line.x, line.x.div(across)).toVar('strokeHalf');
  // The part of a pixel-wide window at distance `d` that a band of half width `half` covers, however thin it is.
  const band = (d: Node<'float'>) =>
    TSL.saturate(half.sub(d).add(0.5)).sub(TSL.saturate(half.negate().sub(d).add(0.5)));

  // The same for a round end or corner, `forward` pixels along and `sideways` across from its centre. Its radius is a
  // length on the path's plane, which a tilted view foreshortens unequally; a screen-width line's is one of pixels.
  const round = (forward: Node<'float'>, sideways: Node<'float'>) => {
    const pixels = TSL.vec2(forward, sideways);
    const units = pixels.mul(TSL.vec2(along, across)).toVar();
    const length = TSL.max(TSL.length(units), 1e-12).toVar();
    // On the centre itself there is no direction to measure along, so the pixel is at least as wide as at its narrowest.
    const pixel = TSL.max(TSL.length(units.mul(TSL.vec2(along, across))).div(length), TSL.min(along, across)).toVar();
    const radius = TSL.select(has(style, SHAPE_SCREEN_WIDTH), half, line.x.div(pixel)).toVar();
    const d = TSL.select(has(style, SHAPE_SCREEN_WIDTH), TSL.length(pixels), length.div(pixel)).toVar();
    return TSL.saturate(radius.sub(d).add(0.5)).sub(TSL.saturate(radius.negate().sub(d).add(0.5)));
  };

  const s = second.z
    .add(t.mul(third.x.add(t.mul(third.y))))
    .add(beyond)
    .toVar('strokeS');
  const total = second.w;
  const trimmed = line.y.greaterThan(0).or(line.z.lessThan(1)).toVar('strokeTrimmed');

  // How far outside the drawn interval the pixel lies along the contour; negative inside it. A closed contour has no
  // ends until it is trimmed.
  const endless = has(flags, STROKE_CLOSED).and(trimmed.not());
  const begin = TSL.select(endless, -1e20, line.y.mul(total)).toVar('strokeBegin');
  const finish = TSL.select(endless, 1e20, line.z.mul(total)).toVar('strokeFinish');
  const outside = TSL.max(begin.sub(s), s.sub(finish)).toVar('strokeOutside');
  TSL.If(dash.y.greaterThan(0), () => {
    const period = dash.x.add(dash.y);
    const current = s.sub(TSL.fract(s.add(dash.z).div(period)).mul(period)).toVar('strokeDash');
    // Only dashes with a part inside the drawn interval exist, so none beyond it reaches back with its cap.
    const toDash = (start: Node<'float'>) => {
      const low = TSL.max(start, begin);
      const high = TSL.min(start.add(dash.x), finish);
      const exists = low.lessThanEqual(high).and(start.lessThan(total)).and(start.add(dash.x).greaterThan(0));
      return TSL.select(exists, TSL.max(low.sub(s), s.sub(high)), 1e20);
    };
    outside.assign(TSL.min(toDash(current), toDash(current.add(period))));
  });
  // Beside a bend a pixel's step along the line is longer or shorter than along its centre.
  const velocity = a.add(b.mul(t)).mul(2);
  const stretch = TSL.max(TSL.float(1).sub(TSL.dot(offset, b).mul(2).div(TSL.dot(velocity, velocity))), 0);
  outside.mulAssign(TSL.select(atStart.or(atEnd), 1, stretch).div(along));

  const covered = band(beside).toVar('strokeCovered');
  TSL.If(has(style, SHAPE_CAP_ROUND), () => {
    covered.assign(round(TSL.max(outside, 0), beside));
  })
    .ElseIf(has(style, SHAPE_CAP_SQUARE), () => {
      const reach = TSL.select(has(style, SHAPE_SCREEN_WIDTH), half, line.x.div(along));
      covered.mulAssign(TSL.saturate(reach.sub(outside).add(0.5)));
    })
    .Else(() => {
      covered.mulAssign(TSL.saturate(TSL.float(0.5).sub(outside)));
    });

  const joint = (
    entering: Node<'vec2'>,
    leaving: Node<'vec2'>,
    toJoint: Node<'vec2'>,
    isBeyond: Node<'bool'>,
    sign: 1 | -1,
    reach: Node<'float'>,
    smooth: number,
  ) => {
    const turn = entering.add(leaving);
    // A path that doubles straight back has no middle direction: its two segments then share the line lengthwise.
    const doubles = TSL.dot(turn, turn).lessThan(1e-8);
    const sum = TSL.select(doubles, perpendicular(entering), turn).toVar();
    // The two segments interpolate a pixel's place apart, so on the dividing line itself both could disown it. The
    // line is moved off the places symmetric drawings put pixels, and what rounding could still lose, both keep.
    const pixel = footprint(sum);
    const side = TSL.dot(toJoint, sum)
      .mul(sign)
      .sub(pixel.mul(TSL.select(doubles, DIVIDE_OVERLAP, DIVIDE_OFFSET * sign + DIVIDE_OVERLAP)));
    // The inner side of a turn is shared out only as far as both segments run; past that they may cover alone.
    const contested = isBeyond.or(TSL.dot(toJoint, toJoint).lessThan(reach.mul(reach)));
    TSL.If(side.greaterThan(0).and(contested), () => {
      covered.assign(0);
    }).ElseIf(isBeyond, () => {
      const cosine = TSL.length(turn).mul(0.5);
      // A turn this slight has no corner to shape.
      TSL.If(cosine.lessThan(0.9999), () => {
        TSL.If(has(style, SHAPE_JOIN_ROUND).or(has(flags, smooth)), () => {
          covered.assign(round(beyond.div(along), beside));
        }).ElseIf(has(style, SHAPE_JOIN_MITER).not().or(cosine.mul(dash.w).lessThan(1)), () => {
          const outward = TSL.normalize(entering.sub(leaving));
          const width = footprint(outward);
          covered.mulAssign(
            TSL.saturate(half.mul(across).mul(cosine).sub(TSL.dot(toJoint, outward)).div(width).add(0.5)),
          );
        });
      });
    });
  };
  const open = (flag: number, seam: number) => has(flags, flag).and(has(flags, seam).and(trimmed).not());
  TSL.If(open(STROKE_JOINT_START, STROKE_SEAM_START), () => {
    joint(others.xy, own.xy, from, atStart.and(beyond.lessThan(0)), -1, startReach, STROKE_SMOOTH_START);
  });
  TSL.If(open(STROKE_JOINT_END, STROKE_SEAM_END), () => {
    joint(own.zw, others.zw, q.sub(p2), atEnd.and(beyond.greaterThan(0)), 1, third.w, STROKE_SMOOTH_END);
  });
  return { coverage: covered, distance: s };
}
