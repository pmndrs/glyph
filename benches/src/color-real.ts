/**
 * Color glyphs of a font given with `--font`, spread over all it has, inside text and held against the browser's drawing
 * of the same font. `--glyphs` sets how many.
 */
import { glyph } from '@pmndrs/glyph';
import { color, registerColorFontReader } from '@pmndrs/glyph/three/color';

import { readColrFont } from './color-colr-reader.ts';
import { averaged, difference } from './color-compare.ts';
import { canvasPixels } from './color-draw.ts';
import { createColorHost } from './color-host.ts';
import { createFontDeliveryMetrics, loadSourceFont, measuredRuntimeFontBake } from './workloads/font-assets/runtime.ts';

const search = new URLSearchParams(location.search);
const SIZES = (search.get('sizes') ?? '32,96').split(',').map(Number);
const GLYPHS = Number(search.get('glyphs') ?? 400);
/** Code points in hexadecimal, to look at a few glyphs alone. */
const POINTS = search.get('points')?.split(',');
const PAGE = 960;
/** The reference is drawn this much larger and averaged. */
const FINER = 8;
/** As in `color-text.ts`: the mean difference allowed, of 255, times the size. */
const ALLOWED = 120;

registerColorFontReader(({ source, palette }) => {
  const read = readColrFont(source, palette);
  if (read === undefined) return undefined;
  return {
    ...read,
    glyph(id) {
      try {
        return read.glyph(id);
      } catch {
        return undefined;
      }
    },
  };
});

try {
  await glyph.init();
  const host = await createColorHost(search);
  const file = await (await fetch('/local-font')).arrayBuffer();
  const read = readColrFont(new Uint8Array(file))!;
  const face = new FontFace('Real', file);
  await face.load();
  document.fonts.add(face);
  // A test font has glyphs whose paint contains itself, which the reader refuses.
  const refused: string[] = [];
  const readable = read.characters.filter(([character, id]) => {
    // The browser draws nothing for a control character.
    if (character < 0x20) return false;
    if (POINTS !== undefined && !POINTS.includes(character.toString(16))) return false;
    try {
      return read.glyph(id) !== undefined;
    } catch (error) {
      refused.push(`${character.toString(16)}: ${String(error)}`);
      return false;
    }
  });
  const step = Math.max(readable.length / GLYPHS, 1);
  const characters = Array.from({ length: Math.min(GLYPHS, readable.length) }, (_, index) =>
    String.fromCodePoint(readable[Math.floor(index * step)]![0]),
  );
  const runtimeBake = measuredRuntimeFontBake(createFontDeliveryMetrics('runtime'));
  const loaded = await loadSourceFont({ source: URL.createObjectURL(new Blob([file])), raster: color, runtimeBake });

  const show = document.createElement('canvas');
  show.id = 'pictures';
  [show.width, show.height] = [PAGE * 2, PAGE];
  document.body.append(show);
  const sheet = show.getContext('2d')!;
  sheet.fillStyle = '#fff';
  sheet.fillRect(0, 0, show.width, show.height);

  const report: Record<string, unknown> = { refused: { passes: true, refused } };
  for (const size of SIZES) {
    const cell = size * 2;
    const across = Math.floor(PAGE / cell);
    const pages = Math.ceil(characters.length / across ** 2);
    const cells = [];
    for (let page = 0; page < pages; page += 1) {
      const shown = characters.slice(page * across ** 2, (page + 1) * across ** 2);
      const texts = shown.map((character, index) => {
        const text = host.createText({ font: loaded, text: character, style: { fontSize: size, color: '#336699' } });
        const { x, y } = text.glyphs();
        const [left, baseline] = [
          (index % across) * cell + size * 0.125,
          Math.floor(index / across) * cell + size * 1.5,
        ];
        text.place(left - x[0]!, baseline - y[0]!);
        return text;
      });
      for (let round = 0; round < 3; round += 1) {
        await host.pixels(PAGE, PAGE);
        await host.ready();
      }
      const ours = await host.pixels(PAGE, PAGE);
      for (const text of texts) text.dispose();
      const theirs = new OffscreenCanvas(PAGE, PAGE).getContext('2d')!;
      for (const [index, character] of shown.entries()) {
        const [column, line] = [index % across, Math.floor(index / across)];
        const large = new OffscreenCanvas(cell * FINER, cell * FINER).getContext('2d')!;
        large.font = `${size * FINER}px Real`;
        large.fillStyle = '#336699';
        large.fillText(character, size * 0.125 * FINER, size * 1.5 * FINER);
        const own = new Uint8Array(cell * cell * 4);
        for (let row = 0; row < cell; row += 1) {
          const from = ((line * cell + row) * PAGE + column * cell) * 4;
          own.set(ours.subarray(from, from + cell * 4), row * cell * 4);
        }
        theirs.font = `${size}px Real`;
        theirs.fillStyle = '#336699';
        theirs.fillText(character, column * cell + size * 0.125, line * cell + size * 1.5);
        const point = character.codePointAt(0)!.toString(16);
        cells.push({ point, ...difference(own, averaged(canvasPixels(large.canvas), cell, FINER), cell) });
      }
      if (page > 0 || size !== SIZES.at(-1)) continue;
      const picture = new ImageData(PAGE, PAGE);
      for (let at = 0; at < ours.length; at += 1) {
        picture.data[at] = at % 4 === 3 ? ours[at]! : (ours[at]! * 255) / Math.max(ours[at - (at % 4) + 3]!, 1);
      }
      const own = new OffscreenCanvas(PAGE, PAGE);
      own.getContext('2d')!.putImageData(picture, 0, 0);
      sheet.drawImage(own, 0, 0);
      sheet.drawImage(theirs.canvas, PAGE, 0);
    }
    const allowed = ALLOWED / size;
    const wrong = cells.filter(({ mean }) => mean > allowed * 4);
    const mean = cells.reduce((sum, each) => sum + each.mean, 0) / cells.length;
    report[`${characters.length} of ${read.characters.length} glyphs at ${size} px`] = {
      passes: mean <= allowed && wrong.length === 0,
      mean,
      wrong: wrong.length,
      worst: cells.sort((a, b) => b.mean - a.mean).slice(0, 8),
    };
  }
  Object.assign(window, { colorCost: report });
} catch (error) {
  Object.assign(window, { colorCost: { failed: String(error instanceof Error ? error.stack : error) } });
}
