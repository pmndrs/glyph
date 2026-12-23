/**
 * Bitmap glyphs of `sbix` and `CBDT` fonts inside text, held against the browser's drawing of the same font. A font
 * given with `--font`, whose characters start at U+E000, is drawn beside the synthetic ones.
 */
import { glyph } from '@pmndrs/glyph';
import { color, colorGlyphsReady } from '@pmndrs/glyph/three/color';
import { defineThreeConfig } from '@pmndrs/glyph/three';
import { defineThreeConfig as defineTypeGpuConfig } from '@pmndrs/glyph/three/typegpu';

import { bitmapTables, png, sbix, type BitmapImage } from './color-bitmaps.ts';
import { averaged, difference } from './color-compare.ts';
import { OUTLINES } from './color-fixtures.ts';
import { canvasPixels } from './color-draw.ts';
import { colorFont } from './color-font.ts';
import { Stage } from './color-stage.ts';
import { createFontDeliveryMetrics, loadSourceFont, measuredRuntimeFontBake } from './workloads/font-assets/runtime.ts';

const search = new URLSearchParams(location.search);
const SIZES = (search.get('sizes') ?? '16,24,40,64,100,120,160').split(',').map(Number);
const PAGE = 960;
/** Room for glyphs that reach left of their origin. */
const LEFT = 48;
/** The reference is drawn this much larger and averaged. */
const FINER = 8;
/** As in `color-text.ts`: the mean difference allowed, of 255, times the size. */
const ALLOWED = 120;

/** A picture no mirror maps onto itself, with soft and translucent parts, whose edges nothing reaches. */
async function picture(size: number, wide: number, index: number, type?: string): Promise<BitmapImage> {
  const [width, height] = [Math.round(size * wide), size];
  const bytes = await png(
    width,
    height,
    (context) => {
      if (type !== undefined) {
        context.fillStyle = '#fff';
        context.fillRect(0, 0, width, height);
      }
      context.scale(size, size);
      const fill = context.createLinearGradient(0, 0, wide, 1);
      fill.addColorStop(0, `hsl(${index * 60} 90% 50%)`);
      fill.addColorStop(1, `hsl(${index * 60 + 100} 90% 40%)`);
      context.fillStyle = fill;
      context.beginPath();
      context.ellipse(wide / 2, 0.5, wide * 0.45, 0.45, 0, 0, Math.PI * 2);
      context.fill();
      context.fillStyle = 'rgb(255 255 255 / 0.6)';
      context.fillRect(wide * 0.2, 0.2, wide * 0.25, 0.25);
      context.fillStyle = '#102030';
      context.fillRect(wide * 0.6, 0.55, wide * 0.1, 0.3);
    },
    type,
  );
  return { bytes, width, height, left: Math.round(size * 0.05), bottom: Math.round(size * 0.05) };
}

