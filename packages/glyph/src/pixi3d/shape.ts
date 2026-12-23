/** Vector shapes as PixiJS 3D nodes. Text and shapes load without each other. */
import type { Destroy3DOptions } from '@pixi/3d';
import type { ColorSource } from 'pixi.js';

import {
  changeStyle,
  createStyle,
  drawnParts,
  hasGradient,
  PLACED_SHAPE_DEFAULTS,
  sameOutlines,
  SHAPE_DEFAULTS,
  svgStyle,
  validatedPlacement,
  type ResolvedShapeStyle,
  type ShapePlacement,
  type ShapeStyle,
} from '../shape/style.js';
import { IDENTITY, multiply, parseSvg, type SvgDocument } from '../shape/svg.js';
import { ShapeInks, ShapeMesh, type Pixi3DShapeMaterial, type Pixi3DShapeStyle } from './internal/shape-mesh.js';
import { acquireOutlines, releaseOutlines, ShapeOutlines, STYLE_VERTEX_WORDS } from './internal/shape-outlines.js';

export type { Pixi3DShapeMaterial, Pixi3DShapeMaterialOptions } from './internal/shape-mesh.js';

export interface Pixi3DShapeOptions extends ShapeStyle<ColorSource> {
  /** Default an unlit `FlatMaterial`. */
  readonly material?: Pixi3DShapeMaterial;
}

/**
 * A filled and stroked vector path as one mesh. Path units are the node's units, with the path's y pointing down as an
 * SVG's does, so a drawing stands upright.
 *
 * PixiJS 3D draws shapes of one path as instances. Like its other blended meshes it sorts them by `renderOrder`, then
 * by the distance of their origins.
 */
export class Pixi3DShape extends ShapeMesh {
  #style: ResolvedShapeStyle<ColorSource>;
  readonly #inks: ShapeInks;

