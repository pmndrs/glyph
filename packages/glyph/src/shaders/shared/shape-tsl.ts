/** What the TSL and the TypeGPU shape shaders share on Three: resources, varyings, and what a material is given. */
import * as TSL from 'three/tsl';
import * as THREE from 'three/webgpu';
import type { DataTexture, Node, TextureNode } from 'three/webgpu';

import { STROKE_RECORD_TEXELS } from '../../shape/encode.js';
import {
  SHAPE_CASTS_SHADOW,
  SHAPE_FILL_GRADIENT,
  SHAPE_STATE_TEXELS,
  SHAPE_STROKE_GRADIENT,
} from '../../shape/state.js';

/** What one draw of shapes binds. Every grid is read with `textureLoad`, so both backends take the same path. */
export interface TslShapeResources {
  /** `rgba32float` fill and stroke records. */
  readonly table: DataTexture;
  /** `r32uint` band headers of every fill. */
  readonly headers: DataTexture;
  /** `rgba32uint` band entries of every fill. */
  readonly curves: DataTexture;
  /** Texels per line of those three grids. */
  readonly atlasWidth: number;
  /** `rgba32float` gradients, on lines as long as those grids'; without it every shape must have one color. */
  readonly paints?: DataTexture;
  /** `rgba32float` shape states, `SHAPE_STATE_TEXELS` per shape; a node when each draw has states of its own. */
  readonly states: DataTexture | TextureNode;
  readonly statesWidth: number;
  /** The size in device pixels of the viewport drawn into. */
  readonly viewport: Node<'vec2'>;
}

/** One instance: a fill, or one segment of a stroke. */
export interface TslShapeInstance {
  /** The record's first texel in the table. */
  readonly record: Node<'uint'>;
  /** The shape's index among the draw's states, doubled, plus one for a stroke segment. */
  readonly shape: Node<'uint'>;
}

export interface TslShapeShaderOutput {
  /** The placed, dilated corner in the draw's own space. */
  readonly position: Node<'vec3'>;
  /** The shape's normal in view space, toward the viewer on both sides, for a lit material's `normalNode`. */
  readonly normalView: Node<'vec3'>;
  /** The point in path units, x right and y down. */
  readonly pathCoordinate: Node<'vec2'>;
  /** How much of the pixel the fill or stroke covers, before paint alpha. */
  readonly coverage: Node<'float'>;
  /** Linear paint colour: the fill's on a fill, the stroke's on a stroke. */
  readonly color: Node<'vec3'>;
  /** Paint alpha times coverage. */
  readonly opacity: Node<'float'>;
  /** Paint alpha alone. */
  readonly alpha: Node<'float'>;
  /** Distance along the contour in path units on a stroke; 0 on a fill. */
  readonly strokeDistance: Node<'float'>;
  /** The four numbers the shape carries for its material. */
  readonly data: Node<'vec4'>;
  /** Whether the shape casts a shadow. */
  readonly casts: Node<'bool'>;
}

const load = (texture: DataTexture | TextureNode, width: number, index: Node<'int'>): Node<'vec4'> =>
  TSL.textureLoad(texture as DataTexture, TSL.ivec2(index.mod(width), index.div(width))) as unknown as Node<'vec4'>;

/** A value every corner of one instance shares. */
function flat<Type extends 'vec4' | 'uint'>(node: Node<Type>): Node<Type> {
  const varying = TSL.varying(node) as unknown as { setInterpolation(type: string): unknown };
  varying.setInterpolation(THREE.InterpolationSamplingType.FLAT);
  return varying as unknown as Node<Type>;
}

/** One instance's texels as nodes, in the stage that reads them. */
export interface TslShapeTexels {
  readonly isStroke: Node<'bool'>;
  /** The record's texels, in order; see `src/shape/encode.ts`. */
  readonly record: readonly [Node<'vec4'>, Node<'vec4'>, Node<'vec4'>, Node<'vec4'>, Node<'vec4'>];
  /** The sixth and seventh texel of the shape's state. */
  readonly line: Node<'vec4'>;
  readonly dash: Node<'vec4'>;
}

/** The maths of shapes in one shader language. */
export interface TslShapeProgram {
  /**
   * Where the corner of the `[0, 1]` quad under the vertex lies in path units, its fringe included; one point for
   * every corner of an instance that draws nothing. `projection` takes path units to clip space.
   */
  corner(texels: TslShapeTexels, projection: Node<'mat4'>, viewport: Node<'vec2'>): Node<'vec2'>;
  /** The part of the pixel at a path point the instance covers, and the distance along a stroke. Inside a `TSL.Fn`. */
  coverage(
    texels: TslShapeTexels,
    coordinate: Node<'vec2'>,
    resources: TslShapeResources,
  ): { readonly coverage: Node<'float'>; readonly distance: Node<'float'> };
  /** A gradient at a path point: sRGB-encoded and multiplied by its alpha. Inside a `TSL.Fn`. */
  gradient(address: Node<'int'>, coordinate: Node<'vec2'>, paints: DataTexture, width: number): Node<'vec4'>;
}

