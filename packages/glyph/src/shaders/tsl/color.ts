import * as TSL from 'three/tsl';
import type { DataTexture, Node } from 'three/webgpu';

import {
  COLOR_ATLAS_WIDTH,
  COVER_ALL,
  COVER_EVEN_ODD,
  MAX_DEPTH,
  OPERATION_TEXELS,
  PROGRAM_CLIP_BOX,
  PROGRAM_LAYERED,
} from '../../color/atlas.js';
import { COMMAND_FILL, COMMAND_POP } from '../../color/record.js';
import { BAND_OFFSET_BITS } from '../../shape/encode.js';
import { PAINT_SOLID_HEAD } from '../../shape/paint.js';
import { gridLoad, paintColor, solidColor } from './paint.js';
import { whileLoop } from './slug/internal/three-compat.js';
import { slugRender } from './slug/slug-render.js';

/** The grids of a font instance's `ColorAtlas`, all read with `textureLoad`. */
export interface TslColorResources {
  readonly table: DataTexture;
  readonly headers: DataTexture;
  readonly curves: DataTexture;
}

/** One glyph's program, the same at every corner of its quad. */
export interface TslColorGlyph {
  readonly address: Node<'int'>;
  readonly count: Node<'int'>;
  readonly flags: Node<'int'>;
  /** `xMin, yMin, xMax, yMax` in font units. */
  readonly bounds: Node<'vec4'>;
  /** The text's own color, sRGB-encoded. */
  readonly text: Node<'vec3'>;
}

/** The only layer of a glyph that has one outline in one color, read before the shader runs for each pixel. */
export interface TslColorLayer {
  /** Whether the glyph is such a glyph; otherwise the rest is not used. */
  readonly known: Node<'bool'>;
  /** The operation's texels after its box. */
  readonly operation: readonly Node<'vec4'>[];
  /** The two texels of its paint. */
  readonly paint: readonly [Node<'vec4'>, Node<'vec4'>];
}

export interface TslColorGlyphOptions {
  /** False makes the shader smaller. It then draws only programs without `PROGRAM_LAYERED`. */
  readonly layers?: boolean;
  /** False makes the shader smaller. It then draws only programs without `PROGRAM_GRADIENTS`. */
  readonly gradients?: boolean;
  /** How the point changes from pixel to pixel. Give it to call this inside control flow. */
  readonly footprint?: readonly [Node<'vec2'>, Node<'vec2'>];
  readonly only?: TslColorLayer;
}

