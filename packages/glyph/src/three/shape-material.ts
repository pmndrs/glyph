import type { NodeMaterial } from 'three/webgpu';

import type { TslShapeShaderOutput } from '../shaders/shared/shape-tsl.js';

/** What a shape material is built from. */
export interface ShapeMaterialContext {
  /** Nodes of the shape under the vertex or fragment. Assign `shader.position` to `positionNode`. */
  readonly shader: TslShapeShaderOutput;
  /** The unlit material shapes have by default, to change and return. */
  createDefaultMaterial(): NodeMaterial;
}

/** A material factory shared by every shape that names it; created by {@link defineShapeMaterial}. */
export interface ShapeMaterial {
  create(context: ShapeMaterialContext): NodeMaterial;
  /** `false` draws the shapes whatever the camera sees, for a vertex stage whose reach no padding states. */
  readonly frustumCulled: boolean;
  /** The furthest the vertex stage moves a vertex from `shader.position`, in the space of the shape's batch. */
  readonly boundsPadding: number;
}

/**
 * Defines a material for shapes. Shapes of one definition that follow each other are drawn together, so define it once
 * outside any render function.
 *
 * `create` runs when the first shape of the definition is drawn, and once more for the first that has a gradient. If it
 * throws, the error is reported to the window's `error` event and those shapes draw nothing; define the material again
 * once whatever it needs is ready.
 */
export function defineShapeMaterial(
  create: ShapeMaterial['create'],
  options: Readonly<Partial<Pick<ShapeMaterial, 'frustumCulled' | 'boundsPadding'>>> = {},
): ShapeMaterial {
  if (typeof create !== 'function') throw new TypeError('shape material create must be a function');
  const { frustumCulled = true, boundsPadding = 0 } = options;
  if (!(boundsPadding >= 0) || !Number.isFinite(boundsPadding)) {
    throw new RangeError('shape material boundsPadding must be a finite number >= 0');
  }
  return Object.freeze({ create, frustumCulled, boundsPadding });
}
