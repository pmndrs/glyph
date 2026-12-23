/**
 * An axis that moves, changing every outline at each step. Once with a font per step, whose palette's number stands for
 * the place on the axis: what earlier steps used must be given back. Once with one font whose glyphs move in place: no
 * frame may be blank or a step behind. With `?renderer=typegpu`, the second alone.
 */
import { glyph } from '@pmndrs/glyph';
import { colorGlyphRecord, type ColorGlyphDescription, type ColorGlyphSource } from '@pmndrs/glyph/color';
import { path } from '@pmndrs/glyph/shape';
import { color, colorGlyphsReady, registerColorFontReader } from '@pmndrs/glyph/three/color';
import { defineThreeConfig } from '@pmndrs/glyph/three';

import {
  ColorTiles,
  type ColorFontTextures,
  type FontTiles,
} from '../../packages/glyph/src/three/internal/color-tiles.ts';
import { ColorGlyphTable } from '../../packages/glyph/src/color/glyph-table.ts';
import { OUTLINES } from './color-fixtures.ts';
import { colorFont } from './color-font.ts';
import { createColorHost } from './color-host.ts';
import { Stage } from './color-stage.ts';
import { createFontDeliveryMetrics, loadSourceFont, measuredRuntimeFontBake } from './workloads/font-assets/runtime.ts';

const search = new URLSearchParams(location.search);
const STEPS = 60;
const [COUNT, COLUMNS, SIZE] = [100, 10, 40];
const SPAN = COLUMNS * SIZE;

/**
 * Bars at least four pixels higher or lower at each step, so that a glyph a step behind is seen. Even glyphs are one
 * color, odd ones two, of which one is see-through.
 */
const height = (step: number) => 100 + ((step * 7) % STEPS) * 15;
const glyphs = Array.from(
  { length: COUNT },
  (_, index): ColorGlyphDescription => ({
    unitsPerEm: 1000,
    bounds: [0, 0, 1000, 1000],
    commands: [
      { do: 'fill', outline: index, paint: { kind: 'solid', color: [index / COUNT, 0.5, 0, 1] } },
      ...(index % 2 === 0
        ? []
        : ([{ do: 'fill', outline: COUNT, paint: { kind: 'solid', color: [0, 0, 1, 0.5] } }] as const)),
    ],
  }),
);
const stepSource = (at: number): ColorGlyphSource => ({
  glyph: (id) => (glyphs[id - 1] === undefined ? undefined : colorGlyphRecord(glyphs[id - 1]!)),
  outline: (key) => path(`M0 0H${key === COUNT ? 500 : 1000}V${height(at)}H0Z`).segments,
});
registerColorFontReader(({ palette }) => stepSource(palette));

const letters = Array.from({ length: COUNT }, (_, index) => String.fromCodePoint(0xe000 + index));
const lines = Array.from({ length: COUNT / COLUMNS }, (_, line) =>
  letters.slice(line * COLUMNS, (line + 1) * COLUMNS).join(''),
).join('\n');
/** Glyphs whose bar is not as high as the step says, which a tile shows a pixel less sharply than an outline, as it does the foot of the line above. */
const wrong = (pixels: Uint8Array, step: number, tiled: boolean) =>
  letters.filter((_, index) => {
    const [column, line] = [index % COLUMNS, Math.floor(index / COLUMNS)];
    const top = (line + 1) * SIZE - (height(step) / 1000) * SIZE;
    const alpha = (y: number) => pixels[(Math.floor(y) * SPAN + column * SIZE + 30) * 4 + 3]!;
    const off = tiled && index % 2 === 1 ? 2 : 1;
    return alpha(top + off) < 250 || (top - off > line * SIZE + 1 && alpha(top - off - 0.01) > 5);
  }).length;

const source = URL.createObjectURL(new Blob([colorFont(glyphs, OUTLINES)]));
const runtimeBake = measuredRuntimeFontBake(createFontDeliveryMetrics('runtime'));
const load = (step: number) => loadSourceFont({ source, raster: color({ palette: step }), runtimeBake });
const style = { fontSize: SIZE, lineHeight: 1, color: '#336699' };

/** The fonts in use, with their tiles, which no public call reaches. */
const held = new Map<ColorFontTextures, Set<FontTiles>>();
const { font: tilesOf } = ColorTiles.prototype;
ColorTiles.prototype.font = function (this: ColorTiles, font) {
  const tiles = tilesOf.call(this, font);
  if (!held.has(font)) held.set(font, new Set());
  held.get(font)!.add(tiles);
  return tiles;
};

