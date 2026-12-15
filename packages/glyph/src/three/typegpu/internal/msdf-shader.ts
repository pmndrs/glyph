import * as t3 from '@typegpu/three';
import { d } from 'typegpu';
import * as TSL from 'three/tsl';
import type { Node } from 'three/webgpu';

import {
  MsdfCompositeInput,
  msdfAtlasCoordinate,
  msdfClampedCoordinates,
  msdfComposite,
  msdfPosition,
} from '../../../shaders/typegpu/msdf-shader.js';
import {
  msdfDistances,
  msdfFillCoverage,
  msdfOutlineCoverage,
  msdfShadowCoverage,
} from '../../../shaders/typegpu/msdf/distance.js';
import { msdfTrimmedCell } from '../../../shaders/typegpu/msdf/trim.js';
import type {
  TslMsdfEffects,
  TslMsdfInstanceNodes,
  TslMsdfQuadTrim,
  TslMsdfShaderOutput,
  TslMsdfShaderResources,
} from '../../../shaders/tsl/msdf-shader.js';
import { conditionalShadowSample, distanceField, perGlyph, scalar } from '../../../shaders/shared/msdf-quad-tsl.js';
import { decorationPaint } from '../../../shaders/typegpu/decoration-shader.js';

export type {
  TslMsdfInstanceNodes,
  TslMsdfShaderOutput,
  TslMsdfShaderResources,
} from '../../../shaders/tsl/msdf-shader.js';

/**
 * Adapt Three texture sampling and nodes to the canonical TypeGPU MTSDF algorithm. An effect the program does not
 * compose builds no node, so it is neither read nor interpolated and its output is zero, as in the TSL library.
 */
export function msdfShader(source: TslMsdfInstanceNodes, resources: TslMsdfShaderResources): TslMsdfShaderOutput {
  const effects = resources.effects ?? { outline: true, shadow: true };
  const atlasSize = TSL.vec2(scalar(resources.atlasWidth), scalar(resources.atlasHeight));
  const fieldRange = scalar(resources.pixelRange);
  const cell =
    resources.trim === undefined ? TSL.uv() : trimmedCell(source, effects, atlasSize, fieldRange, resources.trim);
  const position = cellPosition(source, cell);
  const atlasUv = TSL.varying(
    t3.toTSL(() => {
      'use gpu';
      return msdfAtlasCoordinate(
        t3.fromTSL(source.uvOrigin, d.vec2f).$,
        t3.fromTSL(source.uvSize, d.vec2f).$,
        t3.fromTSL(cell, d.vec2f).$,
      );
    }) as Node<'vec2'>,
  );
  // Per-glyph values resolve in the vertex stage; fragments read varyings instead of instance storage.
  const uvBounds = perGlyph(source.uvBounds);
  const shadowUv = effects.shadow ? TSL.sub(atlasUv, perGlyph(source.shadowOffset)) : atlasUv;
  const clamped = t3.toTSL(() => {
    'use gpu';
    return msdfClampedCoordinates(
      t3.fromTSL(atlasUv, d.vec2f).$,
      t3.fromTSL(shadowUv, d.vec2f).$,
      t3.fromTSL(uvBounds, d.vec4f).$,
      t3.fromTSL(atlasSize, d.vec2f).$,
    );
  }) as Node<'vec4'>;
  // An integer varying would force flat interpolation; the layer travels as a float and is rounded back.
  const layer = TSL.int(perGlyph(TSL.float(TSL.int(source.pageIndex))).add(0.5));
  const singleChannel = resources.singleChannel === true;
  const baseSample = distanceField(TSL.texture(resources.atlas, clamped.xy).depth(layer), singleChannel);
  const distances = (
    t3.toTSL(() => {
      'use gpu';
      return msdfDistances(
        t3.fromTSL(baseSample, d.vec4f).$,
        t3.fromTSL(atlasUv, d.vec2f).$,
        t3.fromTSL(atlasSize, d.vec2f).$,
        t3.fromTSL(fieldRange, d.f32).$,
      );
    }) as Node<'vec3'>
  ).toVar();
  const fillCoverage = t3.toTSL(() => {
    'use gpu';
    return msdfFillCoverage(t3.fromTSL(distances, d.vec3f).$);
  }) as Node<'float'>;
  const fillColor = source.fillColor;
  const shared = {
    position,
    atlasUv,
    fillDistance: distances.x,
    trueDistance: distances.y,
    pixelRange: distances.z,
    fillCoverage,
  };
  if (!effects.outline && !effects.shadow) {
    return {
      ...shared,
      outlineCoverage: TSL.float(0),
      shadowCoverage: TSL.float(0),
      color: fillColor.rgb,
      opacity: fillColor.a.mul(fillCoverage),
    };
  }

  const outlineColor = effects.outline ? perGlyph(packedColor(source.effectColor.x)) : TSL.vec4(0);
  const outlineCoverage = effects.outline ? outlineRing(distances, perGlyph(source.outlineWidth)) : TSL.float(0);
  const shadowColor = effects.shadow ? perGlyph(packedColor(source.effectColor.y)) : TSL.vec4(0);
  const shadowCoverage = effects.shadow
    ? shadowFill(
        conditionalShadowSample(shadowColor.a, resources.atlas, clamped.zw, layer, singleChannel),
        shadowUv,
        uvBounds,
        distances.z,
      )
    : TSL.float(0);
  const composite = t3.toTSL(() => {
    'use gpu';
    return msdfComposite(
      MsdfCompositeInput({
        coverage: d.vec3f(
          t3.fromTSL(fillCoverage, d.f32).$,
          t3.fromTSL(outlineCoverage, d.f32).$,
          t3.fromTSL(shadowCoverage, d.f32).$,
        ),
        fillColor: t3.fromTSL(fillColor, d.vec4f).$,
        outlineColor: t3.fromTSL(outlineColor, d.vec4f).$,
        shadowColor: t3.fromTSL(shadowColor, d.vec4f).$,
      }),
    );
  }) as Node<'vec4'>;
  return { ...shared, outlineCoverage, shadowCoverage, color: composite.rgb, opacity: composite.a };
}

