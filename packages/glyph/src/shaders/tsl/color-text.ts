import * as TSL from 'three/tsl';
import type { DataTexture, Material, Node, Texture } from 'three/webgpu';

import { COLOR_ATLAS_WIDTH, OPERATION_TEXELS, PROGRAM_IMAGE, PROGRAM_SINGLE } from '../../color/atlas.js';
import { ROW_TEXELS, TILE_SIZE, TILE_TOP_LEVEL } from '../../color/glyph-table.js';
import { colorGlyph, outlineCoverage, outlinePoint, type TslColorLayer, type TslColorResources } from './color.js';
import { gridLoad, solidColor } from './paint.js';
import { slugDilateMatrix } from './slug/slug-dilate.js';

export interface TslColorTextInstance {
  /** The glyph's origin on the baseline, in paragraph pixels with y down. */
  readonly origin: Node<'vec2'>;
  readonly fontSize: Node<'float'>;
  /** Linear, with the opacity that applies to the finished glyph. */
  readonly color: Node<'vec4'>;
  readonly glyph: Node<'uint'>;
}

export interface TslColorTextResources extends TslColorResources {
  /** One texel per glyph id: its row plus one, or zero for a glyph that draws nothing. */
  readonly index: DataTexture;
  readonly rows: DataTexture;
  /** One texel per row: the tile's content corner in texels, texels per font unit, and its page plus 1 once it is drawn. */
  readonly places: DataTexture;
  /** An array of pages. */
  readonly tiles: Texture;
  readonly tilesSize: Node<'float'>;
  /** Paragraph space with y up to clip space, for this instance. */
  readonly modelViewProjection: Node<'mat4'>;
  readonly viewport: Node<'vec2'>;
}

export interface TslColorTextOutput {
  /** Paragraph space with y up. */
  readonly position: Node<'vec3'>;
  readonly color: Node<'vec3'>;
  readonly opacity: Node<'float'>;
}

/**
 * Glyphs of a color font inside text, one quad each.
 *
 * The shader comes in two sizes, and `complete` says which a material is built with. The small one draws glyphs of one
 * outline in one color at the cost of ordinary text, and leaves out all others. The complete one shows the tile of
 * any other, or its layers themselves where a pixel is smaller than a texel of the tile, blending from one to the other over half a mipmap level.
 */
