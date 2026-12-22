/** Experimental: the shapes of `@pmndrs/glyph/three/shape`, drawn with the shared TypeGPU shader. */
import { shapeShader } from './internal/shape-shader.js';
import { path } from '../../shape/path.js';
import type { SvgDocument } from '../../shape/svg.js';
import {
  SceneShape,
  SceneShapeGroup,
  SceneSvg,
  type ShapeKit,
  type ShapeProperties,
  type SvgOptions,
} from '../shape-scene.js';

export { defineShapeMaterial } from '../shape-material.js';
export type { ShapeMaterial, ShapeMaterialContext } from '../shape-material.js';
export type { TslShapeShaderOutput } from '../../shaders/shared/shape-tsl.js';
export type { ShapePaint, ShapeProperties, SvgOptions } from '../shape-scene.js';

const kit: ShapeKit<Shape> = { shader: shapeShader, create: (properties) => new Shape(properties) };

/**
 * A filled and stroked vector path in a Three scene. Path units are the object's units, with the path's y pointing down
 * as an SVG's does, so a drawing stands upright.
 *
 * A Shape draws on its own; inside a {@link ShapeGroup}, any number of shapes share a draw. Changing anything but its
 * `path`, `material`, or whether it has a fill or stroke at all rewrites 128 bytes for each shape of its draw.
 */
export class Shape extends SceneShape {
  /** Without properties, a shape of an empty path, as the defaults of a framework are read from. */
  constructor(properties: ShapeProperties = { path: path('') }) {
    super(properties, kit);
  }
}

/**
 * Draws every Shape below it together, in scene order, whatever other objects lie between. A shape of a higher
 * `renderOrder` comes later among them, and the group's own places all of them among the scene's other objects. A
 * change of material or layers starts another draw. Groups inside a group add nothing.
 */
export class ShapeGroup extends SceneShapeGroup {
  constructor() {
    super(kit);
  }
}

/**
 * An SVG document as shapes in one batch, in the document's units with its view box's top-left corner at the origin.
 * Each painted element is a {@link Shape} to move, restyle or draw on by itself.
 */
export class Svg extends SceneSvg<Shape> {
  constructor(source: string | SvgDocument = '<svg/>', options: SvgOptions = {}) {
    super(source, options, kit);
  }
}