function cellPosition(source: TslMsdfInstanceNodes, cell: Node<'vec2'>): Node<'vec3'> {
  return t3.toTSL(() => {
    'use gpu';
    return msdfPosition(
      t3.fromTSL(source.origin, d.vec2f).$,
      t3.fromTSL(source.size, d.vec2f).$,
      d.vec3f(t3.fromTSL(cell, d.vec2f).$, 0),
    );
  }) as Node<'vec3'>;
}

function trimmedCell(
  source: TslMsdfInstanceNodes,
  effects: TslMsdfEffects,
  atlasSize: Node<'vec2'>,
  fieldRange: Node<'float'>,
  trim: TslMsdfQuadTrim,
): Node<'vec2'> {
  const corner = (u: number, v: number): Node<'vec4'> => trim.project(cellPosition(source, TSL.vec2(u, v)));
  const topLeft = corner(0, 0);
  const topRight = corner(1, 0);
  const bottomLeft = corner(0, 1);
  const cellTexels = TSL.max(source.uvSize.mul(atlasSize), 1e-6);
  // An effect the graph does not compose draws nothing, so it claims no room.
  const outlineTexels = effects.outline ? TSL.max(source.outlineWidth, 0).mul(fieldRange) : TSL.float(0);
  const shadowTexels = effects.shadow ? source.shadowOffset.mul(atlasSize) : TSL.vec2(0);
  return t3.toTSL(() => {
    'use gpu';
    return msdfTrimmedCell(
      t3.fromTSL(topLeft, d.vec4f).$,
      t3.fromTSL(topRight, d.vec4f).$,
      t3.fromTSL(bottomLeft, d.vec4f).$,
      t3.uv().$,
      t3.viewportSize.$,
      t3.fromTSL(cellTexels, d.vec2f).$,
      t3.fromTSL(fieldRange, d.f32).$,
      t3.fromTSL(outlineTexels, d.f32).$,
      t3.fromTSL(shadowTexels, d.vec2f).$,
    );
  }) as Node<'vec2'>;
}

function packedColor(packed: Node<'uint'>): Node<'vec4'> {
  return t3.toTSL(() => {
    'use gpu';
    return decorationPaint(d.vec2u(t3.fromTSL(packed, d.u32).$, 0));
  }) as Node<'vec4'>;
}

function outlineRing(distances: Node<'vec3'>, width: Node<'float'>): Node<'float'> {
  return t3.toTSL(() => {
    'use gpu';
    return msdfOutlineCoverage(t3.fromTSL(distances, d.vec3f).$, t3.fromTSL(width, d.f32).$);
  }) as Node<'float'>;
}

function shadowFill(
  sample: Node<'vec4'>,
  coordinate: Node<'vec2'>,
  uvBounds: Node<'vec4'>,
  pixelRange: Node<'float'>,
): Node<'float'> {
  return t3.toTSL(() => {
    'use gpu';
    return msdfShadowCoverage(
      t3.fromTSL(sample, d.vec4f).$,
      t3.fromTSL(coordinate, d.vec2f).$,
      t3.fromTSL(uvBounds, d.vec4f).$,
      t3.fromTSL(pixelRange, d.f32).$,
    );
  }) as Node<'float'>;
}