/**
 * Fills and strokes in one program, so any mix of them draws in one call and in order.
 *
 * A fill is one quad whose coverage is the Slug integral over the path's banded curves. A stroke is one quad per
 * segment, fitted to it, whose coverage comes from the distance to the segment's centre line: its width, ends, dashes
 * and joins are read from the shape's state, so animating them uploads that state alone.
 *
 * Reads `positionGeometry` from a `[0, 1]` unit quad.
 */
export function shapeNodes(
  instance: TslShapeInstance,
  resources: TslShapeResources,
  program: TslShapeProgram,
): TslShapeShaderOutput {
  const isStroke = instance.shape.bitAnd(TSL.uint(1)).equal(TSL.uint(1));
  const stateBase = TSL.int(instance.shape.shiftRight(TSL.uint(1))).mul(SHAPE_STATE_TEXELS);
  const state = (texel: number) => load(resources.states, resources.statesWidth, stateBase.add(texel));
  const recordBase = TSL.int(instance.record);
  const record = Array.from({ length: STROKE_RECORD_TEXELS }, (_, texel) =>
    load(resources.table, resources.atlasWidth, recordBase.add(texel)),
  ) as unknown as TslShapeTexels['record'];
  const rows = [state(0), state(1), state(2)] as const;
  const affine = TSL.mat4(
    TSL.vec4(rows[0].x, rows[1].x, rows[2].x, 0),
    TSL.vec4(rows[0].y, rows[1].y, rows[2].y, 0),
    TSL.vec4(rows[0].z, rows[1].z, rows[2].z, 0),
    TSL.vec4(rows[0].w, rows[1].w, rows[2].w, 1),
  );

  const pathCoordinate = TSL.varyingProperty('vec2', 'pmndrsShapeCoordinate');
  const position = TSL.Fn(() => {
    const projection = TSL.cameraProjectionMatrix.mul(TSL.modelViewMatrix).mul(affine).toVar('shapeProjection');
    const texels = { isStroke, record, line: state(5), dash: state(6) };
    const placed = program.corner(texels, projection, resources.viewport).toVar('shapePlaced');
    pathCoordinate.assign(placed);
    return affine.mul(TSL.vec4(placed, 0, 1)).xyz;
  })() as Node<'vec3'>;

  const kind = flat(instance.shape);
  const ink = flat(TSL.select(isStroke, state(4), state(3)));
  const texels: TslShapeTexels = {
    isStroke: kind.bitAnd(TSL.uint(1)).equal(TSL.uint(1)),
    record: record.map(flat) as unknown as TslShapeTexels['record'],
    line: flat(state(5)),
    dash: flat(state(6)),
  };
  const distance = TSL.property('float', 'pmndrsShapeDistance');
  const coverage = TSL.Fn(() => {
    const result = program.coverage(texels, pathCoordinate, resources);
    distance.assign(result.distance);
    return result.coverage;
  })() as Node<'float'>;

  const flags = TSL.uint(texels.line.w.add(0.5));
  const { paints } = resources;
  const paint =
    paints === undefined
      ? ink
      : (TSL.Fn(() => {
          const result = TSL.vec4(ink).toVar('shapePaint');
          const flag = TSL.select(texels.isStroke, TSL.uint(SHAPE_STROKE_GRADIENT), TSL.uint(SHAPE_FILL_GRADIENT));
          TSL.If(flags.bitAnd(flag).notEqual(TSL.uint(0)), () => {
            const address = TSL.int(ink.x.add(0.5));
            const color = program
              .gradient(address, pathCoordinate, paints, resources.atlasWidth)
              .toVar('shapeGradient');
            const straight = color.rgb.div(TSL.max(color.a, 1e-6));
            result.assign(TSL.vec4(TSL.sRGBTransferEOTF(straight) as unknown as Node<'vec3'>, color.a.mul(ink.a)));
          });
          return result;
        })() as Node<'vec4'>);

  // The path plane's normal is the cross product of its axes, which stays right under a non-uniform scale.
  const normal = TSL.cross(
    TSL.vec3(rows[0].x, rows[1].x, rows[2].x),
    TSL.vec3(rows[0].y, rows[1].y, rows[2].y),
  ).negate();
  return {
    position,
    // Three uses a material's `normalNode` as it is given, so the side it is seen from is taken into account here.
    normalView: TSL.negateOnBackSide(TSL.normalize(TSL.varying(TSL.transformNormalToView(normal))) as Node<'vec3'>),
    pathCoordinate,
    coverage,
    color: paint.rgb,
    alpha: paint.a,
    opacity: paint.a.mul(coverage),
    strokeDistance: distance,
    data: flat(state(7)),
    casts: flags.bitAnd(TSL.uint(SHAPE_CASTS_SHADOW)).notEqual(TSL.uint(0)),
  };
}
