import { GlyphInputError } from '../glyph-error.js';
import { isGradient, type ShapeGradient, type ShapeInk } from './gradient.js';
import type { ShapeFillRule, ShapePath } from './path.js';
import {
  SHAPE_CAP_ROUND,
  SHAPE_CAP_SQUARE,
  SHAPE_CASTS_SHADOW,
  SHAPE_EVEN_ODD,
  SHAPE_FILL_GRADIENT,
  SHAPE_HIDDEN,
  SHAPE_JOIN_MITER,
  SHAPE_JOIN_ROUND,
  SHAPE_SCREEN_WIDTH,
  SHAPE_STROKE_GRADIENT,
} from './state.js';
import { IDENTITY, type ShapeCap, type ShapeJoin, type SvgShape, type SvgTransform } from './svg.js';

export type ShapePart = 'fill' | 'stroke';

/** What a shape draws. `Color` is what the renderer integration takes for a color. */
export interface ShapeStyle<Color> {
  readonly path: ShapePath;
  /** Default white; null draws no fill. */
  readonly fill?: Color | ShapeGradient<Color> | null;
  readonly fillOpacity?: number;
  /** Default `'nonzero'`. */
  readonly fillRule?: ShapeFillRule;
  /** Default null: no stroke. */
  readonly stroke?: Color | ShapeGradient<Color> | null;
  readonly strokeOpacity?: number;
  /** In path units, or in device pixels when {@link strokeUnits} is `'pixel'`. Default 1. */
  readonly strokeWidth?: number;
  /** `'pixel'` keeps the line equally wide at every distance and scale. Default `'path'`. */
  readonly strokeUnits?: 'path' | 'pixel';
  /** Default `'butt'`. */
  readonly strokeCap?: ShapeCap;
  /** Default `'miter'`. */
  readonly strokeJoin?: ShapeJoin;
  /** A miter longer than this many stroke widths becomes a bevel. Default 4. */
  readonly strokeMiterLimit?: number;
  /** Dash and gap lengths in path units; null for a solid line. */
  readonly strokeDash?: readonly [dash: number, gap: number] | null;
  readonly strokeDashOffset?: number;
  /** Where the drawn part of each contour starts and ends, as fractions of its length. Animate the end to draw it on. */
  readonly strokeStart?: number;
  readonly strokeEnd?: number;
  /** Multiplies both opacities. Default 1. */
  readonly opacity?: number;
}

/** Every property with its default filled in; the three that may be empty stay so. */
export type ResolvedShapeStyle<Color> = Readonly<
  Required<Omit<ShapeStyle<Color>, 'fill' | 'stroke' | 'strokeDash'>> & {
    fill: Color | ShapeGradient<Color> | null;
    stroke: Color | ShapeGradient<Color> | null;
    strokeDash: readonly [number, number] | null;
  }
>;

export const SHAPE_DEFAULTS: Omit<ResolvedShapeStyle<string>, 'path'> = {
  fill: '#ffffff',
  fillOpacity: 1,
  fillRule: 'nonzero',
  stroke: null,
  strokeOpacity: 1,
  strokeWidth: 1,
  strokeUnits: 'path',
  strokeCap: 'butt',
  strokeJoin: 'miter',
  strokeMiterLimit: 4,
  strokeDash: null,
  strokeDashOffset: 0,
  strokeStart: 0,
  strokeEnd: 1,
  opacity: 1,
};

/** Where a shape lies when no scene object of its own says so. */
export interface ShapePlacement {
  /** `[a, b, c, d, e, f]` as SVG's `matrix()` takes it, from path units to those around it, both y down. Default identity. */
  readonly transform?: SvgTransform;
  /** Default true. */
  readonly visible?: boolean;
}

export type PlacedShapeStyle<Color> = ResolvedShapeStyle<Color> & Readonly<Required<ShapePlacement>>;

export const PLACED_SHAPE_DEFAULTS: Omit<PlacedShapeStyle<string>, 'path'> = {
  ...SHAPE_DEFAULTS,
  transform: IDENTITY,
  visible: true,
};

