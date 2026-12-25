import tgpu, { d, std, type TgpuAccessor, type TgpuFn, type TgpuSlot } from 'typegpu';
import {
  insideRectangle,
  msdfCoverageFromDistances,
  msdfDistances,
  msdfFilteredCoverage,
  msdfMinificationOffsets,
  msdfMinificationWeight,
  msdfSampleCoverage,
} from './msdf/distance.js';

export const TypeGpuMsdfInstance: d.WgslStruct<{
  origin: d.Vec2f;
  size: d.Vec2f;
  uvOrigin: d.Vec2f;
  uvSize: d.Vec2f;
  uvBounds: d.Vec4f;
  fillColor: d.Vec4f;
  outlineColor: d.Vec4f;
  shadowColor: d.Vec4f;
  shadowOffset: d.Vec2f;
  outlineWidth: d.F32;
  pageIndex: d.U32;
}> = /* @__PURE__ */ d.struct({
  origin: d.vec2f,
  size: d.vec2f,
  uvOrigin: d.vec2f,
  uvSize: d.vec2f,
  uvBounds: d.vec4f,
  fillColor: d.vec4f,
  outlineColor: d.vec4f,
  shadowColor: d.vec4f,
  shadowOffset: d.vec2f,
  outlineWidth: d.f32,
  pageIndex: d.u32,
});
export type TypeGpuMsdfInstance = d.InferGPU<typeof TypeGpuMsdfInstance>;

export const TypeGpuMsdfVertexInput: d.WgslStruct<{
  unitPosition: d.Vec3f;
  unitUv: d.Vec2f;
  instance: typeof TypeGpuMsdfInstance;
}> = /* @__PURE__ */ d.struct({
  unitPosition: d.vec3f,
  unitUv: d.vec2f,
  instance: TypeGpuMsdfInstance,
});
export type TypeGpuMsdfVertexInput = d.InferGPU<typeof TypeGpuMsdfVertexInput>;

export const TypeGpuMsdfVertexOutput: d.WgslStruct<{
  position: d.Vec3f;
  atlasCoordinate: d.Vec2f;
  shadowCoordinate: d.Vec2f;
  uvBounds: d.Vec4f;
  fillColor: d.Vec4f;
  outlineColor: d.Vec4f;
  shadowColor: d.Vec4f;
  outlineWidth: d.F32;
  pageIndex: d.U32;
}> = /* @__PURE__ */ d.struct({
  position: d.vec3f,
  atlasCoordinate: d.vec2f,
  shadowCoordinate: d.vec2f,
  uvBounds: d.vec4f,
  fillColor: d.vec4f,
  outlineColor: d.vec4f,
  shadowColor: d.vec4f,
  outlineWidth: d.f32,
  pageIndex: d.u32,
});
export type TypeGpuMsdfVertexOutput = d.InferGPU<typeof TypeGpuMsdfVertexOutput>;
export const TypeGpuMsdfFragmentInput: typeof TypeGpuMsdfVertexOutput = TypeGpuMsdfVertexOutput;
export type TypeGpuMsdfFragmentInput = TypeGpuMsdfVertexOutput;

export const TypeGpuMsdfFragmentOutput: d.WgslStruct<{
  fillCoverage: d.F32;
  outlineCoverage: d.F32;
  shadowCoverage: d.F32;
  color: d.Vec3f;
  opacity: d.F32;
  /** Corner-preserving RGB-median distance in normalized atlas units; negative outside, zero on the edge. */
  fillDistance: d.F32;
  /** Smooth alpha-channel distance in the same units, for glows and bevels; limited by the baked field range. */
  trueDistance: d.F32;
  /** Screen pixels per normalized distance unit. Multiply either distance by this value for signed screen pixels. */
  pixelRange: d.F32;
}> = /* @__PURE__ */ d.struct({
  fillCoverage: d.f32,
  outlineCoverage: d.f32,
  shadowCoverage: d.f32,
  color: d.vec3f,
  opacity: d.f32,
  fillDistance: d.f32,
  trueDistance: d.f32,
  pixelRange: d.f32,
});
export type TypeGpuMsdfFragmentOutput = d.InferGPU<typeof TypeGpuMsdfFragmentOutput>;

