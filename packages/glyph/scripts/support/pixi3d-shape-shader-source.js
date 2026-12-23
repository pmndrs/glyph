import tgpu, { d, std } from 'typegpu';

import {
  slugBandCurveTexelSlot,
  slugBandCurveWidthAccessor,
  slugHeaderTexelSlot,
  slugHeaderWidthAccessor,
} from '@pmndrs/glyph/shaders/typegpu';

import { shapeCorner, shapeCoverage, TypeGpuShapeRecord } from '../../dist/shaders/typegpu/shape.js';
import { gradientColor, paintTexelSlot } from '../../dist/shaders/typegpu/paint.js';
import { SHAPE_ATLAS_WIDTH } from '../../dist/shape/atlas.js';
import { SHAPE_FILL_GRADIENT } from '../../dist/shape/state.js';

TypeGpuShapeRecord.$name('GlyphShapeRecord');

// The lines of the header and curve textures, which grow with the outlines they hold: the bit sets this variable from
// its material before it asks for coverage.
const lines = tgpu['~unstable'].rawCodeSnippet('glyphShapeLines', d.vec2f, 'private', false);

// Stand-ins for the samplers PixiJS 3D defines; see pixi3d-slug-shader-source.js.
export const textureSamplers = [
  tgpu.fn([d.vec2f], d.vec4f)('(uv) {}').$name('sampleGlyphShapeHeadersDirect'),
  tgpu.fn([d.vec2f], d.vec4f)('(uv) {}').$name('sampleGlyphShapeCurvesDirect'),
  tgpu.fn([d.vec2f], d.vec4f)('(uv) {}').$name('sampleGlyphShapePaintsDirect'),
];
const [sampleHeaders, sampleCurves, samplePaints] = textureSamplers;

// Material textures are float-sampled, so a u32 word is one nearest-sampled rgba8unorm texel.
function glyphShapeWord(texel) {
  'use gpu';
  const bytes = d.vec4u(std.floor(texel.mul(255).add(0.5)));
  return bytes.x | (bytes.y << d.u32(8)) | (bytes.z << d.u32(16)) | (bytes.w << d.u32(24));
}

function glyphShapeLoadHeader(coords) {
  'use gpu';
  const uv = d.vec2f(coords).add(0.5).div(d.vec2f(SHAPE_ATLAS_WIDTH, lines.$.x));
  return d.vec4u(glyphShapeWord(sampleHeaders(uv)), 0, 0, 0);
}

function glyphShapeCurveWord(column, row) {
  'use gpu';
  const uv = d
    .vec2f(d.f32(column), d.f32(row))
    .add(0.5)
    .div(d.vec2f(SHAPE_ATLAS_WIDTH * 4, lines.$.y));
  return glyphShapeWord(sampleCurves(uv));
}

function glyphShapeLoadCurve(coords) {
  'use gpu';
  const column = coords.x * 4;
  return d.vec4u(
    glyphShapeCurveWord(column, coords.y),
    glyphShapeCurveWord(column + 1, coords.y),
    glyphShapeCurveWord(column + 2, coords.y),
    0,
  );
}

const coverage = tgpu
  .fn(shapeCoverage)
  .with(slugHeaderWidthAccessor, d.u32(SHAPE_ATLAS_WIDTH))
  .with(slugBandCurveWidthAccessor, d.u32(SHAPE_ATLAS_WIDTH))
  .with(slugHeaderTexelSlot, glyphShapeLoadHeader)
  .with(slugBandCurveTexelSlot, glyphShapeLoadCurve);

function coverShape(coordinate, isStroke, record, line, dash) {
  'use gpu';
  return coverage(coordinate, isStroke, record, line, dash).x;
}

export const shapeVertexFunctions = [
  tgpu
    .fn(
      [d.vec2f, d.bool, TypeGpuShapeRecord, d.vec4f, d.vec4f, d.mat4x4f, d.vec2f],
      d.vec2f,
    )(shapeCorner)
    .$name('glyphShapeCorner'),
];
export const shapeFragmentFunctions = [
  tgpu.fn([d.vec2f, d.bool, TypeGpuShapeRecord, d.vec4f, d.vec4f], d.f32)(coverShape).$name('glyphShapeCoverage'),
];

// Of the paint texture alone, for the bits of a shape that has a gradient.
const paintLines = tgpu['~unstable'].rawCodeSnippet('glyphShapePaintLines', d.f32, 'private', false);

function glyphShapePaintNumber(column, row) {
  'use gpu';
  const uv = d
    .vec2f(d.f32(column), d.f32(row))
    .add(0.5)
    .div(d.vec2f(SHAPE_ATLAS_WIDTH * 4, paintLines.$));
  return std.bitcastU32toF32(glyphShapeWord(samplePaints(uv)));
}

function glyphShapeLoadPaint(index) {
  'use gpu';
  const column = (index % SHAPE_ATLAS_WIDTH) * 4;
  const row = std.intdiv(index, SHAPE_ATLAS_WIDTH);
  return d.vec4f(
    glyphShapePaintNumber(column, row),
    glyphShapePaintNumber(column + 1, row),
    glyphShapePaintNumber(column + 2, row),
    glyphShapePaintNumber(column + 3, row),
  );
}

const gradient = tgpu.fn(gradientColor).with(paintTexelSlot, glyphShapeLoadPaint);

/** The display color a shape has at a path point, and its alpha. */
function paintShape(ink, line, isStroke, point) {
  'use gpu';
  const flag = std.select(d.u32(SHAPE_FILL_GRADIENT), d.u32(SHAPE_FILL_GRADIENT * 2), isStroke);
  if ((d.u32(line.w + 0.5) & flag) === d.u32(0)) return d.vec4f(ink);
  const color = gradient(d.i32(ink.x + 0.5), point);
  return d.vec4f(color.xyz.div(std.max(color.w, 1e-6)), color.w * ink.w);
}

export const shapePaintFunctions = [
  tgpu.fn([d.vec4f, d.vec4f, d.bool, d.vec2f], d.vec4f)(paintShape).$name('glyphShapePaint'),
];