const NUMBERS = [
  'fillOpacity',
  'strokeOpacity',
  'strokeWidth',
  'strokeMiterLimit',
  'strokeDashOffset',
  'strokeStart',
  'strokeEnd',
  'opacity',
] as const;

/** A new shape's style: `defaults` with every property that is not undefined written over them. */
export function createStyle<Resolved extends ResolvedShapeStyle<unknown>>(
  defaults: Omit<Resolved, 'path'>,
  properties: object,
): Resolved {
  const given = Object.entries(properties).filter(([, value]) => value !== undefined);
  for (const [name] of given) known(name, name === 'path' || name in defaults);
  return validated({ ...defaults, ...Object.fromEntries(given) } as Resolved);
}

/**
 * `style` with the named properties changed; undefined restores a property's default, and a shape keeps its path.
 *
 * It is `style` itself when nothing changed: an animation at rest sets what is already there, which must not upload
 * anything. A color or an array may have been changed in place, so one that is named always counts.
 */
export function changeStyle<Resolved extends ResolvedShapeStyle<unknown>>(
  style: Resolved,
  defaults: Omit<Resolved, 'path'>,
  properties: object,
): Resolved {
  const next = { ...style } as Record<string, unknown>;
  let same = true;
  for (const [name, value] of Object.entries(properties)) {
    known(name, name in style);
    if (value === undefined && name === 'path') continue;
    const given = value === undefined ? defaults[name as keyof typeof defaults] : value;
    const immutable = typeof given !== 'object' || given === null || name === 'path' || name === 'material';
    same &&= immutable && given === next[name];
    next[name] = given;
  }
  return same ? style : validated(next as Resolved);
}

function known(name: string, has: boolean): void {
  if (!has) throw new GlyphInputError([name], `a Shape has no property "${name}"`);
}

const CHOICES = {
  fillRule: ['nonzero', 'evenodd'],
  strokeUnits: ['path', 'pixel'],
  strokeCap: ['butt', 'round', 'square'],
  strokeJoin: ['miter', 'bevel', 'round'],
} as const;

function validated<Resolved extends ResolvedShapeStyle<unknown>>(style: Resolved): Resolved {
  if (typeof style.path?.pointAt !== 'function') {
    throw new GlyphInputError(['path'], 'a Shape needs a path made by path()');
  }
  for (const name of NUMBERS) {
    if (!Number.isFinite(style[name])) throw new GlyphInputError([name], `${name} must be a finite number`);
  }
  for (const [name, choices] of Object.entries(CHOICES)) {
    const value = style[name as keyof typeof CHOICES];
    if (!(choices as readonly string[]).includes(value)) {
      throw new GlyphInputError([name], `${name} must be one of ${choices.join(', ')}, not ${String(value)}`);
    }
  }
  if (style.strokeWidth < 0) throw new GlyphInputError(['strokeWidth'], 'strokeWidth must not be negative');
  const dash = style.strokeDash;
  if (dash !== null && !(dash.length === 2 && dash.every((value) => value >= 0 && Number.isFinite(value)))) {
    throw new GlyphInputError(['strokeDash'], 'strokeDash takes a dash and a gap length, neither negative');
  }
  return style;
}

/** Refuses a transform that is no matrix, in a style {@link createStyle} or {@link changeStyle} made. */
export function validatedPlacement<Placed extends Required<ShapePlacement>>(style: Placed): Placed {
  const { transform } = style;
  if (transform.length !== 6 || !transform.every(Number.isFinite)) {
    throw new GlyphInputError(['transform'], 'transform takes the six numbers of an SVG matrix()');
  }
  return style;
}

/** The outlines a style draws, back to front. */
export function drawnParts(style: ResolvedShapeStyle<unknown>): ShapePart[] {
  return (['fill', 'stroke'] as const).filter((part) => style[part] !== null);
}

/** Whether a style paints anything with a gradient. */
export function hasGradient(style: ResolvedShapeStyle<unknown>): boolean {
  return isGradient(style.fill) || isGradient(style.stroke);
}

