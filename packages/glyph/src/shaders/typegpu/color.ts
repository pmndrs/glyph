/**
 * Color glyphs in TypeGPU: the maths of `shaders/tsl/color.ts`, without a host. A host fills
 * {@link colorTableTexelSlot} with the font's table, and the slots of `slug-texture` with its headers and curves.
 */
import tgpu, { d, std, type TgpuFn, type TgpuSlot } from 'typegpu';

import {
  COVER_ALL,
  COVER_EVEN_ODD,
  MAX_DEPTH,
  OPERATION_TEXELS,
  PROGRAM_CLIP_BOX,
  PROGRAM_IMAGE,
  PROGRAM_LAYERED,
  PROGRAM_SINGLE,
} from '../../color/atlas.js';
import { TILE_SIZE, TILE_TOP_LEVEL } from '../../color/glyph-table.js';
import { COMMAND_FILL, COMMAND_POP } from '../../color/record.js';
import { BAND_OFFSET_BITS } from '../../shape/encode.js';
import { PAINT_SOLID, PAINT_SOLID_HEAD } from '../../shape/paint.js';
import { paintTexelSlot, textGradientColor } from './paint.js';
import { SlugShaderGlyph, slugRenderAtFootprint } from './slug/slug-render.js';
import { slugCurveCountSlot, slugReferenceOffsetSlot, slugUnpackHalvesSlot } from './slug/slug-texture.js';

export { paintTexelSlot as colorTableTexelSlot } from './paint.js';

const REFERENCE_MASK = 2 ** BAND_OFFSET_BITS - 1;

/** One glyph's program, from its row of the font's table of glyphs. */
export const TypeGpuColorGlyph: d.WgslStruct<{
  address: d.I32;
  count: d.I32;
  flags: d.I32;
  bounds: d.Vec4f;
  text: d.Vec3f;
}> = /* @__PURE__ */ d.struct({
  address: d.i32,
  count: d.i32,
  flags: d.i32,
  /** `xMin, yMin, xMax, yMax` in font units. */
  bounds: d.vec4f,
  /** The text's own color, sRGB-encoded. */
  text: d.vec3f,
});
export type TypeGpuColorGlyph = d.InferGPU<typeof TypeGpuColorGlyph>;

function texelAt(index: /* i32 */ number): d.v4f {
  'use gpu';
  return paintTexelSlot.$(index);
}

function turned(matrix: d.v4f, vector: d.v2f): d.v2f {
  'use gpu';
  return matrix.xy.mul(vector.x).add(matrix.zw.mul(vector.y));
}

const unpackHalves = /* @__PURE__ */ tgpu.fn(
  [d.u32],
  d.vec2f,
)((word) =>
  // Written out, as TypeGPU has no GLSL name for `unpack2x16unorm`.
  d.vec2f(d.f32(word & d.u32(0xffff)), d.f32(word >>> d.u32(16))).div(65535),
);
const referenceOffset = /* @__PURE__ */ tgpu.fn([d.u32], d.u32)((header) => header & d.u32(REFERENCE_MASK));
const curveCount = /* @__PURE__ */ tgpu.fn([d.u32], d.u32)((header) => header >>> d.u32(BAND_OFFSET_BITS));

/** The matrix and offset of an operation from the glyph's plane to its outline's em square, then where that outline is. */
export const TypeGpuColorOutline: d.WgslStruct<{
  matrix: d.Vec4f;
  placed: d.Vec4f;
  bandTransform: d.Vec4f;
  last: d.Vec4f;
}> = /* @__PURE__ */ d.struct({ matrix: d.vec4f, placed: d.vec4f, bandTransform: d.vec4f, last: d.vec4f });
export type TypeGpuColorOutline = d.InferGPU<typeof TypeGpuColorOutline>;

function outlineAt(operation: /* i32 */ number): TypeGpuColorOutline {
  'use gpu';
  return TypeGpuColorOutline({
    matrix: texelAt(operation + 2),
    placed: texelAt(operation + 3),
    bandTransform: texelAt(operation + 4),
    last: texelAt(operation + 5),
  });
}

/** Where a point of the glyph's plane lies in the outline's em square. */
function outlinePoint(outline: TypeGpuColorOutline, point: d.v2f): d.v2f {
  'use gpu';
  return turned(outline.matrix, point).add(outline.placed.xy);
}