export const MsdfRenderInput: d.WgslStruct<{
  atlasCoordinate: d.Vec2f;
  shadowCoordinate: d.Vec2f;
  uvBounds: d.Vec4f;
  atlasSize: d.Vec2f;
  pixelRange: d.F32;
  baseSample: d.Vec4f;
  shadowSample: d.Vec4f;
  fillColor: d.Vec4f;
  outlineColor: d.Vec4f;
  outlineWidth: d.F32;
  shadowColor: d.Vec4f;
}> = /* @__PURE__ */ d.struct({
  atlasCoordinate: d.vec2f,
  shadowCoordinate: d.vec2f,
  uvBounds: d.vec4f,
  atlasSize: d.vec2f,
  pixelRange: d.f32,
  baseSample: d.vec4f,
  shadowSample: d.vec4f,
  fillColor: d.vec4f,
  outlineColor: d.vec4f,
  outlineWidth: d.f32,
  shadowColor: d.vec4f,
});
export type MsdfRenderInput = d.InferGPU<typeof MsdfRenderInput>;

export const MsdfCoverageInput: d.WgslStruct<{
  atlasCoordinate: d.Vec2f;
  shadowCoordinate: d.Vec2f;
  uvBounds: d.Vec4f;
  atlasSize: d.Vec2f;
  pixelRange: d.F32;
  baseSample: d.Vec4f;
  shadowSample: d.Vec4f;
  outlineWidth: d.F32;
}> = /* @__PURE__ */ d.struct({
  atlasCoordinate: d.vec2f,
  shadowCoordinate: d.vec2f,
  uvBounds: d.vec4f,
  atlasSize: d.vec2f,
  pixelRange: d.f32,
  baseSample: d.vec4f,
  shadowSample: d.vec4f,
  outlineWidth: d.f32,
});
export type MsdfCoverageInput = d.InferGPU<typeof MsdfCoverageInput>;

export const MsdfCompositeInput: d.WgslStruct<{
  coverage: d.Vec3f;
  fillColor: d.Vec4f;
  outlineColor: d.Vec4f;
  shadowColor: d.Vec4f;
}> = /* @__PURE__ */ d.struct({ coverage: d.vec3f, fillColor: d.vec4f, outlineColor: d.vec4f, shadowColor: d.vec4f });
export type MsdfCompositeInput = d.InferGPU<typeof MsdfCompositeInput>;

/** Atlas constants can be literals, uniforms, buffers, or GPU functions. */
export const msdfAtlasSizeAccessor: TgpuAccessor<d.Vec2f> = /* @__PURE__ */ tgpu.accessor(d.vec2f);
export const msdfPixelRangeAccessor: TgpuAccessor<d.F32> = /* @__PURE__ */ tgpu.accessor(d.f32);

export type MsdfSampleSource = (atlasCoordinate: d.v2f, pageIndex: number) => d.v4f;
/** A host supplies texture sampling, a procedural field, or any other semantic sample source. */
export const msdfSampleSlot: TgpuSlot<MsdfSampleSource> = /* @__PURE__ */ tgpu.slot<MsdfSampleSource>();
/**
 * The sign that points the backend's `y` derivative up the screen, as Three's `dFdy` does: -1 for WGSL, whose
 * framebuffer runs down, and 1 for GLSL. Not on the public entry; the PixiJS 3D GLSL generator binds it.
 */
export const msdfDerivativeUpSlot: TgpuSlot<number> = /* @__PURE__ */ tgpu.slot(-1);

/** Position one unit-quad vertex in paragraph space, converting the engine's downward y to Three's upward y. */
export function msdfPosition(origin: d.v2f, size: d.v2f, unitPosition: d.v3f): d.v3f {
  'use gpu';
  return d.vec3f(origin.x + unitPosition.x * size.x, -(origin.y + unitPosition.y * size.y), 0);
}

