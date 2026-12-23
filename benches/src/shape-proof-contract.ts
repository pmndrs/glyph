import type { ShapeCap, ShapeGradient, ShapeJoin, ShapePath } from '@pmndrs/glyph/shape';

export type ShapeProofPaint = '#ffffff' | ShapeGradient<string>;

/** The properties every integration's shapes take alike. */
export interface ShapeProofProperties {
  readonly path: ShapePath;
  readonly fill?: ShapeProofPaint | null;
  readonly fillRule?: 'nonzero' | 'evenodd';
  readonly stroke?: ShapeProofPaint | null;
  readonly strokeWidth?: number;
  readonly strokeUnits?: 'path' | 'pixel';
  readonly strokeJoin?: ShapeJoin;
  readonly strokeCap?: ShapeCap;
  readonly strokeDash?: readonly [number, number] | null;
  readonly strokeDashOffset?: number;
  readonly strokeEnd?: number;
  readonly opacity?: number;
}

/**
 * A shape stretched along y, turned about x then y then z as Three's Euler angles are, and centred before a camera 200
 * units away that sees 50 degrees.
 */
export interface ShapeProofTilt {
  readonly rotation: readonly [number, number, number];
  readonly stretch: number;
}

/** A square picture: its pixels a side, the pixels of a path unit, and the path's origin in units from the top left. */
export interface ShapeProofView {
  readonly size: number;
  readonly scale: number;
  readonly origin: number;
  /** Shows the shape in perspective instead. */
  readonly tilt?: ShapeProofTilt;
}

/** One integration of shapes, drawing on black. */
export interface ShapeProofRenderer {
  /** The RGBA bytes of one shape alone. */
  draw(properties: ShapeProofProperties, view: ShapeProofView): Promise<Uint8ClampedArray>;
  /** An SVG document at one pixel per unit, in a picture as large as the cases'. */
  drawSvg(source: string): Promise<Uint8ClampedArray>;
  /**
   * The colors of a shape or an SVG document on black, sRGB-encoded. Given two shapes, one is made, drawn, and changed
   * into the other before the picture.
   */
  paint(source: string | ShapeProofProperties, next?: ShapeProofProperties): Promise<Uint8ClampedArray>;
  /** Whether translucent colors are blended as linear light. */
  readonly blendsLinearly: boolean;
  /** What a picture of one shape cannot show: batching, changes, reuse of the atlas. */
  behaviours(): Promise<Record<string, boolean>>;
  /** Errors the GPU reported, filled in as they come. */
  readonly errors: readonly string[];
}

export interface ShapeCaseResult {
  readonly name: string;
  /** The largest difference of any pixel, of 255. */
  readonly worst: number;
  /** Pixels that differ by more than a quarter. */
  readonly wrong: number;
  /** How many such pixels the case may have. */
  readonly allowed: number;
  /** The signed difference in total ink, relative to the reference's or to 1000 pixels if that is more. */
  readonly inkError: number;
}

export interface ShapeProofReport {
  readonly backend: 'webgpu' | 'webgl';
  readonly cases: readonly ShapeCaseResult[];
  readonly svg: ShapeCaseResult;
  readonly gradients: readonly ShapeCaseResult[];
  readonly behaviour: Readonly<Record<string, boolean>>;
  readonly errors: readonly string[];
}
