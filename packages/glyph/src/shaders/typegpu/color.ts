/**
 * Color glyphs in TypeGPU: the maths of `shaders/tsl/color.ts`, without a host. A host fills
 * {@link colorTableTexelSlot} with the font's table, and the slots of `slug-texture` with its headers and curves.
 */
import tgpu, { d, std, type TgpuFn } from 'typegpu';

import {
  COVER_ALL,
  COVER_EVEN_ODD,
  MAX_DEPTH,
  OPERATION_TEXELS,
  PROGRAM_CLIP_BOX,
  PROGRAM_LAYERED,
} from '../../color/atlas.js';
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

const unpackHalves = /* @__PURE__ */ tgpu.fn([d.u32], d.vec2f)((word) => std.unpack2x16unorm(word));
const referenceOffset = /* @__PURE__ */ tgpu.fn([d.u32], d.u32)((header) => header & d.u32(REFERENCE_MASK));
const curveCount = /* @__PURE__ */ tgpu.fn([d.u32], d.u32)((header) => header >>> d.u32(BAND_OFFSET_BITS));

/** How much of a pixel the outline of the operation at `at` covers. */
function outlineCoverage(at: /* i32 */ number, point: d.v2f, dx: d.v2f, dy: d.v2f, evenOdd: boolean): number {
  'use gpu';
  const matrix = texelAt(at + 2);
  const placed = texelAt(at + 3);
  const bandTransform = texelAt(at + 4);
  const last = texelAt(at + 5);
  const glyph = SlugShaderGlyph({
    curveBaseTexel: d.u32(0),
    horizontalHeaderBase: d.u32(placed.z),
    verticalHeaderBase: d.u32(placed.w),
    referenceBase: d.u32(last.x),
    horizontalBandCount: d.u32(last.y),
    verticalBandCount: d.u32(last.z),
    bandTransform: d.vec4f(bandTransform),
  });
  const coordinate = turned(matrix, point).add(placed.xy);
  const emsPerPixel = std.abs(turned(matrix, dx)).add(std.abs(turned(matrix, dy)));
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
      covered = outlineCoverage(at, point, dx, dy, head.w === COVER_EVEN_ODD);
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
