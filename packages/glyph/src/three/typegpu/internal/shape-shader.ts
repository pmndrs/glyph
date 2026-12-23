import type { Node } from 'three/webgpu';
import * as t3 from '@typegpu/three';
import tgpu, { d, std } from 'typegpu';

import {
  shapeNodes,
  type TslShapeInstance,
  type TslShapeProgram,
  type TslShapeResources,
  type TslShapeShaderOutput,
  type TslShapeTexels,
} from '../../../shaders/shared/shape-tsl.js';
import { gradientColor, paintTexelSlot } from '../../../shaders/typegpu/paint.js';
import { shapeCorner, shapeCoverage, TypeGpuShapeRecord } from '../../../shaders/typegpu/shape.js';
import {
  slugBandCurveTexelSlot,
  slugBandCurveWidthAccessor,
  slugHeaderTexelSlot,
  slugHeaderWidthAccessor,
} from '../../../shaders/typegpu/slug/slug-texture.js';

/** The shape shader in TypeGPU, on Three's nodes. */
export function shapeShader(instance: TslShapeInstance, resources: TslShapeResources): TslShapeShaderOutput {
  return shapeNodes(instance, resources, program);
}

const program: TslShapeProgram = {
  corner(texels, projection, viewport) {
    const inputs = accessors(texels);
    return t3.toTSL(() => {
      'use gpu';
      return shapeCorner(
        t3.positionGeometry.$.xy,
        inputs.isStroke.$,
        inputs.record(),
        inputs.line.$,
        inputs.dash.$,
        t3.fromTSL(projection, d.mat4x4f).$,
        t3.fromTSL(viewport, d.vec2f).$,
      );
    }) as Node<'vec2'>;
  },
  coverage(texels, coordinate, resources) {
    const inputs = accessors(texels);
    const headers = t3.fromTSL(resources.headers, d.texture2d(d.u32));
    const curves = t3.fromTSL(resources.curves, d.texture2d(d.u32));
    const covers = tgpu
      .fn(shapeCoverage)
      .with(slugHeaderWidthAccessor, d.u32(resources.atlasWidth))
      .with(slugBandCurveWidthAccessor, d.u32(resources.atlasWidth))
      .with(slugHeaderTexelSlot, (coords) => {
        'use gpu';
        return std.textureLoad(headers.$, coords, 0);
      })
      .with(slugBandCurveTexelSlot, (coords) => {
        'use gpu';
        return std.textureLoad(curves.$, coords, 0);
      });
    const result = (
      t3.toTSL(() => {
        'use gpu';
        return covers(
          t3.fromTSL(coordinate, d.vec2f).$,
          inputs.isStroke.$,
          inputs.record(),
          inputs.line.$,
          inputs.dash.$,
        );
      }) as Node<'vec2'>
    ).toVar('shapeCoverageAndDistance');
    return { coverage: result.x, distance: result.y };
  },
  gradient(address, coordinate, paints, width) {
    const texels = t3.fromTSL(paints, d.texture2d(d.f32));
    const paint = tgpu.fn(gradientColor).with(paintTexelSlot, (index) => {
      'use gpu';
      return std.textureLoad(texels.$, d.vec2i(index % width, std.intdiv(index, width)), 0);
    });
    return t3.toTSL(() => {
      'use gpu';
      return paint(t3.fromTSL(address, d.i32).$, t3.fromTSL(coordinate, d.vec2f).$);
    }) as Node<'vec4'>;
  },
};

function accessors({ isStroke, record, line, dash }: TslShapeTexels) {
  const [first, second, third, own, others] = [
    t3.fromTSL(record[0], d.vec4f),
    t3.fromTSL(record[1], d.vec4f),
    t3.fromTSL(record[2], d.vec4f),
    t3.fromTSL(record[3], d.vec4f),
    t3.fromTSL(record[4], d.vec4f),
  ];
  return {
    isStroke: t3.fromTSL(isStroke, d.bool),
    line: t3.fromTSL(line, d.vec4f),
    dash: t3.fromTSL(dash, d.vec4f),
    record: (): TypeGpuShapeRecord => {
      'use gpu';
      return TypeGpuShapeRecord({ first: first.$, second: second.$, third: third.$, own: own.$, others: others.$ });
    },
  };
}