/** How much of a pixel an outline covers. */
function outlineCoverage(
  outline: TypeGpuColorOutline,
  coordinate: d.v2f,
  emsPerPixel: d.v2f,
  evenOdd: boolean,
): number {
  'use gpu';
  const glyph = SlugShaderGlyph({
    curveBaseTexel: d.u32(0),
    horizontalHeaderBase: d.u32(outline.placed.z),
    verticalHeaderBase: d.u32(outline.placed.w),
    referenceBase: d.u32(outline.last.x),
    horizontalBandCount: d.u32(outline.last.y),
    verticalBandCount: d.u32(outline.last.z),
    bandTransform: outline.bandTransform,
  });
  return slugRenderAtFootprint(glyph, coordinate, emsPerPixel, evenOdd);
}

/** The color of a paint of either kind, sRGB-encoded and multiplied by its alpha. */
function paintColor(address: /* i32 */ number, point: d.v2f, text: d.v3f): d.v4f {
  'use gpu';
  const head = texelAt(address);
  if ((d.i32(head.x) & 3) === PAINT_SOLID) {
    const color = texelAt(address + PAINT_SOLID_HEAD);
    return d.vec4f(color.xyz.add(text.mul(head.y)), color.w);
  }
  return textGradientColor(address, point, text);
}

/**
 * Runs a glyph's program at one point and returns its color, sRGB-encoded and multiplied by its alpha. `dx` and `dy` are
 * how the point changes from pixel to pixel, so any control flow will do.
 */
function colorProgram(glyph: TypeGpuColorGlyph, point: d.v2f, dx: d.v2f, dy: d.v2f): d.v4f {
  'use gpu';
  // Coverage fades out within half a pixel along each axis of the outline, however that axis is turned.
  const fringe = std.abs(dx).add(std.abs(dy));
  const layered = (glyph.flags & PROGRAM_LAYERED) !== 0;
  let layer = d.vec4f(0);
  const below = d.arrayOf(d.vec4f, MAX_DEPTH)();
  const shares = d.arrayOf(d.f32, MAX_DEPTH)();
  let depth = d.i32(0);
  let next = d.i32(0);
  while (next < glyph.count) {
    const at = glyph.address + next * OPERATION_TEXELS;
    next += 1;
    const box = texelAt(at);
    const head = texelAt(at + 1);
    const apart = std.max(box.xy.sub(point), point.sub(box.zw)).sub(fringe);
    if (std.max(apart.x, apart.y) > 0) {
      if (layered) {
        next = std.max(next, d.i32(head.z));
      }
      continue;
    }
    const code = d.i32(head.x);
    if (code === COMMAND_POP) {
      depth -= 1;
      layer = composite(layer.mul(shares[depth]!), d.vec4f(below[depth]!), d.i32(head.y));
      continue;
    }
    let covered = d.f32(1);
    if (head.w !== COVER_ALL) {
      const outline = outlineAt(at);
      const emsPerPixel = std.abs(turned(outline.matrix, dx)).add(std.abs(turned(outline.matrix, dy)));
      covered = outlineCoverage(outline, outlinePoint(outline, point), emsPerPixel, head.w === COVER_EVEN_ODD);
    }
    if (covered <= 0) {
      next = std.max(next, d.i32(head.z));
      continue;
    }
    if (code === COMMAND_FILL) {
      const source = paintColor(d.i32(head.y), point, glyph.text).mul(covered);
      if (layered) {
        layer = source.add(layer.mul(1 - source.w));
      } else {
        layer = layer.add(source.mul(1 - layer.w));
        if (layer.w > 0.999) {
          break;
        }
      }
    } else {
      below[depth] = d.vec4f(layer);
      shares[depth] = covered;
      depth += 1;
      layer = d.vec4f(0);
    }
  }
  if ((glyph.flags & PROGRAM_CLIP_BOX) !== 0) {
    const inside = std.min(point.sub(glyph.bounds.xy), glyph.bounds.zw.sub(point)).div(std.max(fringe, d.vec2f(1e-12)));
    const share = std.saturate(inside.add(0.5));
    layer = layer.mul(share.x * share.y);
  }
  return d.vec4f(layer);
}