try {
  await glyph.init();
  const stage = new Stage(search.get('backend') === 'webgl');
  await stage.init();
  const root = glyph.handle(
    'color-emoji',
    (search.get('shaders') === 'typegpu' ? defineTypeGpuConfig : defineThreeConfig)({}),
  )('color-emoji');
  const strike = async (pixelsPerEm: number) => ({
    pixelsPerEm,
    images: await Promise.all([
      picture(pixelsPerEm, 1, 0),
      picture(pixelsPerEm, 1.2, 1),
      picture(pixelsPerEm, 0.7, 2),
      picture(pixelsPerEm, 1, 3, 'image/jpeg'),
    ]),
  });
  const strikes = [await strike(32), await strike(109)];
  const repeated = strikes.map(({ pixelsPerEm, images }) => ({
    pixelsPerEm,
    images: [
      ...images,
      { ...images[0]!, repeats: { glyph: 1, as: 'dupe' as const } },
      { ...images[1]!, repeats: { glyph: 2, as: 'flip' as const } },
    ],
  }));
  const blank = { unitsPerEm: 1000, bounds: [0, 0, 1, 1], commands: [] } as const;
  const font = (count: number, tables: Record<string, number[]>) =>
    colorFont(
      Array(count).fill(blank),
      [OUTLINES[0]!],
      { COLR: undefined, CPAL: undefined, ...tables },
      'M-200 -200H1300V1100H-200Z',
    );
  const fonts: Record<string, { file: ArrayBuffer; count: number }> = {
    sbix: { file: font(6, { sbix: sbix(repeated, 8) }), count: 6 },
    CBDT: {
      file: font(3, bitmapTables(strikes.map((each) => ({ ...each, images: each.images.slice(0, 3) })))),
      count: 3,
    },
  };
  if (search.has('font')) {
    fonts.given = { file: await (await fetch('/local-font')).arrayBuffer(), count: Number(search.get('glyphs') ?? 32) };
  }

  const show = document.createElement('canvas');
  show.id = 'pictures';
  [show.width, show.height] = [1200, 900];
  document.body.append(show);
  const sheet = show.getContext('2d')!;
  sheet.fillStyle = '#fff';
  sheet.fillRect(0, 0, show.width, show.height);
  let top = 0;

  /** Pictures for more than one page of the texture, each of its own color, one of them damaged. */
  const many = async (COUNT: number) => {
    const [DAMAGED, COLUMNS, SIZE, SPAN] = [5, 60, 16, 1024];
    const tint = (index: number) => [
      (index % 11) * 25,
      (Math.floor(index / 11) % 11) * 25,
      Math.floor(index / 121) * 10,
    ];
    const images = await Promise.all(
      Array.from({ length: COUNT }, async (_, index): Promise<BitmapImage> => {
        const bytes = await png(8, 8, (context) => {
          context.fillStyle = `rgb(${tint(index).join(' ')})`;
          context.fillRect(0, 0, 8, 8);
        });
        const cut = index === DAMAGED ? [...bytes.slice(0, 40), ...bytes.slice(40).map(() => 0)] : bytes;
        return { bytes: cut, width: 8, height: 8, left: 0, bottom: 0 };
      }),
    );
    const file = font(COUNT, { sbix: sbix([{ pixelsPerEm: 8, images }], COUNT + 2) });
    const failures: string[] = [];
    const heard = (event: ErrorEvent) => {
      failures.push(event.message);
      event.preventDefault();
    };
    window.addEventListener('error', heard);
    const loaded = await loadSourceFont({ source: URL.createObjectURL(new Blob([file])), raster: color, runtimeBake });
    /** The glyphs whose place does not show their color. */
    const wrong = async (first: number, last: number) => {
      const shown = Array.from({ length: last - first }, (_, index) => first + index);
      const lines = Array.from({ length: Math.ceil(shown.length / COLUMNS) }, (_, line) =>
        shown.slice(line * COLUMNS, (line + 1) * COLUMNS),
      );
      const text = root.createText({
        font: loaded,
        text: lines.map((line) => line.map((index) => String.fromCodePoint(0xe000 + index)).join('')).join('\n'),
        style: { fontSize: SIZE, lineHeight: 1, color: '#336699' },
      });
      stage.scene.add(text);
      await stage.pixels(SPAN, SPAN);
      await colorGlyphsReady(stage.renderer);
      // Shaders, then pictures, then their tiles.
      await stage.pixels(SPAN, SPAN);
      await colorGlyphsReady(stage.renderer);
      const pixels = await stage.pixels(SPAN, SPAN);
      const { x, y } = text.glyphs();
      text.removeFromParent();
      text.dispose();
      return shown.filter((index, place) => {
        const at = (Math.round(y[place]! - SIZE / 2) * SPAN + Math.round(x[place]! + SIZE / 2)) * 4;
        return (
          tint(index).some((value, channel) => Math.abs(pixels[at + channel]! - value) > 2) || pixels[at + 3] !== 255
        );
      });
    };
    const [few, all] = [await wrong(0, 300), await wrong(0, COUNT)];
    const [others, again] = [await wrong(800, COUNT), await wrong(0, COUNT)];
    window.removeEventListener('error', heard);
    return {
      passes:
        few.length === 1 &&
        few[0] === DAMAGED &&
        all.length === 1 &&
        others.length === 0 &&
        again.length === 1 &&
        failures.length === 1,
      few,
      all: all.length,
      others,
      again: again.length,
      failures,
    };
  };

  const report: Record<string, unknown> = {};
  const runtimeBake = measuredRuntimeFontBake(createFontDeliveryMetrics('runtime'));
  for (const [name, { file, count }] of Object.entries(fonts)) {
    const face = new FontFace(`Emoji${name}`, file);
    await face.load();
    document.fonts.add(face);
    const url = URL.createObjectURL(new Blob([file]));
    const loaded = await loadSourceFont({ source: url, raster: color, runtimeBake });
    const characters = Array.from({ length: count }, (_, index) => String.fromCodePoint(0xe000 + index));
    for (const size of SIZES) {
      const across = Math.min(Math.floor((PAGE - LEFT) / (size * 1.5)), 12);
      const lines = Array.from({ length: Math.ceil(count / across) }, (_, line) =>
        characters.slice(line * across, (line + 1) * across).join(''),
      ).slice(0, Math.floor(PAGE / (size * 1.5)));
      const text = root.createText({
        font: loaded,
        text: lines.join('\n'),
        style: { fontSize: size, lineHeight: 1.5, letterSpacing: size * 0.5, color: '#336699' },
      });
      stage.scene.add(text);
      const { x, y } = text.glyphs();
      // Baselines on whole pixels, to which the browser rounds the places of its bitmaps.
      const down = 8 - (y[0]! % 1);
      text.position.set(LEFT, -down, 0);
      await stage.pixels(PAGE, PAGE);
      await colorGlyphsReady(stage.renderer);
      const ours = await stage.pixels(PAGE, PAGE);
      const canvas = new OffscreenCanvas(PAGE, PAGE);
      const context = canvas.getContext('2d')!;
      context.font = `${size}px Emoji${name}`;
      context.fillStyle = '#336699';
      const drawn = [...lines.join('')];
      for (const [index, letter] of drawn.entries()) context.fillText(letter, LEFT + x[index]!, down + y[index]!);
      const { data } = context.getImageData(0, 0, PAGE, PAGE);
      const theirs = Uint8Array.from(data, (value, at) =>
        at % 4 === 3 ? value : Math.round((value * data[at - (at % 4) + 3]!) / 255),
      );
      // Each glyph against the browser's drawing of it eight times larger, averaged down.
      const [cell, pad] = [Math.ceil(size * 1.5), Math.ceil(size * 0.25)];
      const crop = (pixels: Uint8Array, index: number) => {
        const [left, upper] = [Math.round(LEFT + x[index]!) - pad, Math.round(down + y[index]! - size)];
        const result = new Uint8Array(cell * cell * 4);
        for (let row = 0; row < cell; row += 1) {
          const from = ((upper + row) * PAGE + left) * 4;
          result.set(pixels.subarray(from, from + cell * 4), row * cell * 4);
        }
        return result;
      };
      const cells = drawn.map((letter, index) => {
        const large = new OffscreenCanvas(cell * FINER, cell * FINER).getContext('2d')!;
        large.font = `${size * FINER}px Emoji${name}`;
        large.fillStyle = '#336699';
        large.fillText(letter, pad * FINER, size * FINER);
        const truth = averaged(canvasPixels(large.canvas), cell, FINER);
        const own = difference(crop(ours, index), truth, cell);
        return { index, ...own, browser: difference(crop(theirs, index), truth, cell).mean };
      });
      const mean = cells.reduce((sum, each) => sum + each.mean, 0) / cells.length;
      const browser = cells.reduce((sum, each) => sum + each.browser, 0) / cells.length;
      const allowed = ALLOWED / size;
      report[`${name} at ${size} px`] = {
        passes: (mean <= allowed || mean <= browser) && cells.every((each) => each.mean <= allowed * 4),
        mean,
        browser,
        worst: cells.sort((a, b) => b.mean - a.mean).slice(0, 3),
      };
      if ((size === 100 && name === 'sbix') || (size === 40 && name !== 'sbix') || (name === 'given' && size === 100)) {
        const height = Math.min(Math.ceil(lines.length * size * 1.5) + 16, 330);
        const own = new ImageData(PAGE, PAGE);
        for (let at = 0; at < ours.length; at += 1) {
          own.data[at] = at % 4 === 3 ? ours[at]! : (ours[at]! * 255) / Math.max(ours[at - (at % 4) + 3]!, 1);
        }
        const row = new OffscreenCanvas(PAGE, PAGE);
        row.getContext('2d')!.putImageData(own, 0, 0);
        sheet.drawImage(row, 0, 0, PAGE, height, 0, top, PAGE, height);
        sheet.drawImage(canvas, 0, 0, PAGE, height, 0, top + height, PAGE, height);
        top += height * 2;
      }
      text.removeFromParent();
      text.dispose();
    }
  }
  for (const count of [1100, 3000]) report[`${count} pictures`] = await many(count);
  Object.assign(window, { colorCost: report });
} catch (error) {
  Object.assign(window, { colorCost: { failed: String(error instanceof Error ? error.stack : error) } });
}