  constructor({ material, ...options }: Pixi3DShapeOptions) {
    const style = createStyle<ResolvedShapeStyle<ColorSource>>(SHAPE_DEFAULTS, options);
    const inks = new ShapeInks();
    const paint = inks.read(placed(style));
    super(
      'Glyph Pixi3D Shape',
      'material',
      () => acquireOutlines(style.path, drawnParts(style)),
      material,
      hasGradient(style),
      () => [placed(this.#style)],
    );
    this.#style = style;
    this.#inks = inks;
    this.#show(paint());
  }

  /** Changes the named properties; undefined restores a default. The next render shows them. */
  update(options: Partial<ShapeStyle<ColorSource>>): void {
    if (this.destroyed) throw new Error('Pixi3D shape is destroyed');
    const previous = this.#style;
    const next = changeStyle(previous, SHAPE_DEFAULTS, options);
    if (next === previous) return;
    // Reading the paints can refuse them, so nothing has changed yet.
    const paint = this.#inks.read(placed(next));
    this.expect(placed(next));
    if (!sameOutlines(next, previous)) {
      this.geometry = acquireOutlines(next.path, drawnParts(next));
      releaseOutlines(previous.path, drawnParts(previous));
    }
    this.#style = next;
    this.#show(paint());
  }

  override destroy(options?: Destroy3DOptions): void {
    if (this.destroyed) return;
    super.destroy(options);
    this.#inks.dispose();
    releaseOutlines(this.#style.path, drawnParts(this.#style));
  }

  #show(state: Float32Array): void {
    for (const [index, name] of ['shapeFill', 'shapeStroke', 'shapeLine', 'shapeDash'].entries()) {
      this.material.data[name] = state.slice(index * 4, index * 4 + 4);
    }
    this.measure([placed(this.#style)]);
  }
}

/** A lone shape's style in its mesh, where the node itself holds its place and visibility. */
function placed(style: ResolvedShapeStyle<ColorSource>): Pixi3DShapeStyle {
  return { ...style, transform: IDENTITY, visible: true };
}

export interface Pixi3DSvgOptions {
  /** What `currentColor` stands for. Default black. */
  readonly currentColor?: string;
  /** The material of the whole drawing. Default an unlit `FlatMaterial`. */
  readonly material?: Pixi3DShapeMaterial;
}

/** Its `transform` takes path units to those of the drawing. */
export interface Pixi3DSvgShapeOptions extends ShapeStyle<ColorSource>, ShapePlacement {}

/** One painted element of a drawing. */
export interface Pixi3DSvgShape {
  /** Changes the named properties; undefined restores a default. The next render shows them. */
  update(options: Partial<Pixi3DSvgShapeOptions>): void;
}

/**
 * An SVG document as one mesh, in the document's units with its view box's top-left corner at the origin. Its shapes
 * paint in the document's order at any distance and from either side.
 */
export class Pixi3DSvg extends ShapeMesh {
  readonly document: SvgDocument;
  /** One for each of `document.shapes`, back to front. */
  readonly shapes: readonly Pixi3DSvgShape[];
  readonly #styles: Pixi3DShapeStyle[];
  readonly #inks: readonly ShapeInks[];
  /** Each style as its vertices hold it. */
  readonly #words: Float32Array[];
  #outlines: ShapeOutlines;

  constructor(source: string | SvgDocument, { currentColor, material }: Pixi3DSvgOptions = {}) {
    const document =
      typeof source === 'string' ? parseSvg(source, currentColor === undefined ? {} : { currentColor }) : source;
    const { x, y } = document.viewBox;
    const styles = document.shapes.map((shape) =>
      createStyle<Pixi3DShapeStyle>(PLACED_SHAPE_DEFAULTS, {
        ...svgStyle(shape),
        transform: multiply([1, 0, 0, 1, -x, -y], shape.transform),
      }),
    );
    // Reading the paints can refuse them, so nothing is made yet.
    const inks = styles.map(() => new ShapeInks());
    const read = styles.map((style, index) => inks[index]!.read(style));
    let outlines: ShapeOutlines;
    super(
      'Glyph Pixi3D Svg',
      'vertex',
      () => (outlines = drawingOutlines(styles)).geometry,
      material,
      styles.some(hasGradient),
      () => this.#styles,
    );
    this.document = document;
    this.#styles = styles;
    this.#inks = inks;
    this.#words = read.map((paint) => paint());
    this.#outlines = outlines!;
    this.shapes = styles.map((_, index) => ({ update: (options) => this.#update(index, options) }));
    this.#show(0, styles.length);
  }

  override destroy(options?: Destroy3DOptions): void {
    if (this.destroyed) return;
    super.destroy(options);
    for (const inks of this.#inks) inks.dispose();
    this.#outlines.destroy();
  }

  #update(index: number, options: Partial<Pixi3DSvgShapeOptions>): void {
    if (this.destroyed) throw new Error('Pixi3D SVG is destroyed');
    const previous = this.#styles[index]!;
    const next = validatedPlacement(changeStyle(previous, PLACED_SHAPE_DEFAULTS, options));
    if (next === previous) return;
    const paint = this.#inks[index]!.read(next);
    if (sameOutlines(next, previous)) {
      this.expect(next);
      this.#words[index] = paint();
      this.#styles[index] = next;
      this.#show(index, index + 1);
      return;
    }
    const retired = this.#outlines;
    const outlines = drawingOutlines(this.#styles.with(index, next));
    this.expect(next);
    this.#words[index] = paint();
    this.#styles[index] = next;
    this.#outlines = outlines;
    this.geometry = outlines.geometry;
    retired.destroy();
    this.#show(0, this.#styles.length);
  }

  /** Writes the style of the shapes from `first` up to `end` to each of their vertices. */
  #show(first: number, end: number): void {
    const { counts, style: buffer } = this.#outlines;
    const vertices = buffer!.data as Float32Array;
    const quadWords = 4 * STYLE_VERTEX_WORDS;
    const state = new Float32Array(STYLE_VERTEX_WORDS);
    let outline = 0;
    let word = 0;
    let written = 0;
    for (const [index, style] of this.#styles.entries()) {
      if (index === first) written = word;
      let quads = 0;
      for (const _ of drawnParts(style)) quads += counts[outline++]!;
      if (index >= first && index < end) {
        state.set(style.transform);
        state.set(this.#words[index]!, 8);
        for (let at = word; at < word + quads * quadWords; at += STYLE_VERTEX_WORDS) vertices.set(state, at);
      }
      word += quads * quadWords;
      if (index === end - 1) break;
    }
    if (word > written) buffer!.update((word - written) * 4, written * 4);
    this.measure(this.#styles);
  }
}

function drawingOutlines(styles: readonly Pixi3DShapeStyle[]): ShapeOutlines {
  return new ShapeOutlines(
    styles.flatMap((style) => drawnParts(style).map((part) => ({ path: style.path, part }))),
    true,
  );
}
