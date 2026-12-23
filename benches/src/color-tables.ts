/** Which table the browser draws a glyph from when a font has several: `COLR`, `SVG `, `sbix` and `CBDT`, each its color. */
import type { ColorGlyphDescription } from '@pmndrs/glyph/color';

import { bitmapTables, png, sbix, text, u16, u32, type BitmapStrike } from './color-bitmaps.ts';
import { colorFont } from './color-font.ts';
import { OUTLINES } from './color-fixtures.ts';

/** The one character's glyph. */
const GLYPH = 1;
const PIXELS = 64;

const filled = async (color: string): Promise<BitmapStrike[]> => {
  const bytes = await png(PIXELS, PIXELS, (context) => {
    context.fillStyle = color;
    context.fillRect(0, 0, PIXELS, PIXELS);
  });
  return [{ pixelsPerEm: PIXELS, images: [{ bytes, width: PIXELS, height: PIXELS, left: 0, bottom: 0 }] }];
};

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
    sbix: { sbix: sbix(await filled('#f00'), glyphs) },
    CBDT: bitmapTables(await filled('#00f')),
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
      const face = new FontFace(family, colorFont([disc], OUTLINES, extra, OUTLINES[0]));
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
