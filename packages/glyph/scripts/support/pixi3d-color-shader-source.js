import tgpu, { d, std } from 'typegpu';

import {
  slugBandCurveTexelSlot,
  slugBandCurveWidthAccessor,
  slugDilateMatrix,
  slugHeaderTexelSlot,
  slugHeaderWidthAccessor,
} from '@pmndrs/glyph/shaders/typegpu';

import { COLOR_ATLAS_WIDTH, PROGRAM_IMAGE } from '../../dist/color/atlas.js';
import {
  colorOutlineCoverage,
  colorTableTexelSlot,
  colorTextEncoded,
  colorTileSlot,
  TypeGpuColorOutline,
  TypeGpuColorRow,
} from '../../dist/shaders/typegpu/color.js';

// Stand-ins for the samplers PixiJS 3D defines; see pixi3d-slug-shader-source.js.
export const outlineSamplers = [
  tgpu.fn([d.vec2f], d.vec4f)('(uv) {}').$name('sampleGlyphColorHeadersDirect'),
  tgpu.fn([d.vec2f], d.vec4f)('(uv) {}').$name('sampleGlyphColorCurvesDirect'),
];
const [sampleHeaders, sampleCurves] = outlineSamplers;
export const programSamplers = [
  tgpu.fn([d.vec2f], d.vec4f)('(uv) {}').$name('sampleGlyphColorTableDirect'),
  tgpu.fn([d.vec2f], d.vec4f)('(uv) {}').$name('sampleGlyphColorPlacesDirect'),
  tgpu
    .fn(
      [d.vec2f, d.i32, d.vec2f, d.vec2f],
      d.vec4f,
    )('(uv, layer, across, down) {}')
    .$name('sampleGlyphColorPicturesGrad'),
];
const [sampleTable, samplePlaces, samplePictures] = programSamplers;

// The lines of textures that grow, which the bit sets from its material: headers and curves, then the table and places.
const outlineLines = tgpu['~unstable'].rawCodeSnippet('glyphColorLines', d.vec2f, 'private', false);
const programLines = tgpu['~unstable'].rawCodeSnippet('glyphColorProgramLines', d.vec2f, 'private', false);

// Material textures are float-sampled, so a u32 word is one nearest-sampled rgba8unorm texel.
function glyphColorWord(texel) {
  'use gpu';
  const bytes = d.vec4u(std.floor(texel.mul(255).add(0.5)));
  return bytes.x | (bytes.y << d.u32(8)) | (bytes.z << d.u32(16)) | (bytes.w << d.u32(24));
}

/** Where a word lies in a texture of so many words across and lines down. */
function glyphColorWordUv(column, row, size) {
  'use gpu';
  return d.vec2f(d.f32(column), d.f32(row)).add(0.5).div(size);
}

function glyphColorLoadHeader(coords) {
  'use gpu';
  const size = d.vec2f(COLOR_ATLAS_WIDTH, outlineLines.$.x);
  return d.vec4u(glyphColorWord(sampleHeaders(glyphColorWordUv(coords.x, coords.y, size))), 0, 0, 0);
}

function glyphColorLoadCurve(coords) {
  'use gpu';
  const size = d.vec2f(COLOR_ATLAS_WIDTH * 4, outlineLines.$.y);
  const column = coords.x * 4;
  return d.vec4u(
    glyphColorWord(sampleCurves(glyphColorWordUv(column, coords.y, size))),
    glyphColorWord(sampleCurves(glyphColorWordUv(column + 1, coords.y, size))),
    glyphColorWord(sampleCurves(glyphColorWordUv(column + 2, coords.y, size))),
    0,
  );
}

