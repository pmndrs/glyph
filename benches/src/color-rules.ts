/**
 * Holds Glyph's color glyphs against the browser's own drawing of the same descriptions as a `COLR` version 1 font.
 * The font code of the browser is the reference: it settles what the specification leaves open.
 */
import { path } from '@pmndrs/glyph/shape';
import { colorGlyphRecord } from '@pmndrs/glyph/color';

import { BROWSER_IS_WRONG, CASES } from './color-cases.ts';
import { difference } from './color-compare.ts';
import { canvasPixels, ColorDrawing } from './color-draw.ts';
import { TypeGpuColorDrawing } from './color-draw-typegpu.ts';
import { colorFont, drawWithFont } from './color-font.ts';
import { OUTLINES } from './color-fixtures.ts';

/** Puts the baseline on a whole pixel, where the browser puts it anyway. */
const SIZE = 160;
const search = new URLSearchParams(location.search);

/** Of 255: how far a pixel may be off where the reference has no edge, and channels that may be off by 64 at one. */
const INSIDE = 12;
const AT_EDGES = 40;
/** Eight hard edges through one point, which the browser places up to a pixel elsewhere. */
const MANY_EDGES = new Map([['sweep of a quarter, repeated', 400]]);

/** Color and alpha of a pixel, as they are without the alpha multiplied in. */
const probe = (pixels: Uint8Array, x: number, y: number) => {
  const at = (Math.floor(y * SIZE) * SIZE + Math.floor(x * SIZE)) * 4;
  const alpha = pixels[at + 3]!;
  return [...pixels.subarray(at, at + 3)].map((value) => Math.round((value * 255) / Math.max(alpha, 1))).concat(alpha);
};

try {
  const names = Object.keys(CASES);
  const glyphs = Object.values(CASES);
  const source = {
    glyph: (index: number) => colorGlyphRecord(glyphs[index]!),
    outline: (key: number) => path(OUTLINES[key]!).segments,
  };
  const drawing =
    search.get('shaders') === 'typegpu'
      ? new TypeGpuColorDrawing(source, glyphs.length)
      : new ColorDrawing(source, glyphs.length, search.get('backend') === 'webgl');
  await drawing.init();
  const face = new FontFace('Proof', colorFont(glyphs, OUTLINES));
  await face.load();
  document.fonts.add(face);

  const COLUMNS = 12;
  const show = document.createElement('canvas');
  show.id = 'pictures';
  show.width = COLUMNS * (SIZE + 4);
  show.height = Math.ceil(names.length / COLUMNS) * (SIZE * 2 + 8);
  document.body.append(show);
  const context = show.getContext('2d')!;
  context.fillStyle = '#fff';
  context.fillRect(0, 0, show.width, show.height);
  const report: Record<string, unknown> = {};
  for (const [index, name] of names.entries()) {
    const ours = await drawing.pixels(index, SIZE, [0.2, 0.4, 0.6]);
    const reference = drawWithFont('Proof', index, SIZE, 'rgb(51 102 153)');
    const theirs = canvasPixels(reference);
    const { inside, atEdges, mean } = difference(ours, theirs, SIZE);
    const passes = BROWSER_IS_WRONG.has(name) || (inside <= INSIDE && atEdges <= (MANY_EDGES.get(name) ?? AT_EDGES));
    report[name] = {
      passes,
      inside,
      atEdges,
      mean,
      ours: [0.4, 0.5, 0.6].map((x) => probe(ours, x, 0.4)),
      browser: [0.4, 0.5, 0.6].map((x) => probe(theirs, x, 0.4)),
    };
    const picture = new ImageData(SIZE, SIZE);
    for (let at = 0; at < ours.length; at += 1) {
      picture.data[at] = at % 4 === 3 ? ours[at]! : (ours[at]! * 255) / Math.max(ours[at - (at % 4) + 3]!, 1);
    }
    const own = new OffscreenCanvas(SIZE, SIZE);
    own.getContext('2d')!.putImageData(picture, 0, 0);
    const [x, y] = [(index % COLUMNS) * (SIZE + 4), Math.floor(index / COLUMNS) * (SIZE * 2 + 8)];
    context.drawImage(own, x, y);
    context.drawImage(reference, x, y + SIZE);
  }
  Object.assign(window, { colorCost: report });
} catch (error) {
  Object.assign(window, { colorCost: { failed: String(error instanceof Error ? error.stack : error) } });
}