export function colorTextShader(
  instance: TslColorTextInstance,
  resources: TslColorTextResources,
  complete: (material: Material) => boolean,
): TslColorTextOutput {
  const coordinate = TSL.varyingProperty('vec2', 'pmndrsColorCoordinate');
  const load = gridLoad(resources.table, COLOR_ATLAS_WIDTH);
  const loadRow = gridLoad(resources.rows, COLOR_ATLAS_WIDTH);
  const index = TSL.textureLoad(
    resources.index,
    TSL.ivec2(TSL.int(instance.glyph).mod(COLOR_ATLAS_WIDTH), TSL.int(instance.glyph).div(COLOR_ATLAS_WIDTH)),
  ) as unknown as Node<'uvec4'>;
  const row = TSL.int(index.x).sub(1);
  const known = row.greaterThanEqual(0);
  const held = TSL.select(known, row, TSL.int(0)) as unknown as Node<'int'>;
  const base = held.mul(ROW_TEXELS);
  const bounds = loadRow(base);
  const program = loadRow(base.add(1));
  const scale = instance.fontSize.div(program.w);

  const flat = (node: Node<'vec4'>): Node<'vec4'> => {
    const varying = TSL.varying(node) as unknown as { setInterpolation(type: string): Node<'vec4'> };
    return varying.setInterpolation('flat');
  };
  const own = flat(program);
  const box = flat(bounds);
  const address = TSL.int(program.x);
  // The outline and color of a glyph that has one of each, read once per corner; others read theirs on every pixel.
  const operation = Array.from({ length: OPERATION_TEXELS - 1 }, (_, texel) => load(address.add(texel + 1)));
  const paintAt = TSL.int(operation[0]!.y);
  const ready = operation.map(flat);
  const only: TslColorLayer = {
    known: isSingle(own.z),
    operation: ready,
    paint: [flat(load(paintAt)), flat(load(paintAt.add(1)))],
  };
  const position = TSL.Fn((_: unknown, builder: Building) => {
    const corner = TSL.positionGeometry.xy;
    const size = bounds.zw.sub(bounds.xy);
    // The unit quad runs down from its upper left corner; the glyph's own space runs up.
    const point = TSL.vec2(bounds.x.add(corner.x.mul(size.x)), bounds.w.sub(corner.y.mul(size.y))).toVar();
    const place = TSL.vec2(instance.origin.x, instance.origin.y.negate()).add(point.mul(scale));
    const outward = TSL.vec2(corner.x.sub(0.5).mul(size.x), TSL.float(0.5).sub(corner.y).mul(size.y));
    const dilated = slugDilateMatrix(
      place,
      outward,
      point,
      TSL.float(1).div(scale),
      resources.modelViewProjection,
      resources.viewport,
    );
    const whole = complete(builder.material);
    coordinate.assign(whole ? dilated.textureCoordinate : outlinePoint(operation, dilated.textureCoordinate));
    const drawn = whole ? known : known.and(isSingle(program.z));
    // A quad without extent for a glyph that draws nothing.
    return TSL.vec3(TSL.select(drawn, dilated.position, TSL.vec2(0)), 0);
  })();

  const place = flat(gridLoad(resources.places, COLOR_ATLAS_WIDTH)(held));
  const color = TSL.varying(instance.color);
  const [head, painted] = [load(paintAt), load(paintAt.add(1))];
  const single = solidColor(head, painted, encodeSrgb(instance.color.rgb));
  const ink = flat(TSL.vec4(decodeSrgb(straight(single)), single.a.mul(instance.color.a)));

  const result = TSL.Fn((_: unknown, builder: Building) => {
    if (!complete(builder.material)) {
      const covered = outlineCoverage(ready, coordinate, TSL.fwidth(coordinate), resources);
      return TSL.vec4(ink.rgb, ink.a.mul(covered));
    }
    const point = coordinate.toVar('colorTextPoint');
    const dx = TSL.dFdx(coordinate).toVar('colorTextDx');
    const dy = TSL.dFdy(coordinate).toVar('colorTextDy');
    const written = encodeSrgb(color.rgb).toVar('colorTextOwn');
    const layer = TSL.vec4(0).toVar('colorTextLayer');
    // How much of the glyph's own layers shows, the rest being its tile.
    const direct = TSL.select(only.known, 1, 0).toVar('colorTextDirect');
    TSL.If(direct.equal(0), () => {
      const across = dx.mul(place.z).toVar('colorTextAcross');
      const down = dy.mul(place.z).toVar('colorTextDown');
      const reach = TSL.max(TSL.length(across), TSL.length(down)).toVar('colorTextReach');
      const least = TSL.max(TSL.min(TSL.length(across), TSL.length(down)), 1e-6);
      const taken = TSL.int(own.z).bitAnd(PROGRAM_IMAGE).notEqual(0);
      const enlarged = TSL.saturate(TSL.log2(least).mul(-2));
      // A picture has no layers to run.
      direct.assign(TSL.select(taken, 0, TSL.select(place.w.greaterThan(0), enlarged, 1)));
      TSL.If(place.w.greaterThan(0).and(direct.lessThan(1)), () => {
        // Levels past the last whose cells stay apart would mix neighbours, so a pixel never spans more than its texel.
        const shrink = TSL.min(1, TSL.float(2 ** TILE_TOP_LEVEL).div(TSL.max(reach, 1e-6))).toVar('colorTextShrink');
        const margin = TSL.max(reach.mul(shrink).mul(0.5), 0.5);
        const cell = TSL.floor(place.xy.div(TILE_SIZE)).mul(TILE_SIZE);
        const texel = place.xy.add(TSL.vec2(point.x.sub(box.x), box.w.sub(point.y)).mul(place.z));
        const uv = TSL.clamp(texel, cell.add(margin), cell.add(TILE_SIZE).sub(margin)).div(resources.tilesSize);
        const step = shrink.div(resources.tilesSize);
        const flip = TSL.vec2(1, -1);
        const page = TSL.int(place.w.sub(0.5));
        const steps = [across, down].map((change) => change.mul(flip).mul(step));
        layer.assign(TSL.texture(resources.tiles, uv).depth(page).grad(steps[0]!, steps[1]!));
      });
    });
    const count = TSL.int(TSL.select(direct.greaterThan(0), own.y, 0)).toVar('colorTextCount');
    const layers = colorGlyph(
      { address: TSL.int(own.x), count, flags: TSL.int(own.z), bounds: box, text: written },
      point,
      resources,
      { footprint: [dx, dy], only },
    );
    layer.assign(TSL.mix(layer, layers, direct));
    return TSL.vec4(decodeSrgb(straight(layer)), layer.a.mul(color.a));
  })().toVar('colorTextResult');
  return { position, color: result.rgb, opacity: result.a };
}

type Building = { readonly material: Material };

const isSingle = (flags: Node<'float'>): Node<'bool'> => TSL.int(flags).bitAnd(PROGRAM_SINGLE).notEqual(0);
const straight = (layer: Node<'vec4'>): Node<'vec3'> => layer.rgb.div(TSL.max(layer.a, 1e-6));
const encodeSrgb = (linear: Node<'vec3'>): Node<'vec3'> => {
  const value = TSL.max(linear, 0);
  return TSL.mix(
    value.mul(12.92),
    value
      .pow(1 / 2.4)
      .mul(1.055)
      .sub(0.055),
    TSL.step(0.0031308, value),
  ) as Node<'vec3'>;
};
const decodeSrgb = (encoded: Node<'vec3'>): Node<'vec3'> =>
  TSL.mix(encoded.div(12.92), encoded.add(0.055).div(1.055).pow(2.4), TSL.step(0.04045, encoded)) as Node<'vec3'>;