export function msdfAtlasCoordinate(uvOrigin: d.v2f, uvSize: d.v2f, unitUv: d.v2f): d.v2f {
  'use gpu';
  return uvOrigin.add(unitUv.mul(uvSize));
}

/** Clamp base and shadow coordinates to texel centers inside one atlas cell. */
export function msdfClampedCoordinates(
  atlasCoordinate: d.v2f,
  shadowCoordinate: d.v2f,
  uvBounds: d.v4f,
  atlasSize: d.v2f,
): d.v4f {
  'use gpu';
  const halfTexel = d.vec2f(0.5).div(atlasSize);
  const minimum = uvBounds.xy.add(halfTexel);
  const maximum = uvBounds.zw.sub(halfTexel);
  return d.vec4f(std.clamp(atlasCoordinate, minimum, maximum), std.clamp(shadowCoordinate, minimum, maximum));
}

export const msdfVertex: TgpuFn<(input: typeof TypeGpuMsdfVertexInput) => typeof TypeGpuMsdfVertexOutput> =
  /* @__PURE__ */ tgpu.fn(
    [TypeGpuMsdfVertexInput],
    TypeGpuMsdfVertexOutput,
  )((input) => {
    'use gpu';
    const instance = input.instance;
    const atlasCoordinate = msdfAtlasCoordinate(instance.uvOrigin, instance.uvSize, input.unitUv);
    return TypeGpuMsdfVertexOutput({
      position: msdfPosition(instance.origin, instance.size, input.unitPosition),
      atlasCoordinate,
      shadowCoordinate: atlasCoordinate.sub(instance.shadowOffset),
      uvBounds: instance.uvBounds,
      fillColor: instance.fillColor,
      outlineColor: instance.outlineColor,
      shadowColor: instance.shadowColor,
      outlineWidth: instance.outlineWidth,
      pageIndex: instance.pageIndex,
    });
  });

/** Reconstruct and composite one filtered MTSDF fragment from the configured semantic resources. */
export const msdfFragment: TgpuFn<(input: typeof TypeGpuMsdfFragmentInput) => typeof TypeGpuMsdfFragmentOutput> =
  /* @__PURE__ */ tgpu.fn(
    [TypeGpuMsdfFragmentInput],
    TypeGpuMsdfFragmentOutput,
  )((input) => {
    'use gpu';
    const atlasSize = msdfAtlasSizeAccessor.$;
    const coordinates = msdfClampedCoordinates(
      input.atlasCoordinate,
      input.shadowCoordinate,
      input.uvBounds,
      atlasSize,
    );
    const baseSample = msdfSampleSlot.$(coordinates.xy, input.pageIndex);
    const shadowSample = msdfSampleSlot.$(coordinates.zw, input.pageIndex);
    return msdfRenderDetailed(
      MsdfRenderInput({
        atlasCoordinate: input.atlasCoordinate,
        shadowCoordinate: input.shadowCoordinate,
        uvBounds: input.uvBounds,
        atlasSize,
        pixelRange: msdfPixelRangeAccessor.$,
        baseSample,
        shadowSample,
        fillColor: input.fillColor,
        outlineColor: input.outlineColor,
        outlineWidth: input.outlineWidth,
        shadowColor: input.shadowColor,
      }),
    );
  });