/** The glyphs last drawn, for any renderer. */
let table: ColorGlyphTable | undefined;
const { row } = ColorGlyphTable.prototype;
ColorGlyphTable.prototype.row = function (this: ColorGlyphTable, id) {
  table = this;
  return row.call(this, id);
};

const show = document.createElement('canvas');
show.id = 'pictures';
[show.width, show.height] = [SPAN * 2, SPAN];
document.body.append(show);

async function moveInHost(): Promise<void> {
  const host = await createColorHost(search);
  const text = host.createText({ font: await load(0), text: lines, style });
  text.place(0, 0);
  await host.pixels(SPAN, SPAN);
  await host.ready();
  const bad: (readonly [step: number | string, wrong: number])[] = [];
  const check = async (name: number | string, at: number, tiled: boolean) => {
    const pixels = await host.pixels(SPAN, SPAN);
    const count = wrong(pixels, at, tiled);
    if (count > 0) bad.push([name, count]);
    if (name === 30) {
      show.getContext('2d')!.putImageData(new ImageData(Uint8ClampedArray.from(pixels), SPAN), 0, 0);
    }
  };
  await check('before', 0, true);
  for (let at = 0; at < STEPS; at += 1) {
    table!.move(stepSource(at));
    await check(at, at, false);
  }
  for (const name of ['rest 1', 'rest 2']) await check(name, STEPS - 1, true);
  Object.assign(window, { colorCost: { 'one font that moves': { passes: bad.length === 0, bad } } });
}

async function moveInThree(): Promise<void> {
  const webgl = search.get('backend') === 'webgl';
  const stage = new Stage(webgl);
  await stage.init();
  const root = glyph.handle('color-axis', defineThreeConfig({}))('color-axis');
  let font = await load(0);
  const text = root.createText({ font, text: lines, style });
  stage.scene.add(text);
  await stage.pixels(SPAN, SPAN);
  await colorGlyphsReady(stage.renderer);

  const step = async (at: number, wait: boolean, tiled = wait) => {
    if (wait) {
      await stage.pixels(SPAN, SPAN);
      await colorGlyphsReady(stage.renderer);
    }
    const pixels = await stage.pixels(SPAN, SPAN);
    // What was given up goes after the frame that may still read it.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const { textures, texturesSize } = stage.renderer.info.memory;
    return { step: at, textures, bytes: texturesSize, wrong: wrong(pixels, at, tiled), pixels };
  };
  type Step = Awaited<ReturnType<typeof step>>;
  const summary = (steps: readonly Step[]) => {
    const [early, late] = [steps[4]!, steps.at(-1)!].map(({ pixels: _pixels, ...rest }) => rest);
    const bad = steps.filter((each) => each.wrong > 0).map((each) => [each.step, each.wrong]);
    const passes = late!.textures <= early!.textures && late!.bytes <= early!.bytes && bad.length === 0;
    return { passes, early, late, bad };
  };
  const context = show.getContext('2d')!;
  const paste = ({ pixels }: Step, x: number) =>
    context.putImageData(new ImageData(Uint8ClampedArray.from(pixels), SPAN), x, 0);

  const fonts: Step[] = [];
  for (let at = 0; at < STEPS; at += 1) {
    if (at > 0) {
      const next = await load(at);
      text.font = next;
      font.dispose();
      font = next;
    }
    fonts.push(await step(at, true));
  }
  paste(fonts[30]!, 0);
  const moved: Step[] = [];
  const drawn = [...held.keys()].at(-1)!;
  for (let at = 0; at < STEPS; at += 1) {
    drawn.glyphs.move(stepSource(at));
    moved.push(await step(at, false));
  }
  // The axis rests: the frames after it show tiles again.
  const rested = [await step(STEPS - 1, false, true), await step(STEPS - 1, false, true)];
  paste(moved[30]!, SPAN);
  const { atlas } = drawn.glyphs;
  const used = [atlas.table, atlas.headers, atlas.curves].map((grid) => grid.used * grid.words * 4);
  const sent = [atlas.table, atlas.headers, atlas.curves].map((grid) => grid.data.byteLength);
  Object.assign(window, {
    colorCost: {
      'a font for each step': summary(fonts),
      'one font that moves': { ...summary(moved), bytesUsed: used, bytesSent: sent },
      'after it rests': {
        passes:
          rested.every((each) => each.wrong === 0) && [...held.get(drawn)!].some((tiles) => tiles.tiles.length > 0),
        wrong: rested.map((each) => each.wrong),
      },
    },
  });
}

try {
  await glyph.init();
  await ((search.get('renderer') ?? 'three') === 'three' ? moveInThree() : moveInHost());
} catch (error) {
  Object.assign(window, { colorCost: { failed: String(error instanceof Error ? error.stack : error) } });
}
