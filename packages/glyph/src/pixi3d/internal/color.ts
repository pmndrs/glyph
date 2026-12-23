import type { BaseMaterial3D } from '@pixi/3d';

import { ColorGlyphTable, isPicture, isSingle } from '../../color/glyph-table.js';
import { COVER_EVEN_ODD } from '../../color/atlas.js';
import { colorSetSource } from '../../color/set.js';
import { TiledFont } from '../../color/tiles.js';
import type { PortableResource } from '../../index.js';
import { colorSchema } from '../../raster/color.js';
import { PAINT_SOLID_HEAD } from '../../shape/paint.js';
import { TEXEL } from '../../shape/encode.js';
import { colorBits, type ColorDrawKind } from './color-bits.js';
import { ColorPictures } from './color-pictures.js';
import { gridTexture } from './grid-texture.js';
import { f32x, lane, placedOrigin, u32x, type GlyphRecord, type PageDraw, type SpanLanes } from './mesh.js';
import type { RecordSource } from './raster-registry.js';

/** The color glyphs of one font. */
export class ColorRecords implements RecordSource {
  readonly #font: TiledFont;
  readonly #headers;
  readonly #curves;
  readonly #table;
  readonly #places;
  readonly #pictures: ColorPictures;
  readonly #materials = new Set<BaseMaterial3D>();
  readonly #draws: Readonly<Record<ColorDrawKind, PageDraw>>;
  #revision = -1;