/** Detailed MTSDF reconstruction for hosts whose own texture system supplies the two filtered samples. */
export function msdfRenderDetailed(input: MsdfRenderInput): TypeGpuMsdfFragmentOutput {
  'use gpu';
  const coverageInput = MsdfCoverageInput({
    atlasCoordinate: input.atlasCoordinate,
    shadowCoordinate: input.shadowCoordinate,
    uvBounds: input.uvBounds,
    atlasSize: input.atlasSize,
    pixelRange: input.pixelRange,
    baseSample: input.baseSample,
    shadowSample: input.shadowSample,
    outlineWidth: input.outlineWidth,
  });
  const distances = msdfDistances(input.baseSample, input.atlasCoordinate, input.atlasSize, input.pixelRange);
  const coverage = msdfCoverageFromDistances(coverageInput, distances);
  const composite = msdfComposite(
    MsdfCompositeInput({
      coverage,
      fillColor: input.fillColor,
      outlineColor: input.outlineColor,
      shadowColor: input.shadowColor,
    }),
  );
  return TypeGpuMsdfFragmentOutput({
    fillDistance: distances.x,
    trueDistance: distances.y,
    pixelRange: distances.z,
    fillCoverage: coverage.x,
    outlineCoverage: coverage.y,
    shadowCoverage: coverage.z,
    color: composite.rgb,
    opacity: composite.a,
  });
}

/**
 * Fill and outline-ring coverage of the small-text filter at one fragment. `center` is the sample already taken at the
 * pixel's own coordinate. The four further taps read `msdfSampleSlot` inside a branch, so that source must read an
 * explicit level.
 */
export function msdfMinifiedCoverage(
  center: d.v4f,
  atlasCoordinate: d.v2f,
  uvBounds: d.v4f,
  atlasSize: d.v2f,
  pageIndex: number,
  pixelRange: number,
  outlineWidth: number,
): d.v2f {
  'use gpu';
  // Derivatives are taken here, in uniform control flow, rather than inside the branch.
  const dx = std.dpdx(atlasCoordinate);
  // Up the screen, not toward the glyph's top, so mirrored or turned text takes the same taps as the TSL shader.
  const dy = std.dpdy(atlasCoordinate).mul(msdfDerivativeUpSlot.$);
  const weight = msdfMinificationWeight(dx, dy, atlasSize);
  const centerCoverage = msdfSampleCoverage(center, weight, pixelRange, outlineWidth);
  let grid = d.vec2f(centerCoverage);
  if (weight > 0) {
    const offsets = msdfMinificationOffsets(dx, dy);
    const first = msdfClampedCoordinates(
      atlasCoordinate.add(offsets.xy),
      atlasCoordinate.sub(offsets.xy),
      uvBounds,
      atlasSize,
    );
    const second = msdfClampedCoordinates(
      atlasCoordinate.add(offsets.zw),
      atlasCoordinate.sub(offsets.zw),
      uvBounds,
      atlasSize,
    );
    grid = msdfSampleCoverage(msdfSampleSlot.$(first.xy, pageIndex), weight, pixelRange, outlineWidth)
      .add(msdfSampleCoverage(msdfSampleSlot.$(first.zw, pageIndex), weight, pixelRange, outlineWidth))
      .add(msdfSampleCoverage(msdfSampleSlot.$(second.xy, pageIndex), weight, pixelRange, outlineWidth))
      .add(msdfSampleCoverage(msdfSampleSlot.$(second.zw, pageIndex), weight, pixelRange, outlineWidth))
      .mul(0.25);
  }
  return msdfFilteredCoverage(centerCoverage, grid, weight);
}

/** `msdfRenderDetailed` with the fill and outline coverage of the small-text filter; the shadow keeps one sample. */
export function msdfMinifiedRenderDetailed(input: MsdfRenderInput, pageIndex: number): TypeGpuMsdfFragmentOutput {
  'use gpu';
  const center = msdfRenderDetailed(input);
  const coverage = msdfMinifiedCoverage(
    input.baseSample,
    input.atlasCoordinate,
    input.uvBounds,
    input.atlasSize,
    pageIndex,
    center.pixelRange,
    input.outlineWidth,
  ).mul(insideRectangle(input.atlasCoordinate, input.uvBounds));
  const composite = msdfComposite(
    MsdfCompositeInput({
      coverage: d.vec3f(coverage, center.shadowCoverage),
      fillColor: input.fillColor,
      outlineColor: input.outlineColor,
      shadowColor: input.shadowColor,
    }),
  );
  return TypeGpuMsdfFragmentOutput({
    fillDistance: center.fillDistance,
    trueDistance: center.trueDistance,
    pixelRange: center.pixelRange,
    fillCoverage: coverage.x,
    outlineCoverage: coverage.y,
    shadowCoverage: center.shadowCoverage,
    color: composite.rgb,
    opacity: composite.a,
  });
}

