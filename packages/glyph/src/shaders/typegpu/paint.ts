/** Gradients in TypeGPU: the maths of `shaders/tsl/paint.ts`, reading the texels `src/shape/paint.ts` writes. */
import tgpu, { d, std, type TgpuSlot } from 'typegpu';

import {
  EXTEND_PAD,
  EXTEND_REFLECT,
  PAINT_CHANNEL_RANGE,
  PAINT_COUNT_SHIFT,
  PAINT_EXTEND_SHIFT,
  PAINT_GRADIENT_HEAD,
  PAINT_LINEAR,
  PAINT_PREMULTIPLIED,
  PAINT_SWEEP,
} from '../../shape/paint.js';

/** Reads one texel of the paint table. */
export const paintTexelSlot: TgpuSlot<(index: number) => d.v4f> = /* @__PURE__ */ tgpu.slot<(index: number) => d.v4f>();

const PAINT_TURN = 2 * Math.PI;

function paintTexel(index: /* i32 */ number): d.v4f {
  'use gpu';
  return paintTexelSlot.$(index);
}

function stopColor(texel: d.v4f, text: d.v3f): d.v4f {
  'use gpu';
  const red = std.floor(texel.y / PAINT_CHANNEL_RANGE);
  const green = texel.y - red * PAINT_CHANNEL_RANGE;
  const own = d.vec3f(red / (PAINT_CHANNEL_RANGE - 1), green / (PAINT_CHANNEL_RANGE - 1), texel.z);
  return d.vec4f(std.select(own, text, texel.y < 0), texel.w);
}

/** The angle of a point about the origin in turns. By `atan`, since TypeGPU writes no `atan2` in GLSL. */
function turnsTo(point: d.v2f): number {
  'use gpu';
  if (std.abs(point.x) < std.abs(point.y)) {
    return std.select(d.f32(-0.25), d.f32(0.25), point.y > 0) - std.atan(point.x / point.y) / PAINT_TURN;
  }
  if (point.x === 0) return d.f32(0);
  return std.select(d.f32(0), d.f32(0.5), point.x < 0) + std.atan(point.y / point.x) / PAINT_TURN;
}

/** How far along a radial gradient a point lies, and 1, or 0 where no circle passes through it. */
function radialPosition(local: d.v2f, circles: d.v4f): d.v2f {
  'use gpu';
  const start = circles.z;
  const growth = circles.w;
  // The circles through the point satisfy a t² - 2 b t + c = 0.
  const a = std.dot(circles.xy, circles.xy) - growth * growth;
  const b = std.dot(local, circles.xy) + start * growth;
  const c = std.dot(local, local) - start * start;
  if (std.abs(a) < 1e-6) {
    if (b === 0) return d.vec2f(0);
    const only = c / (b * 2);
    return d.vec2f(only, std.select(d.f32(0), d.f32(1), start + growth * only >= 0));
  }
  const square = b * b - a * c;
  if (square < 0) return d.vec2f(0);
  const root = std.sqrt(square) / std.abs(a);
  const outer = b / a + root;
  if (start + growth * outer >= 0) return d.vec2f(outer, 1);
  const inner = b / a - root;
  return d.vec2f(inner, std.select(d.f32(0), d.f32(1), start + growth * inner >= 0));
}

/** The color of a gradient without stops of the text's color, as {@link textGradientColor} has it. */
export function gradientColor(address: /* i32 */ number, point: d.v2f): d.v4f {
  'use gpu';
  return textGradientColor(address, point, d.vec3f(0));
}

/**
 * The color of a gradient at a point of the plane it was encoded for, where some stops may be of the text's color:
 * sRGB-encoded and multiplied by its alpha. Takes no derivatives, so any control flow will do.
 * @note Uses {@link paintTexelSlot}.
 */
export function textGradientColor(address: /* i32 */ number, point: d.v2f, text: d.v3f): d.v4f {
  'use gpu';
  const head = paintTexel(address);
  const matrix = paintTexel(address + 1);
  const offsets = paintTexel(address + 2);
  const bits = d.u32(head.x);
  const kind = bits & d.u32(3);
  const extend = (bits >>> d.u32(PAINT_EXTEND_SHIFT)) & d.u32(3);
  const count = d.i32(bits >>> d.u32(PAINT_COUNT_SHIFT));
  const local = matrix.xy.mul(point.x).add(matrix.zw.mul(point.y)).add(offsets.xy);
  let t = local.x;
  if (kind === d.u32(PAINT_SWEEP)) {
    t = (std.fract(turnsTo(local)) - offsets.z) * offsets.w;
  } else if (kind !== d.u32(PAINT_LINEAR)) {
    const placed = radialPosition(local, paintTexel(address + 3));
    if (placed.y === 0) return d.vec4f(0);
    t = placed.x;
  }
  t = (t - head.y) * head.z;
  if (extend === d.u32(EXTEND_PAD)) {
    t = std.clamp(t, 0, 1);
  } else if (extend === d.u32(EXTEND_REFLECT)) {
    t = 1 - std.abs(std.fract(t * 0.5) * 2 - 1);
  } else {
    t = std.fract(t);
  }
  const firstStop = address + PAINT_GRADIENT_HEAD;
  let before = paintTexel(firstStop);
  let after = d.vec4f(before);
  for (let stop = 1; stop < count; stop++) {
    after = paintTexel(firstStop + stop);
    if (after.x > t) {
      break;
    }
    before = d.vec4f(after);
  }
  const share = std.clamp((t - before.x) / std.max(after.x - before.x, 1e-9), 0, 1);
  const from = stopColor(before, text);
  const to = stopColor(after, text);
  if ((bits & d.u32(PAINT_PREMULTIPLIED)) !== d.u32(0)) {
    return std.mix(d.vec4f(from.xyz.mul(from.w), from.w), d.vec4f(to.xyz.mul(to.w), to.w), share);
  }
  const mixed = std.mix(from, to, share);
  return d.vec4f(mixed.xyz.mul(mixed.w), mixed.w);
}

/**
 * A shape's paint at a point in path units: its color, or that of the gradient at the address held in place of red. The
 * color is sRGB-encoded where it comes from a gradient, and not multiplied by alpha either way; `w` is its alpha.
 * @note Uses {@link paintTexelSlot}.
 */
export function shapeGradientColor(paint: d.v4f, point: d.v2f): d.v4f {
  'use gpu';
  const color = gradientColor(d.i32(paint.x + 0.5), point);
  return d.vec4f(color.xyz.div(std.max(color.w, 1e-6)), color.w * paint.w);
}