function glyphColorLoadTable(index) {
  'use gpu';
  const size = d.vec2f(COLOR_ATLAS_WIDTH * 4, programLines.$.x);
  const column = (index % COLOR_ATLAS_WIDTH) * 4;
  const row = std.intdiv(index, COLOR_ATLAS_WIDTH);
  return d.vec4f(
    std.bitcastU32toF32(glyphColorWord(sampleTable(glyphColorWordUv(column, row, size)))),
    std.bitcastU32toF32(glyphColorWord(sampleTable(glyphColorWordUv(column + 1, row, size)))),
    std.bitcastU32toF32(glyphColorWord(sampleTable(glyphColorWordUv(column + 2, row, size)))),
    std.bitcastU32toF32(glyphColorWord(sampleTable(glyphColorWordUv(column + 3, row, size)))),
  );
}

/** Where the picture of a row is: its corner in texels, texels per font unit, and its page plus 1 once it is there. */
function glyphColorPlace(index) {
  'use gpu';
  const size = d.vec2f(COLOR_ATLAS_WIDTH * 4, programLines.$.y);
  const column = (index % COLOR_ATLAS_WIDTH) * 4;
  const row = std.intdiv(index, COLOR_ATLAS_WIDTH);
  return d.vec4f(
    std.bitcastU32toF32(glyphColorWord(samplePlaces(glyphColorWordUv(column, row, size)))),
    std.bitcastU32toF32(glyphColorWord(samplePlaces(glyphColorWordUv(column + 1, row, size)))),
    std.bitcastU32toF32(glyphColorWord(samplePlaces(glyphColorWordUv(column + 2, row, size)))),
    std.bitcastU32toF32(glyphColorWord(samplePlaces(glyphColorWordUv(column + 3, row, size)))),
  );
}

function withOutlines(fn) {
  return tgpu
    .fn(fn)
    .with(slugHeaderWidthAccessor, d.u32(COLOR_ATLAS_WIDTH))
    .with(slugBandCurveWidthAccessor, d.u32(COLOR_ATLAS_WIDTH))
    .with(slugHeaderTexelSlot, glyphColorLoadHeader)
    .with(slugBandCurveTexelSlot, glyphColorLoadCurve);
}

function coverOutline(matrix, placed, bandTransform, last, point) {
  'use gpu';
  const coordinate = matrix.xy.mul(point.x).add(matrix.zw.mul(point.y)).add(placed.xy);
  const outline = TypeGpuColorOutline({ matrix, placed, bandTransform, last });
  return colorOutlineCoverage(outline, coordinate, std.fwidth(coordinate), last.w > 0.5);
}

function paintGlyph(bounds, program, text, point, picturesSize) {
  'use gpu';
  // A picture's place is known once it is decoded, so it is read here. Other glyphs have none.
  let place = d.vec4f(0);
  if ((d.i32(program.z) & PROGRAM_IMAGE) !== 0) {
    place = glyphColorPlace(d.i32(program.w + 0.5));
  }
  const row = TypeGpuColorRow({ bounds, program, place: d.vec4f(place) });
  return colorTextEncoded(row, text, point, std.dpdx(point), std.dpdy(point), picturesSize);
}

export const colorVertexFunctions = [
  tgpu.fn([d.vec2f, d.vec2f, d.vec2f, d.f32, d.mat4x4f, d.vec2f], d.vec4f)(slugDilateMatrix).$name('glyphColorDilate'),
];

/** For glyphs of one outline in one color. */
export const colorSingleFunctions = [
  withOutlines(tgpu.fn([d.vec4f, d.vec4f, d.vec4f, d.vec4f, d.vec2f], d.f32)(coverOutline)).$name('glyphColorCoverage'),
];

/** For glyphs of every kind. */
export const colorCompleteFunctions = [
  withOutlines(
    tgpu
      .fn(
        [d.vec4f, d.vec4f, d.vec4f, d.vec2f, d.vec2f],
        d.vec4f,
      )(paintGlyph)
      .with(colorTableTexelSlot, glyphColorLoadTable)
      .with(colorTileSlot, (uv, page, dx, dy) => {
        'use gpu';
        return samplePictures(uv, page, dx, dy);
      }),
  ).$name('glyphColorText'),
];
