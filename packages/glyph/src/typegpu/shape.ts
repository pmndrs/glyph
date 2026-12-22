/** Vector shapes in a render pass the caller owns. Text and shapes load without each other. */
import type { d, TgpuBindGroup, TgpuRenderPass } from 'typegpu';

import type { ShapeColorInput } from '../shape/color.js';
import type { ShapePlacement, ShapeStyle } from '../shape/style.js';
import { multiply, parseSvg, IDENTITY, type SvgDocument, type SvgTransform } from '../shape/svg.js';
import { svgStyle } from '../shape/style.js';
import type { TypeGpuConfigOptions } from './config.js';
import { ShapeRenderer, TypeGpuShape } from './internal/shapes.js';

export type { ShapeColorInput } from '../shape/color.js';
export type { TypeGpuShape } from './internal/shapes.js';

/** Top-left, y-down logical pixels to homogeneous clip coordinates, as text's `transformPosition`. */
export type TypeGpuShapePositionTransform = (position: d.v3f, viewport: d.v2f) => d.v4f;
/** Straight linear RGBA after coverage, plus the WebGPU fragment position. Preserve `color.a` to retain edges. */
export type TypeGpuShapeColorTransform = (color: d.v4f, fragmentPosition: d.v4f) => d.v4f;

/** The same root, target and callbacks as a TypeGPU text config, so both draw in one pass. */
export interface TypeGpuShapesOptions extends Pick<
  TypeGpuConfigOptions,
  'root' | 'format' | 'sampleCount' | 'depthStencil'
> {
  /**
   * Optional 'use gpu' function replacing the default 2D pixel projection. The antialiasing fringe is sized from
   * positions one pixel apart: exact for a matrix, a local approximation for a deformation.
   */
  readonly transformPosition?: TypeGpuShapePositionTransform;
  /** Optional 'use gpu' function transforming the final fragment color. */
  readonly transformColor?: TypeGpuShapeColorTransform;
}

/** Its `transform` takes path units to logical pixels. */
export interface TypeGpuShapeOptions extends ShapeStyle<ShapeColorInput>, ShapePlacement {}

export interface TypeGpuSvgOptions {
  /** What `currentColor` stands for. Default black. */
  readonly currentColor?: string;
  /** From the document's units, with its view box's corner at the origin, to logical pixels. Default identity. */
  readonly transform?: SvgTransform;
}

/** The shapes of an SVG document; each is a shape of the root to change or dispose by itself. */
export interface TypeGpuSvg {
  readonly document: SvgDocument;
  /** One for each of `document.shapes`, back to front. */
  readonly shapes: readonly TypeGpuShape[];
  dispose(): void;
}

/** Reusable draw bindings for a root of shapes. */
export interface TypeGpuShapesDraw {
  /** Returns a new draw view; the last group for a layout wins. */
  with(bindGroup: TgpuBindGroup): TypeGpuShapesDraw;
  /**
   * Records every visible shape in one draw. Never submits or ends the caller-owned pass. Viewport and styles are
   * written to the queue, so draws of one submit all show the last of them.
   */
  draw(
    pass: TgpuRenderPass | GPURenderPassEncoder,
    viewport: { readonly width: number; readonly height: number },
  ): void;
}

export interface TypeGpuShapes extends TypeGpuShapesDraw {
  /** Shapes are drawn in the order they were created, a later one over an earlier. */
  createShape(options: TypeGpuShapeOptions): TypeGpuShape;
  createSvg(source: string | SvgDocument, options?: TypeGpuSvgOptions): TypeGpuSvg;
  /** Releases the shapes and their GPU resources; the caller's root and device stay alive. */
  dispose(): void;
}

/** Creates a root of vector shapes that draws them all in one call. */
export function createTypeGpuShapes(options: TypeGpuShapesOptions): TypeGpuShapes {
  const renderer = new ShapeRenderer(options);
  const createShape = (shape: TypeGpuShapeOptions): TypeGpuShape => new TypeGpuShape(renderer, shape);
  return {
    createShape,
    createSvg(source, { currentColor, transform = IDENTITY } = {}) {
      const document =
        typeof source === 'string' ? parseSvg(source, currentColor === undefined ? {} : { currentColor }) : source;
      const placement = multiply(transform, [1, 0, 0, 1, -document.viewBox.x, -document.viewBox.y]);
      const shapes: TypeGpuShape[] = [];
      const dispose = () => {
        for (const shape of shapes) shape.dispose();
      };
      try {
        for (const shape of document.shapes) {
          shapes.push(createShape({ ...svgStyle(shape), transform: multiply(placement, shape.transform) }));
        }
      } catch (error) {
        dispose();
        throw error;
      }
      return { document, shapes, dispose };
    },
    ...createDraw(renderer, []),
    dispose: () => renderer.dispose(),
  };
}

function createDraw(renderer: ShapeRenderer, bindGroups: readonly TgpuBindGroup[]): TypeGpuShapesDraw {
  return {
    with: (bindGroup) =>
      createDraw(renderer, [...bindGroups.filter((group) => group.layout !== bindGroup.layout), bindGroup]),
    draw: (pass, { width, height }) => renderer.draw(pass, width, height, bindGroups),
  };
}