/** Runs a glyph's program at one point and returns its color, sRGB-encoded and multiplied by its alpha. Call inside `TSL.Fn`. */
export function colorGlyph(
  glyph: TslColorGlyph,
  coordinate: Node<'vec2'>,
  resources: TslColorResources,
  {
    layers = true,
    gradients = true,
    footprint = [TSL.dFdx(coordinate), TSL.dFdy(coordinate)],
    only,
  }: TslColorGlyphOptions = {},
): Node<'vec4'> {
  const load = gridLoad(resources.table, COLOR_ATLAS_WIDTH);
  const point = coordinate.toVar('colorPoint');
  const dx = footprint[0].toVar('colorDx');
  const dy = footprint[1].toVar('colorDy');
  // Coverage fades out within half a pixel along each axis of the outline, however that axis is turned.
  const fringe = TSL.abs(dx).add(TSL.abs(dy)).toVar('colorFringe');
  const layered = layers ? glyph.flags.bitAnd(PROGRAM_LAYERED).notEqual(0).toVar('colorLayered') : TSL.bool(false);
  const layer = TSL.vec4(0).toVar('colorLayer');
  const below = layers ? slots<'vec4'>((suffix) => TSL.vec4(0).toVar(`colorBelow${suffix}`)) : undefined;
  const shares = layers ? slots<'float'>((suffix) => TSL.float(0).toVar(`colorShare${suffix}`)) : undefined;
  const depth = TSL.int(0).toVar('colorDepth');
  const next = TSL.int(0).toVar('colorNext');
  whileLoop(next.lessThan(glyph.count), () => {
    const at = glyph.address.add(next.mul(OPERATION_TEXELS)).toVar('colorAt');
    next.addAssign(1);
    const operation = Array.from({ length: OPERATION_TEXELS - 1 }, (_, texel) =>
      (only?.operation[texel] ?? TSL.vec4(0)).toVar(`colorOperation${texel}`),
    );
    const head = operation[0]!;
    const unlessKnown = (run: () => void) => {
      if (only === undefined) run();
      else TSL.If(only.known.not(), run);
    };
    unlessKnown(() => {
      const box = load(at).toVar('colorBox');
      const apart = TSL.max(box.xy.sub(point), point.sub(box.zw)).sub(fringe).toVar('colorApart');
      head.assign(load(at.add(1)));
      TSL.If(TSL.max(apart.x, apart.y).greaterThan(0), () => {
        TSL.If(layered, () => {
          next.assign(later(next, head.z));
        });
        TSL.Continue();
      });
    });
    const code = TSL.int(head.x).toVar('colorCode');
    if (below !== undefined && shares !== undefined) {
      TSL.If(code.equal(COMMAND_POP), () => {
        depth.subAssign(1);
        const source = layer.mul(shares.read(depth)).toVar('colorSource');
        layer.assign(composite(source, below.read(depth), TSL.int(head.y)));
        TSL.Continue();
      });
    }
    const covered = TSL.float(1).toVar('colorCovered');
    TSL.If(head.w.notEqual(COVER_ALL), () => {
      unlessKnown(() => {
        for (const [texel, value] of operation.entries()) if (texel > 0) value.assign(load(at.add(texel + 1)));
      });
      covered.assign(
        outlineCoverage(
          operation,
          outlinePoint(operation, point).toVar('colorEm'),
          TSL.abs(turned(operation, dx)).add(TSL.abs(turned(operation, dy))),
          resources,
        ),
      );
    });
    TSL.If(covered.lessThanEqual(0), () => {
      next.assign(later(next, head.z));
      TSL.Continue();
    });
    TSL.If(code.equal(COMMAND_FILL), () => {
      const paint = TSL.vec4(0).toVar('colorPaint');
      if (only !== undefined) paint.assign(solidColor(...only.paint, glyph.text));
      unlessKnown(() => {
        const address = TSL.int(head.y).toVar('colorPaintAt');
        paint.assign(
          gradients
            ? paintColor(load, address, point, glyph.text)
            : solidColor(load(address), load(address.add(PAINT_SOLID_HEAD)), glyph.text),
        );
      });
      const source = paint.mul(covered).toVar('colorFill');
      const alpha = source.a;
      TSL.If(layered, () => {
        layer.assign(source.add(layer.mul(alpha.oneMinus())));
      }).Else(() => {
        layer.addAssign(source.mul(layer.a.oneMinus()));
        TSL.If(layer.a.greaterThan(0.999), () => {
          TSL.Break();
        });
      });
    }).Else(() => {
      if (below === undefined || shares === undefined) return;
      below.write(depth, layer);
      shares.write(depth, covered);
      depth.addAssign(1);
      layer.assign(TSL.vec4(0));
    });
  });
  TSL.If(glyph.flags.bitAnd(PROGRAM_CLIP_BOX).notEqual(0), () => {
    const inside = TSL.min(point.sub(glyph.bounds.xy), glyph.bounds.zw.sub(point)).div(TSL.max(fringe, 1e-12));
    const share = TSL.saturate(inside.add(0.5));
    layer.mulAssign(share.x.mul(share.y));
  });
  return layer;
}

type Variable<Type extends 'float' | 'vec4'> = Node<Type> & { assign(value: Node<Type>): unknown };

/**
 * An array of {@link MAX_DEPTH} as separate variables. Indexing a real one makes this shader some twenty times slower
 * in WebGL2 on Metal, even for glyphs that never reach the code that does it.
 */
function slots<Type extends 'float' | 'vec4'>(declare: (suffix: string) => Variable<Type>) {
  const variables = Array.from({ length: MAX_DEPTH }, (_, index) => declare(`${index}`));
  const at = (index: Node<'int'>, visit: (variable: Variable<Type>) => void) => {
    let chain: ReturnType<typeof TSL.If> | undefined;
    for (const [slot, variable] of variables.entries()) {
      const run = () => {
        visit(variable);
      };
      chain = chain === undefined ? TSL.If(index.equal(slot), run) : chain.ElseIf(index.equal(slot), run);
    }
  };
  return {
    write: (index: Node<'int'>, value: Node<Type>) => at(index, (variable) => void variable.assign(value)),
    read: (index: Node<'int'>): Node<Type> => {
      const result = declare('Read');
      at(index, (variable) => void result.assign(variable));
      return result;
    },
  };
}