/** Unpremultiplied RGBA of `msdfMinifiedRenderDetailed`, for hosts that resolve the shader to text. */
export function msdfMinifiedRender(input: MsdfRenderInput, pageIndex: number): d.v4f {
  'use gpu';
  const output = msdfMinifiedRenderDetailed(input, pageIndex);
  return d.vec4f(output.color, output.opacity);
}

/**
 * `msdfFragment` with the small-text filter, which steadies small text that moves (less shimmer) and makes still text
 * softer: the same input and output, the same single sample at or above the atlas size, and up to four more below it.
 * Prefer `msdfFragment` for still text or a supersampled scene. The four samples are taken inside a branch, so the source bound
 * to `msdfSampleSlot` must read an explicit level (`textureSampleLevel`), never an implicit-derivative
 * `textureSample`, which WGSL rejects there.
 */
export const msdfMinifiedFragment: TgpuFn<
  (input: typeof TypeGpuMsdfFragmentInput) => typeof TypeGpuMsdfFragmentOutput
> = /* @__PURE__ */ tgpu.fn(
  [TypeGpuMsdfFragmentInput],
  TypeGpuMsdfFragmentOutput,
)((input) => {
  'use gpu';
  const atlasSize = msdfAtlasSizeAccessor.$;
  const coordinates = msdfClampedCoordinates(input.atlasCoordinate, input.shadowCoordinate, input.uvBounds, atlasSize);
  return msdfMinifiedRenderDetailed(
    MsdfRenderInput({
      atlasCoordinate: input.atlasCoordinate,
      shadowCoordinate: input.shadowCoordinate,
      uvBounds: input.uvBounds,
      atlasSize,
      pixelRange: msdfPixelRangeAccessor.$,
      baseSample: msdfSampleSlot.$(coordinates.xy, input.pageIndex),
      shadowSample: msdfSampleSlot.$(coordinates.zw, input.pageIndex),
      fillColor: input.fillColor,
      outlineColor: input.outlineColor,
      outlineWidth: input.outlineWidth,
      shadowColor: input.shadowColor,
    }),
    input.pageIndex,
  );
});

/** Backward-compatible unpremultiplied RGBA result over renderer-supplied filtered samples. */
export function msdfRender(input: MsdfRenderInput): d.v4f {
  'use gpu';
  const output = msdfRenderDetailed(input);
  return d.vec4f(output.color, output.opacity);
}

/** Fill, outline-only, and shadow coverages packed for node-system adapters. */
export function msdfCoverage(input: MsdfCoverageInput): d.v3f {
  'use gpu';
  const distances = msdfDistances(input.baseSample, input.atlasCoordinate, input.atlasSize, input.pixelRange);
  return msdfCoverageFromDistances(input, distances);
}

/** Composite canonical coverages into unpremultiplied RGB and opacity. */
export function msdfComposite(input: MsdfCompositeInput): d.v4f {
  'use gpu';
  const fillAlpha = input.fillColor.a * input.coverage.x;
  const outlineAlpha = input.outlineColor.a * input.coverage.y;
  const glyphAlpha = fillAlpha + outlineAlpha;
  const shadowAlpha = input.shadowColor.a * input.coverage.z * (1 - glyphAlpha);
  const outputAlpha = glyphAlpha + shadowAlpha;
  const outputPremultiplied = input.fillColor.rgb
    .mul(fillAlpha)
    .add(input.outlineColor.rgb.mul(outlineAlpha))
    .add(input.shadowColor.rgb.mul(shadowAlpha));
  return d.vec4f(outputPremultiplied.div(std.max(outputAlpha, 1e-6)), outputAlpha);
}
