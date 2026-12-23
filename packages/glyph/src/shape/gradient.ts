/** Gradients that fill or stroke a shape, and the table of them that a renderer uploads. */
import { GlyphError, GlyphInputError } from '../glyph-error.js';
import { AtlasGrid, MAX_LINES, SHAPE_ATLAS_WIDTH } from './atlas.js';
import { TEXEL } from './encode.js';
import {
  encodePaint,
  EXTEND_PAD,
  EXTEND_REFLECT,
  EXTEND_REPEAT,
  PAINT_LINEAR,
  PAINT_RADIAL,
  PAINT_SWEEP,
} from './paint.js';
import type { ShapeColor } from './style.js';

export interface ShapeGradientStop<Color> {
  /** Along the gradient, from 0 to 1. Offsets may not fall. */
  readonly offset: number;
  readonly color: Color;
  /** Multiplies the color's own alpha. Default 1. */
  readonly opacity?: number;
}

interface GradientBase<Color> {
  /** At least one. Colors between two are interpolated as they are sRGB-encoded, before their opacity applies. */
  readonly stops: readonly ShapeGradientStop<Color>[];
  /** What lies beyond the first and last stop: their colors, or the gradient again, or it there and back. Default `'pad'`. */
  readonly extend?: 'pad' | 'repeat' | 'reflect';
  /** `[a, b, c, d, e, f]` as SVG's `matrix()` takes it, from the gradient's points to path units. Default identity. */
  readonly transform?: readonly [number, number, number, number, number, number];
}

type Point = readonly [x: number, y: number];

export interface ShapeLinearGradient<Color> extends GradientBase<Color> {
  readonly type: 'linear';
  readonly from: Point;
  readonly to: Point;
}

/** From the circle around `focus` to the one around `center`. */
export interface ShapeRadialGradient<Color> extends GradientBase<Color> {
  readonly type: 'radial';
  readonly center: Point;
  readonly radius: number;
  /** Default `center`. */
  readonly focus?: Point;
  /** Default 0. */
  readonly focusRadius?: number;
}

/** Around a point, clockwise from +x as the path's y points down. */
export interface ShapeSweepGradient<Color> extends GradientBase<Color> {
  readonly type: 'sweep';
  readonly center: Point;
  /** In turns. Default 0. */
  readonly start?: number;
  /** In turns. Default 1. */
  readonly end?: number;
}

/** A gradient in path units, y down. One whose points give it no extent paints nothing. */
export type ShapeGradient<Color> = ShapeLinearGradient<Color> | ShapeRadialGradient<Color> | ShapeSweepGradient<Color>;

export function isGradient<Color>(paint: Color | ShapeGradient<Color> | null): paint is ShapeGradient<Color> {
  return typeof paint === 'object' && paint !== null && 'stops' in paint;
}

const EXTENDS = { pad: EXTEND_PAD, repeat: EXTEND_REPEAT, reflect: EXTEND_REFLECT } as const;
const KINDS = { linear: PAINT_LINEAR, radial: PAINT_RADIAL, sweep: PAINT_SWEEP } as const;

/** The texels of a gradient, or undefined when it paints nothing. `encoded` reads a color as sRGB-encoded channels. */
export function encodeGradient<Color>(
  gradient: ShapeGradient<Color>,
  encoded: (color: Color) => ShapeColor,
): number[] | undefined {
  const { type, stops, extend = 'pad', transform = [1, 0, 0, 1, 0, 0] } = gradient;
  if (KINDS[type] === undefined || EXTENDS[extend] === undefined) {
    throw new GlyphInputError(['type'], `a gradient cannot be "${type}" and extend as "${extend}"`);
  }
  const geometry = geometryOf(gradient);
  let before = 0;
  const rising = stops.every(({ offset }) => offset >= before && (before = offset) <= 1);
  if (stops.length === 0 || !rising) {
    throw new GlyphInputError(['stops'], 'a gradient takes stops whose offsets rise from 0 to 1');
  }
  if (transform.length !== 6 || ![...geometry, ...transform].every(Number.isFinite)) {
    throw new GlyphInputError(['transform'], 'the points and the transform of a gradient take finite numbers');
  }
  return encodePaint({
    kind: KINDS[type],
    extend: EXTENDS[extend],
    premultiplied: false,
    geometry,
    transform,
    stops: wholeSpan(stops).flatMap(({ offset, color, opacity = 1 }) => {
      const { r, g, b, a = 1 } = encoded(color);
      return [offset, 0, r, g, b, a * opacity];
    }),
  });
}