/** {@link colorProgram} with the packing of a font's table. A host still fills its textures' slots. */
export const colorGlyph: TgpuFn<
  (glyph: typeof TypeGpuColorGlyph, point: d.Vec2f, dx: d.Vec2f, dy: d.Vec2f) => d.Vec4f
> = /* @__PURE__ */ tgpu
  .fn(
    [TypeGpuColorGlyph, d.vec2f, d.vec2f, d.vec2f],
    d.vec4f,
  )(colorProgram)
  .with(slugUnpackHalvesSlot, unpackHalves)
  .with(slugReferenceOffsetSlot, referenceOffset)
  .with(slugCurveCountSlot, curveCount);

/** The coverage of a glyph of one outline, at a point of that outline's em square. */
export const colorOutlineCoverage: TgpuFn<
  (outline: typeof TypeGpuColorOutline, coordinate: d.Vec2f, emsPerPixel: d.Vec2f, evenOdd: d.Bool) => d.F32
> = /* @__PURE__ */ tgpu
  .fn(
    [TypeGpuColorOutline, d.vec2f, d.vec2f, d.bool],
    d.f32,
  )(outlineCoverage)
  .with(slugUnpackHalvesSlot, unpackHalves)
  .with(slugReferenceOffsetSlot, referenceOffset)
  .with(slugCurveCountSlot, curveCount);

/** Red, green and blue of a color multiplied by its alpha, as they are without it. */
function straight(color: d.v4f): d.v3f {
  'use gpu';
  return color.xyz.div(std.max(color.w, 1e-6));
}

function luminosity(color: d.v3f): number {
  'use gpu';
  return std.dot(color, d.vec3f(0.3, 0.59, 0.11));
}

function least(color: d.v3f): number {
  'use gpu';
  return std.min(color.x, std.min(color.y, color.z));
}

function most(color: d.v3f): number {
  'use gpu';
  return std.max(color.x, std.max(color.y, color.z));
}

function saturation(color: d.v3f): number {
  'use gpu';
  return most(color) - least(color);
}

/** W3C Compositing 1, section 13, whose modes `COLR` numbers. Both colors are multiplied by their alpha. */
function composite(source: d.v4f, backdrop: d.v4f, mode: /* i32 */ number): d.v4f {
  'use gpu';
  if (mode === 12) return std.min(source.add(backdrop), d.vec4f(1));
  if (mode < 12) {
    const weight = compositeWeight(source.w, backdrop.w, mode);
    return source.mul(weight.x).add(backdrop.mul(weight.y));
  }
  const both = blend(straight(source), straight(backdrop), mode).mul(source.w * backdrop.w);
  const color = source.xyz
    .mul(1 - backdrop.w)
    .add(backdrop.xyz.mul(1 - source.w))
    .add(both);
  return d.vec4f(color, source.w + backdrop.w * (1 - source.w));
}

/** How much of the source and of the backdrop stays, for each mode that only weighs them. */
function compositeWeight(s: /* f32 */ number, b: /* f32 */ number, mode: /* i32 */ number): d.v2f {
  'use gpu';
  if (mode === 1) return d.vec2f(1, 0);
  if (mode === 2) return d.vec2f(0, 1);
  if (mode === 3) return d.vec2f(1, 1 - s);
  if (mode === 4) return d.vec2f(1 - b, 1);
  if (mode === 5) return d.vec2f(b, 0);
  if (mode === 6) return d.vec2f(0, s);
  if (mode === 7) return d.vec2f(1 - b, 0);
  if (mode === 8) return d.vec2f(0, 1 - s);
  if (mode === 9) return d.vec2f(b, 1 - s);
  if (mode === 10) return d.vec2f(1 - b, s);
  if (mode === 11) return d.vec2f(1 - b, 1 - s);
  return d.vec2f(0);
}

/** Per channel, `from` where the value has reached the edge and `before` where it has not. */
function past(edge: /* f32 */ number, value: d.v3f, before: d.v3f, from: d.v3f): d.v3f {
  'use gpu';
  return std.mix(before, from, std.step(d.vec3f(edge), value));
}

function screen(x: d.v3f, y: d.v3f): d.v3f {
  'use gpu';
  return x.add(y).sub(x.mul(y));
}

function hardLight(x: d.v3f, y: d.v3f): d.v3f {
  'use gpu';
  return past(0.5, x, y.mul(x).mul(2), screen(y, x.mul(2).sub(1)));
}

