import tgpu, { d, std } from 'typegpu';

import {
  SlugShaderGlyph,
  slugBandCurveTexelSlot,
  slugBandCurveWidthAccessor,
  slugDilateMatrix,
  slugHeaderTexelSlot,
  slugHeaderWidthAccessor,
  slugRenderWithOptions,
} from '@pmndrs/glyph/shaders/typegpu';
import { SLUG_RESIDENT_BAND_CURVE_WIDTH } from '@pmndrs/glyph/core';

import { SLUG_BAND_CURVE_TEXELS } from '../../dist/pixi3d/internal/resource.js';

// The bit declares each page's sizes, so the shader names its constants instead of values.
const headerWidth = tgpu['~unstable'].rawCodeSnippet('GLYPH_SLUG_HEADER_WIDTH', d.u32, 'constant', false);
const headerSize = tgpu['~unstable'].rawCodeSnippet('GLYPH_SLUG_HEADER_SIZE', d.vec2f, 'constant', false);
const bandCurveSize = tgpu['~unstable'].rawCodeSnippet('GLYPH_SLUG_BAND_CURVE_SIZE', d.vec2f, 'constant', false);

// PixiJS 3D defines `sample<Texture>Direct(uv)` for every texture a bit lists. These stand in for the bit's two: the
// generator resolves them first and discards that output, so the generated shaders call them by name and never define
// them. The stub body is WGSL even in GLSL output, which is one more reason it must never be emitted.
export const textureSamplers = [
  tgpu.fn([d.vec2f], d.vec4f)('(uv) {}').$name('sampleGlyphSlugHeadersDirect'),
  tgpu.fn([d.vec2f], d.vec4f)('(uv) {}').$name('sampleGlyphSlugBandCurvesDirect'),
];
const [sampleHeaders, sampleBandCurves] = textureSamplers;

// Material textures are float-sampled, so each u32 word is rebuilt from the bytes of one nearest-sampled rgba8unorm
// texel.
function glyphSlugWord(texel) {
  'use gpu';
  const bytes = d.vec4u(std.floor(texel.mul(255).add(0.5)));
  return bytes.x | (bytes.y << d.u32(8)) | (bytes.z << d.u32(16)) | (bytes.w << d.u32(24));
}

function glyphSlugLoadHeader(coords) {
  'use gpu';
  const uv = d.vec2f(coords).add(0.5).div(headerSize.$);
  return d.vec4u(glyphSlugWord(sampleHeaders(uv)), 0, 0, 0);
}

function glyphSlugBandCurveWord(column, row) {
  'use gpu';
  const uv = d.vec2f(d.f32(column), d.f32(row)).add(0.5).div(bandCurveSize.$);
  return glyphSlugWord(sampleBandCurves(uv));
}

function glyphSlugLoadBandCurve(coords) {
  'use gpu';
  const column = coords.x * SLUG_BAND_CURVE_TEXELS;
  return d.vec4u(
    glyphSlugBandCurveWord(column, coords.y),
    glyphSlugBandCurveWord(column + 1, coords.y),
    glyphSlugBandCurveWord(column + 2, coords.y),
    0,
  );
}

const specializedSlugRender = tgpu
  .fn(slugRenderWithOptions)
  .with(slugHeaderWidthAccessor, headerWidth)
  .with(slugBandCurveWidthAccessor, d.u32(SLUG_RESIDENT_BAND_CURVE_WIDTH))
  .with(slugHeaderTexelSlot, glyphSlugLoadHeader)
  .with(slugBandCurveTexelSlot, glyphSlugLoadBandCurve);

/** Nonzero-winding coverage of one Slug glyph from its table row: starts, band counts, band transform. */
function renderSlug(starts, counts, bandTransform, renderCoordinate) {
  'use gpu';
  const glyph = SlugShaderGlyph({
    curveBaseTexel: starts.x,
    horizontalHeaderBase: starts.y,
    verticalHeaderBase: starts.z,
    referenceBase: starts.w,
    horizontalBandCount: counts.x,
    verticalBandCount: counts.y,
    bandTransform,
  });
  return specializedSlugRender(glyph, renderCoordinate, false, false, d.f32(0), d.f32(0));
}

const glyphSlugRender = tgpu.fn([d.vec4u, d.vec2u, d.vec4f, d.vec2f], d.f32)(renderSlug).$name('glyphSlugRender');

const glyphSlugDilate = tgpu
  .fn(
    [d.vec2f, d.vec2f, d.vec2f, d.f32, d.mat4x4f, d.vec2f],
    d.vec4f,
  )(slugDilateMatrix)
  .$name('glyphSlugDilate');

export const slugVertexFunctions = [glyphSlugDilate];
export const slugFragmentFunctions = [glyphSlugRender];
export const slugFunctions = [...slugFragmentFunctions, ...slugVertexFunctions];