/** With a stop at 0 and at 1: a repeated gradient repeats from one to the other, wherever its own stops lie. */
function wholeSpan<Color>(stops: readonly ShapeGradientStop<Color>[]): readonly ShapeGradientStop<Color>[] {
  const [first, last] = [stops[0]!, stops.at(-1)!];
  return [
    ...(first.offset > 0 ? [{ ...first, offset: 0 }] : []),
    ...stops,
    ...(last.offset < 1 ? [{ ...last, offset: 1 }] : []),
  ];
}

function geometryOf(gradient: ShapeGradient<unknown>): number[] {
  if (gradient.type === 'linear') {
    const [[x0, y0], [x1, y1]] = [gradient.from, gradient.to];
    return [x0, y0, x1, y1, x0 - (y1 - y0), y0 + (x1 - x0)];
  }
  const [x, y] = gradient.center;
  if (gradient.type === 'sweep') return [x, y, gradient.start ?? 0, gradient.end ?? 1, 0, 0];
  const { radius, focus = gradient.center, focusRadius = 0 } = gradient;
  if (radius < 0 || focusRadius < 0) throw new GlyphInputError(['radius'], 'the radius of a gradient is not negative');
  return [focus[0], focus[1], focusRadius, x, y, radius];
}

/** Where a gradient lies in the table. */
interface PaintSlot {
  readonly address: number;
  readonly texels: number;
}

/** What a shape's state holds of a paint: a color, or a gradient's address in place of red. */
export type ShapeInk = ShapeColor & { readonly gradient?: boolean };

const NOTHING: ShapeInk = { r: 0, g: 0, b: 0, a: 0 };

/**
 * The gradients of every shape of one renderer integration. Each keeps its place while it has as many stops, so an
 * animated one is written over and no shape's state follows it.
 */
export class PaintTable {
  readonly grid: AtlasGrid<Float32Array<ArrayBuffer>> = new AtlasGrid(TEXEL, (length) => new Float32Array(length));
  /** Changes with the grid's contents: a renderer uploads them again. */
  revision = 0;
  /** Places given up, by how many texels they have. */
  readonly #free = new Map<number, number[]>();

  /** Writes a gradient to `slot` if it fits there exactly, or else to another. */
  put(slot: PaintSlot | undefined, words: readonly number[]): PaintSlot {
    const texels = words.length / TEXEL;
    let place = slot;
    if (place?.texels !== texels) {
      const address = this.#free.get(texels)?.pop() ?? this.#reserve(texels);
      if (slot !== undefined) this.release(slot);
      place = { address, texels };
    }
    const first = place.address * TEXEL;
    // A style is read whole when any of it changes, mostly with the same gradient.
    if (place === slot && words.every((word, index) => Math.fround(word) === this.grid.data[first + index]))
      return slot;
    this.grid.data.set(words, first);
    this.revision += 1;
    return place;
  }

  release({ address, texels }: PaintSlot): void {
    const free = this.#free.get(texels);
    if (free === undefined) this.#free.set(texels, [address]);
    else free.push(address);
  }

  #reserve(texels: number): number {
    if (this.grid.used + texels > MAX_LINES * SHAPE_ATLAS_WIDTH) {
      throw new GlyphError('resource-limit', 'the shapes alive at once have more gradients than one texture holds');
    }
    this.grid.reserve(texels);
    this.grid.used += texels;
    return this.grid.used - texels;
  }
}

/** The gradients of one shape, at most one for each part. */
export class ShapeGradients {
  readonly #table: PaintTable;
  readonly #slots: { fill?: PaintSlot | undefined; stroke?: PaintSlot | undefined } = {};

  constructor(table: PaintTable) {
    this.#table = table;
  }

  /** Writes a part's gradient, encoded before anything changes; undefined says that it paints nothing. */
  set(part: 'fill' | 'stroke', words: readonly number[] | undefined): ShapeInk {
    if (words === undefined) {
      this.clear(part);
      return NOTHING;
    }
    const slot = this.#table.put(this.#slots[part], words);
    this.#slots[part] = slot;
    return { r: slot.address, g: 0, b: 0, a: 1, gradient: true };
  }

  clear(part: 'fill' | 'stroke'): void {
    const slot = this.#slots[part];
    if (slot !== undefined) this.#table.release(slot);
    this.#slots[part] = undefined;
  }

  dispose(): void {
    this.clear('fill');
    this.clear('stroke');
  }
}