function softLight(s: d.v3f, b: d.v3f): d.v3f {
  'use gpu';
  const one = d.vec3f(1);
  const curve = past(0.25, b, b.mul(16).sub(12).mul(b).add(4).mul(b), std.sqrt(b));
  const darker = b.sub(one.sub(s.mul(2)).mul(b).mul(one.sub(b)));
  return past(0.5, s, darker, b.add(s.mul(2).sub(1).mul(curve.sub(b))));
}

function withLuminosity(color: d.v3f, light: /* f32 */ number): d.v3f {
  'use gpu';
  let moved = color.add(light - luminosity(color));
  const l = luminosity(moved);
  const low = least(moved);
  const high = most(moved);
  if (low < 0) {
    moved = moved
      .sub(l)
      .mul(l / std.max(l - low, 1e-6))
      .add(l);
  }
  if (high > 1) {
    moved = moved
      .sub(l)
      .mul((1 - l) / std.max(high - l, 1e-6))
      .add(l);
  }
  return d.vec3f(moved);
}

function withSaturation(color: d.v3f, amount: /* f32 */ number): d.v3f {
  'use gpu';
  return color.sub(least(color)).mul(amount / std.max(saturation(color), 1e-6));
}

/** What each mode from 13 on makes of a source color over a backdrop color, neither multiplied by an alpha. */
function blend(s: d.v3f, b: d.v3f, mode: /* i32 */ number): d.v3f {
  'use gpu';
  const one = d.vec3f(1);
  const little = d.vec3f(1e-6);
  if (mode === 13) return screen(b, s);
  if (mode === 14) return hardLight(b, s);
  if (mode === 15) return std.min(s, b);
  if (mode === 16) return std.max(s, b);
  if (mode === 17) return past(1e-6, b, d.vec3f(0), std.min(b.div(std.max(one.sub(s), little)), one));
  if (mode === 18) return past(1, b, one.sub(std.min(one.sub(b).div(std.max(s, little)), one)), one);
  if (mode === 19) return hardLight(s, b);
  if (mode === 20) return softLight(s, b);
  if (mode === 21) return std.abs(b.sub(s));
  if (mode === 22) return b.add(s).sub(b.mul(s).mul(2));
  if (mode === 23) return b.mul(s);
  if (mode === 24) return withLuminosity(withSaturation(s, saturation(b)), luminosity(b));
  if (mode === 25) return withLuminosity(withSaturation(b, saturation(s)), luminosity(b));
  if (mode === 26) return withLuminosity(s, luminosity(b));
  if (mode === 27) return withLuminosity(b, luminosity(s));
  return d.vec3f(b);
}

/** What a vertex stage reads of one glyph: its row of the font's table of glyphs, and where its tile is. */
export const TypeGpuColorRow: d.WgslStruct<{ bounds: d.Vec4f; program: d.Vec4f; place: d.Vec4f }> =
  /* @__PURE__ */ d.struct({
    bounds: d.vec4f,
    /** `[address, count, flags, unitsPerEm]` */
    program: d.vec4f,
    /** The tile's content corner in texels, texels per font unit, and its page plus 1 once it is drawn. */
    place: d.vec4f,
  });

/** The outline and the color of a glyph that has one of each, for {@link colorOutlineCoverage}. */
export const TypeGpuColorSingle: d.WgslStruct<{
  outline: typeof TypeGpuColorOutline;
  /** Straight and linear. */
  ink: d.Vec4f;
  /** 1 when the outline fills by the even-odd rule. */
  evenOdd: d.F32;
}> = /* @__PURE__ */ d.struct({ outline: TypeGpuColorOutline, ink: d.vec4f, evenOdd: d.f32 });

/** Reads what {@link TypeGpuColorSingle} holds; `text` is the text's own linear color, with its opacity. */
export function colorSingle(address: /* i32 */ number, text: d.v4f): d.InferGPU<typeof TypeGpuColorSingle> {
  'use gpu';
  const head = texelAt(address + 1);
  const color = paintColor(d.i32(head.y), d.vec2f(0), encodeSrgb(text.xyz));
  return TypeGpuColorSingle({
    outline: outlineAt(address),
    ink: d.vec4f(decodeSrgb(straight(color)), color.w * text.w),
    evenOdd: std.select(d.f32(0), d.f32(1), head.w === COVER_EVEN_ODD),
  });
}

