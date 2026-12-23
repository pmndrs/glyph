/**
 * Draws color glyphs as text does, through the public API, and holds them against the browser's drawing of the same
 * font at sizes on both sides of a tile's resolution.
 */
import { glyph, slug, txt } from '@pmndrs/glyph';
import { colorGlyphRecord } from '@pmndrs/glyph/color';
import { path } from '@pmndrs/glyph/shape';
import { color, colorGlyphsReady, registerColorFontReader } from '@pmndrs/glyph/three/color';
import { defineThreeConfig, span } from '@pmndrs/glyph/three';
import { defineThreeConfig as defineTypeGpuConfig } from '@pmndrs/glyph/three/typegpu';

import { BROWSER_IS_WRONG, CASES } from './color-cases.ts';
import { averaged, difference } from './color-compare.ts';
import { canvasPixels } from './color-draw.ts';
import { colorFont, drawWithFont } from './color-font.ts';
import { OUTLINES } from './color-fixtures.ts';
import { Stage } from './color-stage.ts';
import {
  createFontDeliveryMetrics,
  loadSourceFont,
  measuredRuntimeFontBake,
  sourceUrlForFixture,
} from './workloads/font-assets/runtime.ts';

const search = new URLSearchParams(location.search);
const SIZES = (search.get('sizes') ?? '20,40,80,160,320').split(',').map(Number);
const PER_LINE = 8;
const TEXT = 'rgb(51 102 153)';
/** The reference is drawn this much larger and averaged, because a browser aliases what repeats within a pixel. */
const FINER = 8;
/** The mean difference allowed, of 255, times the size: it lies at edges, whose share of a glyph falls with its size. */
const ALLOWED = 120;
const names = Object.keys(CASES);
const glyphs = Object.values(CASES);
const character = (index: number) => String.fromCodePoint(0xe000 + index);

registerColorFontReader(({ glyphCount }) =>
  glyphCount === 1 + glyphs.length + OUTLINES.length
    ? {
        glyph: (id) => (glyphs[id - 1] === undefined ? undefined : colorGlyphRecord(glyphs[id - 1]!)),
        outline: (key) => path(OUTLINES[key]!).segments,
      }
    : undefined,
);

