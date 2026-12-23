import * as TSL from 'three/tsl';
import type { DataTexture, Node } from 'three/webgpu';

import {
  EXTEND_PAD,
  EXTEND_REFLECT,
  PAINT_CHANNEL_RANGE,
  PAINT_COUNT_SHIFT,
  PAINT_EXTEND_SHIFT,
  PAINT_GRADIENT_HEAD,
  PAINT_LINEAR,
  PAINT_PREMULTIPLIED,
  PAINT_SOLID,
  PAINT_SOLID_HEAD,
  PAINT_SWEEP,
} from '../../shape/paint.js';
import { whileLoop } from './slug/internal/three-compat.js';

export type TslTexelLoad = (index: Node<'int'>) => Node<'vec4'>;

/** Reads texel `index` of a grid `width` texels wide. */
export function gridLoad(texture: DataTexture, width: number): TslTexelLoad {
  return (index) => TSL.textureLoad(texture, TSL.ivec2(index.mod(width), index.div(width))) as unknown as Node<'vec4'>;
}

/** A paint of one color, from its two texels: sRGB-encoded and multiplied by its alpha. */
export const solidColor = (head: Node<'vec4'>, color: Node<'vec4'>, text: Node<'vec3'>): Node<'vec4'> =>
  TSL.vec4(color.rgb.add(text.mul(head.y)), color.a);

/**
 * The sRGB-encoded color of a paint at a point of the plane it was encoded for, multiplied by its alpha. Call
 * inside `TSL.Fn`; it takes no derivatives, so any control flow will do.
 */
export function paintColor(
  load: TslTexelLoad,
  address: Node<'int'>,
  point: Node<'vec2'>,
  text: Node<'vec3'>,
): Node<'vec4'> {
  const head = load(address).toVar('paintHead');
  const bits = TSL.int(head.x).toVar('paintBits');
  const kind = bits.bitAnd(3).toVar('paintKind');
  const extend = bits.shiftRight(PAINT_EXTEND_SHIFT).bitAnd(3);
  const result = TSL.vec4(0).toVar('paintResult');
  const stopColor = (texel: Node<'vec4'>): Node<'vec4'> => {
    const red = TSL.floor(texel.y.div(PAINT_CHANNEL_RANGE));
    const green = texel.y.sub(red.mul(PAINT_CHANNEL_RANGE));
    const own = TSL.vec3(red.div(PAINT_CHANNEL_RANGE - 1), green.div(PAINT_CHANNEL_RANGE - 1), texel.z);
    return TSL.vec4(TSL.select(texel.y.lessThan(0), text, own), texel.w);
  };
  TSL.If(kind.equal(PAINT_SOLID), () => {
    result.assign(solidColor(head, load(address.add(PAINT_SOLID_HEAD)), text));
  }).Else(() => {
    const matrix = load(address.add(1)).toVar('paintMatrix');
    const offsets = load(address.add(2)).toVar('paintOffsets');
    const local = matrix.xy.mul(point.x).add(matrix.zw.mul(point.y)).add(offsets.xy).toVar('paintLocal');
    const t = local.x.toVar('paintT');
    const painted = TSL.bool(true).toVar('paintPainted');
    TSL.If(kind.equal(PAINT_SWEEP), () => {
      const angle = TSL.fract(TSL.atan(local.y, local.x).div(2 * Math.PI));
      t.assign(angle.sub(offsets.z).mul(offsets.w));
    }).ElseIf(kind.notEqual(PAINT_LINEAR), () => {
      const circles = load(address.add(3)).toVar('paintCircles');
      const [start, growth] = [circles.z, circles.w];
      // The circles through the point satisfy a t² - 2 b t + c = 0.
      const a = TSL.dot(circles.xy, circles.xy).sub(growth.mul(growth)).toVar('paintA');
      const b = TSL.dot(local, circles.xy).add(start.mul(growth)).toVar('paintB');
      const c = TSL.dot(local, local).sub(start.mul(start)).toVar('paintC');
      const exists = (root: Node<'float'>) => start.add(growth.mul(root)).greaterThanEqual(0);
      TSL.If(TSL.abs(a).lessThan(1e-6), () => {
        t.assign(c.div(b.mul(2)));
        painted.assign(b.notEqual(0).and(exists(t)));
      }).Else(() => {
        const square = b.mul(b).sub(a.mul(c)).toVar('paintSquare');
        const root = TSL.sqrt(TSL.max(square, 0)).div(TSL.abs(a)).toVar('paintRoot');
        const middle = b.div(a).toVar('paintMiddle');
        t.assign(middle.add(root));
        TSL.If(exists(t).not(), () => {
          t.assign(middle.sub(root));
        });
        painted.assign(square.greaterThanEqual(0).and(exists(t)));
      });
    });
    TSL.If(painted, () => {
      t.assign(t.sub(head.y).mul(head.z));
      TSL.If(extend.equal(EXTEND_PAD), () => {
        t.assign(TSL.clamp(t, 0, 1));
      })
        .ElseIf(extend.equal(EXTEND_REFLECT), () => {
          t.assign(TSL.float(1).sub(TSL.abs(TSL.fract(t.mul(0.5)).mul(2).sub(1))));
        })
        .Else(() => {
          t.assign(TSL.fract(t));
        });
      const count = bits.shiftRight(PAINT_COUNT_SHIFT);
      const firstStop = address.add(PAINT_GRADIENT_HEAD);
      const before = load(firstStop).toVar('paintBefore');
      const after = before.toVar('paintAfter');
      const stop = TSL.int(1).toVar('paintStop');
      whileLoop(stop.lessThan(count), () => {
        after.assign(load(firstStop.add(stop)));
        TSL.If(after.x.greaterThan(t), () => {
          TSL.Break();
        });
        before.assign(after);
        stop.addAssign(1);
      });
      const share = TSL.clamp(t.sub(before.x).div(TSL.max(after.x.sub(before.x), 1e-9)), 0, 1).toVar('paintShare');
      const from = stopColor(before).toVar('paintFrom');
      const to = stopColor(after).toVar('paintTo');
      TSL.If(bits.bitAnd(PAINT_PREMULTIPLIED).notEqual(0), () => {
        from.assign(TSL.vec4(from.rgb.mul(from.a), from.a));
        to.assign(TSL.vec4(to.rgb.mul(to.a), to.a));
        result.assign(TSL.mix(from, to, share));
      }).Else(() => {
        const mixed = TSL.mix(from, to, share).toVar('paintMixed');
        result.assign(TSL.vec4(mixed.rgb.mul(mixed.a), mixed.a));
      });
    });
  });
  return result;
}