export function colorOutlinePoint(outline: TypeGpuColorOutline, point: d.v2f): d.v2f {
  'use gpu';
  return outlinePoint(outline, point);
}

export function isColorSingle(program: d.v4f): boolean {
  'use gpu';
  return (d.i32(program.z) & PROGRAM_SINGLE) !== 0;
}

/** Samples a page of tiles with explicit derivatives. */
export const colorTileSlot: TgpuSlot<(uv: d.v2f, page: number, dx: d.v2f, dy: d.v2f) => d.v4f> =
  /* @__PURE__ */ tgpu.slot<(uv: d.v2f, page: number, dx: d.v2f, dy: d.v2f) => d.v4f>();

/**
 * The straight linear color of any glyph inside text: its tile, or its layers themselves where a pixel is smaller than a
 * texel of the tile, blending from one to the other over half a mipmap level.
 */
export function colorTextFragment(
  row: d.InferGPU<typeof TypeGpuColorRow>,
  text: d.v4f,
  point: d.v2f,
  dx: d.v2f,
  dy: d.v2f,
  tilesSize: d.v2f,
): d.v4f {
  'use gpu';
  const color = colorTextEncoded(row, d.vec4f(encodeSrgb(text.xyz), text.w), point, dx, dy, tilesSize);
  return d.vec4f(decodeSrgb(color.xyz), color.w);
}

/** {@link colorTextFragment} with the text's color and the result still encoded, for a host with its own encoding. */
export function colorTextEncoded(
  row: d.InferGPU<typeof TypeGpuColorRow>,
  text: d.v4f,
  point: d.v2f,
  dx: d.v2f,
  dy: d.v2f,
  tilesSize: d.v2f,
): d.v4f {
  'use gpu';
  const place = row.place;
  const flags = d.i32(row.program.z);
  let direct = d.f32(1);
  let layer = d.vec4f(0);
  if ((flags & PROGRAM_SINGLE) === 0) {
    const across = dx.mul(place.z);
    const down = dy.mul(place.z);
    const reach = std.max(std.length(across), std.length(down));
    const finer = std.max(std.min(std.length(across), std.length(down)), 1e-6);
    if ((flags & PROGRAM_IMAGE) !== 0) {
      // A picture has no layers to run.
      direct = 0;
    } else if (place.w > 0) {
      direct = std.saturate(std.log2(finer) * -2);
    }
    if (place.w > 0 && direct < 1) {
      // Levels past the last whose cells stay apart would mix neighbours, so a pixel never spans more than its texel.
      const shrink = std.min(1, 2 ** TILE_TOP_LEVEL / std.max(reach, 1e-6));
      const margin = std.max(reach * shrink * 0.5, 0.5);
      const cell = std.floor(place.xy.div(TILE_SIZE)).mul(TILE_SIZE);
      const texel = place.xy.add(d.vec2f(point.x - row.bounds.x, row.bounds.w - point.y).mul(place.z));
      const uv = std.clamp(texel, cell.add(margin), cell.add(TILE_SIZE - margin)).div(tilesSize);
      const step = d.vec2f(shrink, -shrink).div(tilesSize);
      layer = colorTileSlot.$(uv, d.i32(place.w - 0.5), across.mul(step), down.mul(step));
    }
  }
  if (direct > 0) {
    const glyph = TypeGpuColorGlyph({
      address: d.i32(row.program.x),
      count: d.i32(row.program.y),
      flags,
      bounds: row.bounds,
      text: text.xyz,
    });
    layer = std.mix(layer, colorGlyph(glyph, point, dx, dy), direct);
  }
  return d.vec4f(straight(layer), layer.w * text.w);
}

function encodeSrgb(linear: d.v3f): d.v3f {
  'use gpu';
  const value = std.max(linear, d.vec3f(0));
  return past(
    0.0031308,
    value,
    value.mul(12.92),
    std
      .pow(value, d.vec3f(1 / 2.4))
      .mul(1.055)
      .sub(0.055),
  );
}

function decodeSrgb(encoded: d.v3f): d.v3f {
  'use gpu';
  return past(0.04045, encoded, encoded.div(12.92), std.pow(encoded.add(0.055).div(1.055), d.vec3f(2.4)));
}
