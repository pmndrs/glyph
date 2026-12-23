/** Which table the browser draws a glyph from when a font has several: `COLR`, `SVG `, `sbix` and `CBDT`, each its color. */
import type { ColorGlyphDescription } from '@pmndrs/glyph/color';

import { colorFont } from './color-font.ts';
import { OUTLINES } from './color-fixtures.ts';

const u16 = (...values: number[]) => values.flatMap((value) => [(value >> 8) & 255, value & 255]);
const u32 = (...values: number[]) => values.flatMap((value) => [...u16(value >>> 16), ...u16(value & 0xffff)]);
const text = (value: string) => [...value].map((letter) => letter.charCodeAt(0));

/** The one character's glyph. */
const GLYPH = 1;
const PIXELS = 64;

async function png(color: string): Promise<number[]> {
  const canvas = new OffscreenCanvas(PIXELS, PIXELS);
  const context = canvas.getContext('2d')!;
  context.fillStyle = color;
  context.fillRect(0, 0, PIXELS, PIXELS);
  return [...new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer())];
}

function sbix(image: readonly number[], glyphs: number): number[] {
  const data = [...u16(0, 0), ...text('png '), ...image];
  const first = 4 + (glyphs + 1) * 4;
  const offsets = Array.from({ length: glyphs + 1 }, (_, glyph) => first + (glyph > GLYPH ? data.length : 0));
  return [...u16(1, 1), ...u32(1, 12), ...u16(PIXELS, 72), ...u32(...offsets), ...data];
}

/** One strike with one glyph, in `CBDT` format 17 under index format 1. */
function bitmapTables(image: readonly number[]): { CBDT: number[]; CBLC: number[] } {
  const glyph = [PIXELS, PIXELS, 0, PIXELS, PIXELS, ...u32(image.length), ...image];
  const line = [PIXELS, 0, PIXELS, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const subtable = [...u16(1, 17), ...u32(4, 0, glyph.length)];
  const list = [...u16(GLYPH, GLYPH), ...u32(8), ...subtable];
  const strike = [
    ...u32(8 + 48, list.length, 1, 0),
    ...line,
    ...line,
    ...u16(GLYPH, GLYPH),
    ...[PIXELS, PIXELS, 32, 1],
  ];
  return { CBDT: [...u16(3, 0), ...glyph], CBLC: [...u16(3, 0), ...u32(1), ...strike, ...list] };
}

function svg(color: string): number[] {
  const document = text(
    `<svg xmlns="http://www.w3.org/2000/svg"><g id="glyph${GLYPH}"><rect x="0" y="-16000" width="16000" height="16000" fill="${color}"/></g></svg>`,
  );
  return [...u16(0), ...u32(10, 0), ...u16(1, GLYPH, GLYPH), ...u32(14, document.length), ...document];
}

const NAMES = {
  'rgb(0, 200, 0)': 'COLR',
  'rgb(255, 255, 0)': 'SVG',
  'rgb(255, 0, 0)': 'sbix',
  'rgb(0, 0, 255)': 'CBDT',
};
const disc: ColorGlyphDescription = {
  unitsPerEm: 1000,
  bounds: [0, 0, 1000, 1000],
  commands: [
    {
      do: 'fill',
      outline: 0,
      paint: { kind: 'solid', color: [0, 200 / 255, 0, 1] },
    },
  ],
};

try {
  const glyphs = 2 + OUTLINES.length;
  const all: Record<string, Record<string, number[] | undefined>> = {
    COLR: {},
    SVG: { 'SVG ': svg('#ffff00') },
    sbix: { sbix: sbix(await png('#f00'), glyphs) },
    CBDT: bitmapTables(await png('#00f')),
  };
  const report: Record<string, unknown> = {};
  const names = Object.keys(all);
  for (let set = 1; set < 1 << names.length; set += 1) {
    const chosen = names.filter((_, index) => (set & (1 << index)) !== 0);
    const extra = Object.assign({}, ...chosen.map((name) => all[name]!)) as Record<string, number[] | undefined>;
    if (!chosen.includes('COLR')) Object.assign(extra, { COLR: undefined, CPAL: undefined });
    const family = `Tables${set}`;
    let drawn: string;
    try {
      const face = new FontFace(family, colorFont([disc], OUTLINES, extra));
      await face.load();
      document.fonts.add(face);
      const context = new OffscreenCanvas(PIXELS, PIXELS).getContext('2d')!;
      context.font = `${PIXELS}px ${family}`;
      context.fillText('\ue000', 0, PIXELS);
      const [red, green, blue, alpha] = context.getImageData(PIXELS / 2, PIXELS * 0.65, 1, 1).data;
      const color = `rgb(${red}, ${green}, ${blue})`;
      drawn = alpha === 0 ? 'nothing' : ((NAMES as Record<string, string>)[color] ?? color);
    } catch (error) {
      drawn = String(error);
    }
    report[chosen.join(' + ')] = { drawn };
  }
  Object.assign(window, { colorCost: report });
} catch (error) {
  Object.assign(window, { colorCost: { failed: String(error instanceof Error ? error.stack : error) } });
}