try {
  await glyph.init();
  const stage = new Stage(search.get('backend') === 'webgl');
  await stage.init();
  const root = glyph.handle(
    'color-text',
    (search.get('shaders') === 'typegpu' ? defineTypeGpuConfig : defineThreeConfig)({}),
  )('color-text');
  const file = colorFont(glyphs, OUTLINES);
  const browserFace = new FontFace('Proof', file);
  await browserFace.load();
  document.fonts.add(browserFace);
  const runtimeBake = measuredRuntimeFontBake(createFontDeliveryMetrics('runtime'));
  const emoji = await loadSourceFont({ source: URL.createObjectURL(new Blob([file])), raster: color, runtimeBake });
  const inter = await loadSourceFont({ source: sourceUrlForFixture('inter'), raster: slug, runtimeBake });

  const report: Record<string, unknown> = {};
  const lines = Math.ceil(names.length / PER_LINE);
  const strip = document.createElement('canvas');
  strip.id = 'pictures';
  strip.width = 1200;
  strip.height = 900;
  document.body.append(strip);
  const show = strip.getContext('2d')!;
  show.fillStyle = '#fff';
  show.fillRect(0, 0, strip.width, strip.height);
  const paste = (pixels: Uint8Array, width: number, height: number, x: number, y: number) => {
    const picture = new ImageData(width, height);
    for (let at = 0; at < pixels.length; at += 1) {
      picture.data[at] = at % 4 === 3 ? pixels[at]! : (pixels[at]! * 255) / Math.max(pixels[at - (at % 4) + 3]!, 1);
    }
    const own = new OffscreenCanvas(width, height);
    own.getContext('2d')!.putImageData(picture, 0, 0);
    show.drawImage(own, x, y);
  };

  const mixed = root.createText<typeof color | typeof slug>({
    font: inter,
    text: txt`Colour ${span(emoji)`${[0, 1, 2].map(character).join('')}`} in a line ${span(emoji)`${[30, 12, 25, 40].map(character).join('')}`} of text`,
    style: { fontSize: 44, color: '#224466' },
  });
  mixed.position.set(20, -20, 0);
  stage.scene.add(mixed);
  const started = performance.now();
  const before = await stage.pixels(1100, 90);
  report.firstFrame = { passes: true, ms: performance.now() - started };
  await colorGlyphsReady(stage.renderer);
  report.ready = { passes: true, ms: performance.now() - started };
  const after = await stage.pixels(1100, 90);
  paste(before, 1100, 90, 0, 0);
  paste(after, 1100, 90, 0, 90);
  mixed.removeFromParent();
  mixed.dispose();

  // Letters and glyphs that overlap: the later one is on top, whichever kind it is.
  const over = async (text: ReturnType<typeof txt<typeof color | typeof slug>>, alpha = '') => {
    const made = root.createText<typeof color | typeof slug>({
      font: inter,
      text,
      style: { fontSize: 80, letterSpacing: -60, color: `#ff00ff${alpha}` },
    });
    made.position.set(10, -10, 0);
    stage.scene.add(made);
    await stage.pixels(200, 120);
    await colorGlyphsReady(stage.renderer);
    const pixels = await stage.pixels(200, 120);
    made.removeFromParent();
    made.dispose();
    return pixels;
  };
  const square = character(names.indexOf('linear with one stop'));
  const below = await over(txt`${span(emoji)`${square}`}M`);
  const above = await over(txt`M${span(emoji)`${square}`}`);
  const count = (pixels: Uint8Array, [red, green, blue]: readonly [number, number, number]) => {
    let found = 0;
    for (let at = 0; at < pixels.length; at += 4) {
      if (pixels[at] === red && pixels[at + 1] === green && pixels[at + 2] === blue && pixels[at + 3] === 255)
        found += 1;
    }
    return found;
  };
  const [letter, green] = [
    [255, 0, 255],
    [0, 204, 0],
  ] as const;
  const shown = {
    below: [count(below, letter), count(below, green)],
    above: [count(above, letter), count(above, green)],
  };
  report.order = {
    passes: shown.above[1]! - shown.below[1]! > 600 && shown.below[0]! - shown.above[0]! > 600,
    ...shown,
  };
  paste(below, 200, 120, 700, 200);
  paste(above, 200, 120, 900, 200);

  // The text's opacity applies to the finished glyph: layers under other layers must not show through.
  const layers = txt`${span(emoji)`${character(0)}`}`;
  const [opaque, half] = [await over(layers, 'ff'), await over(layers, '80')];
  let furthest = 0;
  for (let at = 0; at < half.length; at += 1) {
    furthest = Math.max(furthest, Math.abs(half[at]! - (opaque[at]! * 128) / 255));
  }
  report.opacity = { passes: furthest <= 2, furthest, shown: count(opaque, letter) === 0 };
  paste(half, 200, 120, 700, 330);

  let top = 190;
  for (const size of SIZES) {
    const text = root.createText({
      font: emoji,
      text: Array.from({ length: lines }, (_line, line) =>
        names
          .slice(line * PER_LINE, (line + 1) * PER_LINE)
          .map((_name, index) => character(line * PER_LINE + index))
          .join(''),
      ).join('\n'),
      style: { fontSize: size, lineHeight: 1, color: '#336699' },
    });
    // The font's line puts the baseline an em below its top, and the reference 0.85 em.
    text.position.y = size * 0.15;
    stage.scene.add(text);
    const [width, height] = [size * PER_LINE, size * lines];
    await stage.pixels(width, height);
    await colorGlyphsReady(stage.renderer);
    const all = await stage.pixels(width, height);
    if (size <= 40) {
      paste(all, width, height, 0, top);
      top += height + 10;
    }
    const cells = names.flatMap((name, index) => {
      if (BROWSER_IS_WRONG.has(name)) return [];
      const ours = new Uint8Array(size * size * 4);
      for (let y = 0; y < size; y += 1) {
        const from = ((Math.floor(index / PER_LINE) * size + y) * width + (index % PER_LINE) * size) * 4;
        ours.set(all.subarray(from, from + size * 4), y * size * 4);
      }
      const browser = canvasPixels(drawWithFont('Proof', index, size, TEXT));
      const large = canvasPixels(drawWithFont('Proof', index, size * FINER, TEXT));
      const truth = averaged(large, size, FINER);
      return [{ name, ...difference(ours, truth, size), browser: difference(browser, truth, size).mean }];
    });
    const mean = cells.reduce((sum, cell) => sum + cell.mean, 0) / cells.length;
    const allowed = ALLOWED / size;
    report[`${size} px`] = {
      passes: mean <= allowed && cells.every((cell) => cell.mean <= allowed * 4),
      browserMean: cells.reduce((sum, { browser }) => sum + browser, 0) / cells.length,
      mean,
      worst: cells.sort((a, b) => b.mean - a.mean).slice(0, 6),
      inside: cells.sort((a, b) => b.inside - a.inside).slice(0, 4),
    };
    text.removeFromParent();
    text.dispose();
  }
  Object.assign(window, { colorCost: report });
} catch (error) {
  Object.assign(window, { colorCost: { failed: String(error instanceof Error ? error.stack : error) } });
}