  constructor(payload: PortableResource) {
    if (payload.kind !== 'buffer') throw new TypeError('Pixi3D color text needs the glyphs of a color font');
    const source = colorSetSource(payload.bytes);
    let glyphCount = 1;
    for (const glyph of source.glyphs) glyphCount = Math.max(glyphCount, glyph + 1);
    this.#font = new TiledFont(new ColorGlyphTable(source, glyphCount));
    const { atlas } = this.#font.glyphs;
    this.#headers = gridTexture(atlas.headers, 1, 'glyph color headers');
    this.#curves = gridTexture(atlas.curves, TEXEL, 'glyph color curves');
    this.#table = gridTexture(atlas.table, TEXEL, 'glyph color table');
    this.#places = gridTexture(this.#font.places, TEXEL, 'glyph color places');
    this.#pictures = new ColorPictures(this.#font, (replaced) => {
      if (this.#places.update(true) || replaced) this.#describe();
    });
    this.#draws = { single: this.#draw('single'), complete: this.#draw('complete') };
  }

  records(lanes: SpanLanes, recordIndex: number, recordCount: number): Map<PageDraw, GlyphRecord[]> {
    const { buffers } = colorSchema;
    const place = lane(lanes, buffers.place.id, 'f32', 4, 'place');
    const color = lane(lanes, buffers.color.id, 'f32', 4, 'color');
    const glyph = lane(lanes, buffers.glyph.id, 'u32', 2, 'glyph');
    const { glyphs } = this.#font;
    const drawn: { readonly ordinal: number; readonly row: number }[] = [];
    let kind: ColorDrawKind = 'single';
    for (let ordinal = 0; ordinal < recordCount; ordinal += 1) {
      const row = glyphs.row(u32x(glyph.bytes, recordIndex + ordinal, 2)[0]!);
      if (row < 0) continue;
      drawn.push({ ordinal, row });
      if (!isSingle(glyphs.programs[row]!)) kind = 'complete';
    }
    this.#request(drawn.map(({ row }) => row));
    this.#update();
    const records = drawn.map(({ ordinal, row }): GlyphRecord => {
      const index = recordIndex + ordinal;
      const { bounds, unitsPerEm, address, count, flags } = glyphs.programs[row]!;
      const [xMin, yMin, xMax, yMax] = bounds;
      const [left, baseline, fontSize] = f32x(place.bytes, index, 4);
      const scale = fontSize / unitsPerEm;
      const [x, y] = placedOrigin(lanes, index, [left + xMin * scale, baseline - yMax * scale]);
      const quad = [x, y, (xMax - xMin) * scale, (yMax - yMin) * scale] as const;
      const text = f32x(color.bytes, index, 4);
      const numbers: Readonly<Record<string, readonly number[]>> =
        kind === 'single'
          ? this.#single(address, text)
          : { aGlyphColor: text, aGlyphProgram: [address, count, flags, row] };
      return {
        fields: Object.entries({
          aGlyphRect: quad,
          aGlyphPlaneRect: [xMin, yMax, xMax - xMin, yMax - yMin],
          ...numbers,
        }).map(([name, value]) => ({ name, type: 'float32x4', value })),
        quad,
        ordinal,
      };
    });
    return new Map(records.length === 0 ? [] : [[this.#draws[kind], records]]);
  }

  dispose(): void {
    this.#materials.clear();
    this.#font.dispose();
    this.#pictures.dispose();
    for (const { texture } of [this.#headers, this.#curves, this.#table, this.#places]) texture.destroy(true);
  }

  /**
   * What the shader of a glyph of one outline and color needs, read here from its program. The color is decoded as
   * `decodeColor` of PixiJS 3D does.
   */
  #single(address: number, [red, green, blue, opacity]: readonly number[]) {
    const { data } = this.#font.glyphs.atlas.table;
    const texel = (index: number): number[] => Array.from(data.subarray(index * TEXEL, (index + 1) * TEXEL));
    const [, paint, , cover] = texel(address + 1);
    const [, takesText] = texel(paint!);
    const [r, g, b, alpha] = texel(paint! + PAINT_SOLID_HEAD);
    const ink =
      takesText === 0 ? [r!, g!, b!].map((value) => (value / Math.max(alpha!, 1e-6)) ** 2.2) : [red!, green!, blue!];
    const [references, across, down] = texel(address + 5);
    return {
      aGlyphColor: [...ink, alpha! * opacity!],
      aGlyphMatrix: texel(address + 2),
      aGlyphPlaced: texel(address + 3),
      aGlyphBandTransform: texel(address + 4),
      aGlyphOutline: [references!, across!, down!, cover === COVER_EVEN_ODD ? 1 : 0],
    };
  }

  /** Asks for the pictures of rows drawn for the first time. */
  #request(rows: readonly number[]): void {
    const { glyphs, places } = this.#font;
    const asked = [...new Set(rows)].filter((row) => isPicture(glyphs.programs[row]!) && !this.#asked.has(row));
    if (asked.length === 0) return;
    for (const row of asked) this.#asked.add(row);
    // The shader reads a place at once, and finds nothing there yet.
    this.#font.place(Math.max(...asked), [0, 0, 0, 0]);
    if (this.#places.update(true) && places.used > 0) this.#describe();
    this.#pictures.add(asked);
  }
  readonly #asked = new Set<number>();

  /** Uploads what the glyphs added since the last time. */
  #update(): void {
    const { revision } = this.#font.glyphs.atlas;
    if (this.#revision === revision) return;
    this.#revision = revision;
    if ([this.#headers, this.#curves, this.#table].map((grid) => grid.update(false)).includes(true)) this.#describe();
  }

  #draw(kind: ColorDrawKind): PageDraw {
    const { setup, coverage } = colorBits[kind];
    return {
      format: 'pmndrs.color',
      scope: {},
      screenFringe: true,
      textures: {
        glyphColorHeaders: this.#headers.texture,
        glyphColorCurves: this.#curves.texture,
        ...(kind === 'single'
          ? {}
          : {
              glyphColorTable: this.#table.texture,
              glyphColorPlaces: this.#places.texture,
              // Another one takes its place as it grows, which a material made then is told of as well.
              glyphColorPictures: this.#pictures.texture,
            }),
      },
      bits: (extraBits) => [setup, ...extraBits, coverage],
      configure: (material) => {
        this.#materials.add(material);
        this.#describe(material);
      },
    };
  }

  /** Tells materials how large the textures are, and which one holds the pictures. */
  #describe(only?: BaseMaterial3D): void {
    const { atlas } = this.#font.glyphs;
    const lines = [atlas.headers.lines, atlas.curves.lines, atlas.table.lines, this.#font.places.lines];
    for (const material of only === undefined ? this.#materials : [only]) {
      if (material.destroyed) {
        this.#materials.delete(material);
        continue;
      }
      material.data['glyphColorAtlasLines'] = Float32Array.from(lines);
      if (!('glyphColorPictures' in material.textures)) continue;
      material.data['glyphColorPicturesSize'] = Float32Array.from(this.#pictures.size);
      material.textures['glyphColorPictures'] = this.#pictures.texture;
    }
  }
}