/** Whether two styles draw the same outlines, however they paint them. */
export function sameOutlines(left: ResolvedShapeStyle<unknown>, right: ResolvedShapeStyle<unknown>): boolean {
  return (
    left.path === right.path &&
    (left.fill === null) === (right.fill === null) &&
    (left.stroke === null) === (right.stroke === null)
  );
}

/** A color as an integration's shader reads it; `a`, where a color has one, multiplies the style's opacity. */
export interface ShapeColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a?: number;
}

/** Floats {@link writeStyle} writes: a shape's fill, stroke, line and dash texels. */
export const STYLE_WORDS = 16;

/** Writes the four texels of a shape's state that hold its style, which every integration's shader reads alike. */
export function writeStyle(
  target: Float32Array,
  offset: number,
  style: ResolvedShapeStyle<unknown>,
  fill: ShapeInk,
  stroke: ShapeInk,
  visible: boolean,
  castShadow: boolean,
): void {
  const flags =
    (style.strokeCap === 'round' ? SHAPE_CAP_ROUND : style.strokeCap === 'square' ? SHAPE_CAP_SQUARE : 0) |
    (style.strokeJoin === 'miter' ? SHAPE_JOIN_MITER : style.strokeJoin === 'round' ? SHAPE_JOIN_ROUND : 0) |
    (style.strokeUnits === 'pixel' ? SHAPE_SCREEN_WIDTH : 0) |
    (style.fillRule === 'evenodd' ? SHAPE_EVEN_ODD : 0) |
    (visible ? 0 : SHAPE_HIDDEN) |
    (castShadow ? SHAPE_CASTS_SHADOW : 0) |
    (fill.gradient === true ? SHAPE_FILL_GRADIENT : 0) |
    (stroke.gradient === true ? SHAPE_STROKE_GRADIENT : 0);
  // oxfmt-ignore
  target.set([
    fill.r, fill.g, fill.b, (fill.a ?? 1) * style.fillOpacity * style.opacity,
    stroke.r, stroke.g, stroke.b, (stroke.a ?? 1) * style.strokeOpacity * style.opacity,
    style.strokeWidth / 2, unit(style.strokeStart), unit(style.strokeEnd), flags,
    style.strokeDash?.[0] ?? 0, style.strokeDash?.[1] ?? 0, style.strokeDashOffset, style.strokeMiterLimit,
  ], offset);
}

/** An animation may overshoot the ends of the path, where there is nothing to draw. */
const unit = (value: number): number => Math.min(Math.max(value, 0), 1);

/** How far a stroke in path units may reach past the box of its path; 0 without one. */
export function strokeReach(style: ResolvedShapeStyle<unknown>): number {
  if (style.stroke === null || style.strokeUnits === 'pixel') return 0;
  const corner = style.strokeJoin === 'miter' ? Math.max(style.strokeMiterLimit, Math.SQRT2) : Math.SQRT2;
  return (style.strokeWidth / 2) * corner;
}

/**
 * Whether the fill or the stroke covers a point in path units. A stroke counts as solid from end to end with round caps
 * and joins, and a pixel-wide one as a line without width.
 */
export function inkContains(style: ResolvedShapeStyle<unknown>, x: number, y: number): boolean {
  if (style.fill !== null && style.path.contains(x, y, style.fillRule)) return true;
  if (style.stroke === null || style.strokeUnits === 'pixel') return false;
  return style.path.distanceTo(x, y) <= style.strokeWidth / 2;
}

/** The properties of one element of an SVG document. */
export function svgStyle(shape: SvgShape): ShapeStyle<string> {
  return {
    path: shape.path,
    fill: shape.fill ?? null,
    fillOpacity: shape.fillOpacity,
    fillRule: shape.fillRule,
    stroke: shape.stroke ?? null,
    strokeOpacity: shape.strokeOpacity,
    strokeWidth: shape.strokeWidth,
    strokeUnits: shape.nonScalingStroke ? 'pixel' : 'path',
    strokeCap: shape.strokeCap,
    strokeJoin: shape.strokeJoin,
    strokeMiterLimit: shape.strokeMiterLimit,
    strokeDash: shape.strokeDash ?? null,
    strokeDashOffset: shape.strokeDashOffset,
  };
}