const later = (next: Node<'int'>, after: Node<'float'>): Node<'int'> => TSL.int(TSL.max(TSL.float(next), after));

/** A point of the glyph in the em square of an operation's outline, from the operation's texels after its box. */
export const outlinePoint = (operation: readonly Node<'vec4'>[], point: Node<'vec2'>): Node<'vec2'> =>
  turned(operation, point).add(operation[2]!.xy);

const turned = (operation: readonly Node<'vec4'>[], vector: Node<'vec2'>): Node<'vec2'> =>
  operation[1]!.xy.mul(vector.x).add(operation[1]!.zw.mul(vector.y));

/** How much of a pixel an operation's outline covers at a point of its em square. */
export function outlineCoverage(
  operation: readonly Node<'vec4'>[],
  coordinate: Node<'vec2'>,
  emsPerPixel: Node<'vec2'>,
  resources: TslColorResources,
): Node<'float'> {
  const [head, , placed, bandTransform, last] = operation as [
    Node<'vec4'>,
    Node<'vec4'>,
    Node<'vec4'>,
    Node<'vec4'>,
    Node<'vec4'>,
  ];
  return slugRender(
    {
      headerTexture: resources.headers,
      headerWidth: COLOR_ATLAS_WIDTH,
      bandCurveTexture: resources.curves,
      bandCurveWidth: COLOR_ATLAS_WIDTH,
      packing: {
        point: (word) => TSL.unpackUnorm2x16(word) as unknown as Node<'vec2'>,
        offsetBits: BAND_OFFSET_BITS,
      },
    },
    {
      curveBaseTexel: TSL.uint(0),
      horizontalHeaderBase: TSL.uint(placed.z),
      verticalHeaderBase: TSL.uint(placed.w),
      referenceBase: TSL.uint(last.x),
      horizontalBandCount: TSL.uint(last.y),
      verticalBandCount: TSL.uint(last.z),
      bandTransform,
    },
    coordinate,
    { evenOdd: head.w.equal(COVER_EVEN_ODD), weightBoost: TSL.bool(false), emsPerPixel },
  );
}

/** Red, green and blue of a color multiplied by its alpha, as they are without it. */
const straight = (color: Node<'vec4'>): Node<'vec3'> => color.rgb.div(TSL.max(color.a, 1e-6));
const luminosity = (color: Node<'vec3'>): Node<'float'> => TSL.dot(color, TSL.vec3(0.3, 0.59, 0.11));
const least = (color: Node<'vec3'>): Node<'float'> => TSL.min(color.x, TSL.min(color.y, color.z));
const most = (color: Node<'vec3'>): Node<'float'> => TSL.max(color.x, TSL.max(color.y, color.z));

/** W3C Compositing 1, section 13, whose modes `COLR` numbers. Both colors are multiplied by their alpha. */
function composite(source: Node<'vec4'>, backdrop: Node<'vec4'>, mode: Node<'int'>): Node<'vec4'> {
  const result = TSL.vec4(0).toVar('compositeResult');
  const fraction = (value: number) => TSL.float(value);
  // How much of the source and of the backdrop stays, for each mode that only weighs them.
  const weights = [
    [fraction(0), fraction(0)],
    [fraction(1), fraction(0)],
    [fraction(0), fraction(1)],
    [fraction(1), source.a.oneMinus()],
    [backdrop.a.oneMinus(), fraction(1)],
    [backdrop.a, fraction(0)],
    [fraction(0), source.a],
    [backdrop.a.oneMinus(), fraction(0)],
    [fraction(0), source.a.oneMinus()],
    [backdrop.a, source.a.oneMinus()],
    [backdrop.a.oneMinus(), source.a],
    [backdrop.a.oneMinus(), source.a.oneMinus()],
  ] as const;
  TSL.If(mode.lessThan(weights.length), () => {
    const weight = TSL.vec2(0).toVar('compositeWeight');
    let chain: ReturnType<typeof TSL.If> | undefined;
    for (const [index, [ofSource, ofBackdrop]] of weights.entries()) {
      const set = () => {
        weight.assign(TSL.vec2(ofSource, ofBackdrop));
      };
      chain = chain === undefined ? TSL.If(mode.equal(index), set) : chain.ElseIf(mode.equal(index), set);
    }
    result.assign(source.mul(weight.x).add(backdrop.mul(weight.y)));
  })
    .ElseIf(mode.equal(12), () => {
      result.assign(TSL.min(source.add(backdrop), 1));
    })
    .Else(() => {
      const s = straight(source).toVar('compositeS');
      const b = straight(backdrop).toVar('compositeB');
      const blended = blend(s, b, mode);
      const both = blended.mul(source.a.mul(backdrop.a));
      const color = source.rgb.mul(backdrop.a.oneMinus()).add(backdrop.rgb.mul(source.a.oneMinus())).add(both);
      result.assign(TSL.vec4(color, source.a.add(backdrop.a.mul(source.a.oneMinus()))));
    });
  return result;
}

