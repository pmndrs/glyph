import { colorSetSource } from '../color/set.js';
import type { ColorGlyphSource } from '../color/record.js';
import { f32, techniqueProgram, u32 } from '../config/codec-program.js';
import { id, type CodecBufferId } from '../config/codec.js';
import {
  defineRasterFormat,
  defineRasterResourceId,
  type RasterFormat,
  type RasterFormatId,
  type RasterResourceId,
} from '../config/raster-format.js';
import type { RasterCodec } from '../config/raster.js';
import { defineTechniqueSchema, type TechniqueSchema } from '../config/schema.js';
import { GlyphError, GlyphInputError } from '../glyph-error.js';
import { compatibilityFingerprint } from '../internal/raster-identity.js';
import { registerGlyphRasterCodec } from '../internal/raster-codec-registry.js';

export const COLOR_KIND = 'color';
export const COLOR_EXTENSION = 'PMNDRS_font_color';
export const COLOR_FORMAT_VERSION = 0;

export interface ColorOptions {
  /** The font's palette. 0 by default. */
  readonly palette?: number;
}
export type ColorDescriptor = { readonly palette: number };

export interface ColorData {
  readonly resource: RasterResourceId;
  /** What `encodeColorSet` wrote. */
  readonly set: Uint8Array;
  readonly source: ColorGlyphSource;
  readonly glyphCount: number;
}

export function colorFingerprint(
  font: { readonly glyphCount: number; readonly shapingFingerprint: string; readonly sourceFingerprint: string },
  rasterKey: string,
): string {
  return compatibilityFingerprint({
    glyphCount: font.glyphCount,
    glyphIdWidth: 16,
    kind: COLOR_KIND,
    rasterKey,
    shaping: font.shapingFingerprint,
    source: font.sourceFingerprint,
    version: COLOR_FORMAT_VERSION,
  });
}

/** Color glyphs: layers, gradients and composites as the font describes them. Import it only to use a color font. */
export const color: RasterFormat<
  RasterFormatId & 'pmndrs.color',
  typeof COLOR_KIND,
  ColorOptions | undefined,
  ColorDescriptor,
  ColorData
> = defineRasterFormat({
  id: 'pmndrs.color',
  kind: COLOR_KIND,
  extension: COLOR_EXTENSION,
  version: COLOR_FORMAT_VERSION,
  textEffects: [],
  runtimeBaker: () => import('../runtime-bakers/color.js'),
  descriptor(options: ColorOptions | undefined): ColorDescriptor {
    const palette = options?.palette ?? 0;
    if (!Number.isSafeInteger(palette) || palette < 0 || palette > 0xffff) {
      throw new GlyphInputError(['palette'], 'must be the number of a palette, from 0');
    }
    return { palette };
  },
  async decode(font, raster, signal): Promise<ColorData> {
    const extension = raster.extensionData as { readonly fingerprint?: unknown; readonly set?: unknown } | null;
    if (
      extension?.fingerprint !== colorFingerprint(font, raster.rasterKey) ||
      !Number.isSafeInteger(extension.set) ||
      (extension.set as number) < 0
    ) {
      throw new GlyphError('artifact-incompatible', 'the color glyphs were baked for another font');
    }
    const set = await raster.resource({ type: 'bufferView', bufferView: extension.set as number }, signal);
    signal?.throwIfAborted();
    return {
      resource: defineRasterResourceId(`pmndrs.color/${font.shapingFingerprint}/${raster.rasterKey}`),
      set,
      source: colorSetSource(set),
      glyphCount: font.glyphCount,
    };
  },
  dispose() {},
});

const PLACE_BUFFER_ID: CodecBufferId = id.buffer('pmndrs.color/place');
const COLOR_BUFFER_ID: CodecBufferId = id.buffer('pmndrs.color/color');
const GLYPH_BUFFER_ID: CodecBufferId = id.buffer('pmndrs.color/glyph');

export const colorSchema: TechniqueSchema<
  {
    readonly place: {
      readonly id: CodecBufferId;
      readonly scalar: 'f32';
      readonly lanes: readonly ['left', 'baseline', 'fontSize', 'unused'];
    };
    readonly color: {
      readonly id: CodecBufferId;
      readonly scalar: 'f32';
      readonly lanes: readonly ['red', 'green', 'blue', 'alpha'];
    };
    readonly glyph: {
      readonly id: CodecBufferId;
      readonly scalar: 'u32';
      readonly lanes: readonly ['glyph', 'unused1'];
    };
  },
  { readonly u32: readonly ['glyph'] },
  { readonly set: { readonly kind: 'buffer' } },
  typeof color.id
> = defineTechniqueSchema({
  technique: color.id,
  scope: 'glyph',
  glyphOrigin: { buffer: 'place' },
  binding: { u32: ['glyph'] },
  buffers: {
    place: { id: PLACE_BUFFER_ID, scalar: 'f32', lanes: ['left', 'baseline', 'fontSize', 'unused'] },
    color: { id: COLOR_BUFFER_ID, scalar: 'f32', lanes: ['red', 'green', 'blue', 'alpha'] },
    glyph: { id: GLYPH_BUFFER_ID, scalar: 'u32', lanes: ['glyph', 'unused1'] },
  },
  resources: { set: { kind: 'buffer' } },
  render: { resource: 'set', geometry: { kind: 'synthetic-quad' } },
});

export const colorCodec: RasterCodec<typeof color, typeof colorSchema> = registerGlyphRasterCodec({
  raster: color,
  schema: colorSchema,
  codecBody() {
    const p = techniqueProgram(colorSchema);
    const { inlineOrigin, blockOrigin, fontSize, color: own } = p.semantics;
    return p.compile({
      place: [inlineOrigin, blockOrigin, fontSize, f32.const(0)],
      color: [own.red, own.green, own.blue, own.alpha],
      glyph: [p.binding.glyph, u32.const(0)],
    });
  },
  compileFont(compiler) {
    const { data } = compiler.font;
    compiler.retain('set', data.resource, { kind: 'buffer', bytes: data.set, stride: 4 });
    return compiler.compile({
      strikes: [0],
      resource: (glyph) => (data.source.glyph(glyph) === undefined ? undefined : data.resource),
      u32: { glyph: (row) => row },
    });
  },
});