/** Per channel, `from` where the value has reached the edge and `before` where it has not. */
const past = (edge: number, value: Node<'vec3'>, before: Node<'vec3'>, from: Node<'vec3'>): Node<'vec3'> =>
  TSL.mix(before, from, TSL.step(TSL.vec3(edge), value));

/** What each mode from 13 on makes of a source color over a backdrop color, neither multiplied by an alpha. */
function blend(s: Node<'vec3'>, b: Node<'vec3'>, mode: Node<'int'>): Node<'vec3'> {
  const result = b.toVar('blendResult');
  const screen = (x: Node<'vec3'>, y: Node<'vec3'>) => x.add(y).sub(x.mul(y));
  const hardLight = (x: Node<'vec3'>, y: Node<'vec3'>) => past(0.5, x, y.mul(x).mul(2), screen(y, x.mul(2).sub(1)));
  const dodge = () => past(1e-6, b, TSL.vec3(0), TSL.min(b.div(TSL.max(s.oneMinus(), 1e-6)), 1));
  const burn = () => past(1, b, TSL.min(b.oneMinus().div(TSL.max(s, 1e-6)), 1).oneMinus(), TSL.vec3(1));
  const softLight = () => {
    const curve = past(0.25, b, b.mul(16).sub(12).mul(b).add(4).mul(b), TSL.sqrt(b));
    return past(0.5, s, b.sub(s.mul(2).oneMinus().mul(b).mul(b.oneMinus())), b.add(s.mul(2).sub(1).mul(curve.sub(b))));
  };
  const withLuminosity = (color: Node<'vec3'>, light: Node<'float'>) => {
    const moved = color.add(light.sub(luminosity(color))).toVar();
    const l = luminosity(moved).toVar();
    const low = least(moved).toVar();
    const high = most(moved).toVar();
    TSL.If(low.lessThan(0), () => {
      moved.assign(
        l.add(
          moved
            .sub(l)
            .mul(l)
            .div(TSL.max(l.sub(low), 1e-6)),
        ),
      );
    });
    TSL.If(high.greaterThan(1), () => {
      moved.assign(
        l.add(
          moved
            .sub(l)
            .mul(l.oneMinus())
            .div(TSL.max(high.sub(l), 1e-6)),
        ),
      );
    });
    return moved;
  };
  const withSaturation = (color: Node<'vec3'>, saturation: Node<'float'>) =>
    color
      .sub(least(color))
      .mul(saturation)
      .div(TSL.max(most(color).sub(least(color)), 1e-6)) as Node<'vec3'>;
  const saturation = (color: Node<'vec3'>) => most(color).sub(least(color));
  const modes: readonly (() => Node<'vec3'>)[] = [
    () => screen(b, s),
    () => hardLight(b, s),
    () => TSL.min(s, b),
    () => TSL.max(s, b),
    dodge,
    burn,
    () => hardLight(s, b),
    softLight,
    () => TSL.abs(b.sub(s)),
    () => b.add(s).sub(b.mul(s).mul(2)),
    () => b.mul(s),
    () => withLuminosity(withSaturation(s, saturation(b)), luminosity(b)),
    () => withLuminosity(withSaturation(b, saturation(s)), luminosity(b)),
    () => withLuminosity(s, luminosity(b)),
    () => withLuminosity(b, luminosity(s)),
  ];
  let chain: ReturnType<typeof TSL.If> | undefined;
  for (const [index, make] of modes.entries()) {
    const set = () => {
      result.assign(make());
    };
    const chosen = mode.equal(index + 13);
    chain = chain === undefined ? TSL.If(chosen, set) : chain.ElseIf(chosen, set);
  }
  return result;
}
