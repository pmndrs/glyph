/**
 * Holds Glyph's color glyphs against the browser's own drawing of the same descriptions as a `COLR` version 1 font.
 * The font code of the browser is the reference: it settles what the specification leaves open.
 */
import { path } from '@pmndrs/glyph/shape';
import {
  colorGlyphRecord,
  COMPOSITE_MODES,
  type ColorCommand,
  type ColorGlyphDescription,
  type ColorPaint,
  type ColorStop,
} from '@pmndrs/glyph/color';

import { canvasPixels, ColorDrawing } from './color-draw.ts';
import { colorFont, drawWithFont } from './color-font.ts';
import { GLYPHS, OUTLINES } from './color-fixtures.ts';

/** Puts the baseline on a whole pixel, where the browser puts it anyway. */
const SIZE = 160;
const search = new URLSearchParams(location.search);

const RED = [1, 0, 0, 1] as const;
const GREEN = [0, 0.8, 0, 1] as const;
const BLUE = [0, 0, 1, 1] as const;
const stops = (...colors: ColorStop['color'][]): ColorStop[] =>
  colors.map((color, index) => ({ offset: index / (colors.length - 1), color }));
const glyph = (...commands: ColorCommand[]): ColorGlyphDescription => ({
  unitsPerEm: 1000,
  bounds: [0, -150, 1000, 850],
  clipBox: true,
  commands,
});
const plain = (paint: ColorPaint) => glyph({ do: 'fill', paint });
const linear = (rest: object, ...line: ColorStop[]) =>
  plain({ kind: 'linear', geometry: [300, 350, 700, 350, 300, 750], stops: line, ...rest });
const sweep = (start: number, end: number, extend: 'pad' | 'repeat' | 'reflect' = 'pad') =>
  plain({ kind: 'sweep', geometry: [500, 350, start, end], extend, stops: stops(RED, GREEN, BLUE) });
const radial = (geometry: readonly number[], extend: 'pad' | 'repeat' | 'reflect' = 'pad') =>
  plain({ kind: 'radial', geometry, extend, stops: stops(RED, GREEN, BLUE) });
const inner = stops([1, 0.4, 0.1, 1], [0.2, 0.9, 0.5, 0.3]);

const CASES: Record<string, ColorGlyphDescription> = {
  ...GLYPHS,
  'an outline no mirror maps onto itself': glyph({
    do: 'fill',
    outline: 3,
    paint: { kind: 'linear', geometry: [300, 100, 760, 700, 300 - 600, 100 + 460], stops: stops(RED, BLUE) },
  }),
  'the same outline mirrored': glyph({
    do: 'fill',
    outline: 3,
    transform: [-1, 0, 0, 1, 1000, 0],
    paint: { kind: 'solid', color: GREEN },
  }),
  'a ring wound both ways': glyph({ do: 'fill', outline: 5, paint: { kind: 'solid', color: BLUE } }),
  'the text color in a stop': glyph({
    do: 'fill',
    outline: 0,
    paint: { kind: 'linear', geometry: [100, 350, 900, 350, 100, 1150], stops: stops({ text: 1 }, { text: 0 }) },
  }),
  'linear to a transparent color': linear({}, ...stops(RED, [0, 0, 1, 0])),
  'linear padded': linear({}, ...stops(RED, GREEN, BLUE)),
  'linear repeated': linear({ extend: 'repeat' }, ...stops(RED, GREEN, BLUE)),
  'linear reflected': linear({ extend: 'reflect' }, ...stops(RED, GREEN, BLUE)),
  'linear with stops inside its ends': linear(
    { extend: 'repeat' },
    { offset: 0.25, color: RED },
    { offset: 0.75, color: BLUE },
  ),
  'linear with an edge between stops': linear(
    {},
    { offset: 0, color: RED },
    { offset: 0.5, color: GREEN },
    { offset: 0.5, color: BLUE },
    { offset: 1, color: RED },
  ),
  'linear with all stops at one offset': linear({}, { offset: 0.5, color: RED }, { offset: 0.5, color: BLUE }),
  'linear with one stop': linear({}, { offset: 0.5, color: GREEN }),
  'linear turned by its third point': plain({
    kind: 'linear',
    geometry: [300, 350, 700, 350, 500, 650],
    stops: stops(RED, GREEN, BLUE),
  }),
  'linear without a length': plain({
    kind: 'linear',
    geometry: [300, 350, 300, 350, 300, 750],
    stops: stops(RED, GREEN, BLUE),
  }),
  'linear in a skewed space': plain({
    kind: 'linear',
    geometry: [300, 350, 700, 350, 300, 750],
    transform: [1, 0.4, -0.3, 0.8, 100, -100],
    stops: stops(RED, GREEN, BLUE),
  }),
  'radial between two circles': radial([400, 350, 50, 550, 350, 300]),
  'radial repeated': radial([400, 350, 50, 500, 350, 200], 'repeat'),
  'radial reflected': radial([400, 350, 50, 500, 350, 200], 'reflect'),
  'radial shrinking': radial([500, 350, 300, 500, 350, 50]),
  'radial as a cone': radial([300, 350, 50, 700, 350, 150]),
  'radial as a cone, repeated': radial([300, 350, 50, 700, 350, 150], 'repeat'),
  'radial as a strip': radial([300, 350, 100, 700, 350, 100]),
  'radial with circles that touch': radial([400, 350, 100, 500, 350, 200]),
  'sweep all around': sweep(0, 1),
  'sweep of a quarter, padded': sweep(0.125, 0.375),
  'sweep of a quarter, repeated': sweep(0.125, 0.375, 'repeat'),
  'sweep of a quarter, reflected': sweep(0.125, 0.375, 'reflect'),
  'sweep that ends before it starts, padded': sweep(0.75, 0.25),
  'sweep that ends before it starts, repeated': sweep(0.75, 0.25, 'repeat'),
  'sweep that ends before it starts, reflected': sweep(0.75, 0.25, 'reflect'),
  'sweep that ends where it starts': sweep(0.25, 0.25),
  'sweep that ends where it starts, repeated': sweep(0.25, 0.25, 'repeat'),
};
for (const mode of COMPOSITE_MODES) {
  CASES[`composite ${mode}`] = glyph(
    { do: 'fill', outline: 0, paint: { kind: 'linear', geometry: [100, 350, 900, 350, 100, 1150], stops: inner } },
    { do: 'group', mode },
    {
      do: 'fill',
      outline: 1,
      paint: {
        kind: 'linear',
        geometry: [500, 700, 500, 100, 1100, 700],
        stops: stops([0.1, 0.3, 1, 1], [1, 0.9, 0, 0.4]),
      },
    },
    { do: 'pop' },
  );
}

/** Of 255: how far a pixel may be off where the reference has no edge, and channels that may be off by 64 at one. */
const INSIDE = 12;
const AT_EDGES = 40;
/** Chromium breaks the specification: the first makes an edge at the offset, and the second paints nothing. */
const BROWSER_IS_WRONG = new Set(['linear with all stops at one offset', 'linear without a length']);
/** Eight hard edges through one point, which the browser places up to a pixel elsewhere. */
const MANY_EDGES = new Map([['sweep of a quarter, repeated', 400]]);

/** Color and alpha of a pixel, as they are without the alpha multiplied in. */
const probe = (pixels: Uint8Array, x: number, y: number) => {
  const at = (Math.floor(y * SIZE) * SIZE + Math.floor(x * SIZE)) * 4;
  const alpha = pixels[at + 3]!;
  return [...pixels.subarray(at, at + 3)].map((value) => Math.round((value * 255) / Math.max(alpha, 1))).concat(alpha);
};

/** Pixels beside another color in the reference: an outline or an edge of a gradient, where antialiasing may differ. */
function edges(pixels: Uint8Array): Uint8Array {
  const result = new Uint8Array(SIZE * SIZE);
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      const at = y * SIZE + x;
      for (const [dx, dy] of [
        [1, 0],
        [0, 1],
        [-1, 0],
        [0, -1],
        [1, 1],
        [-1, -1],
        [1, -1],
        [-1, 1],
      ] as const) {
        if (x + dx < 0 || y + dy < 0 || x + dx >= SIZE || y + dy >= SIZE) continue;
        const other = at + dy * SIZE + dx;
        for (let channel = 0; channel < 4; channel += 1) {
          if (Math.abs(pixels[at * 4 + channel]! - pixels[other * 4 + channel]!) > 24) result[at] = 1;
        }
      }
    }
  }
  return result;
}

try {
  const names = Object.keys(CASES);
  const glyphs = Object.values(CASES);
  const drawing = new ColorDrawing(
    { glyph: (index) => colorGlyphRecord(glyphs[index]!), outline: (key) => path(OUTLINES[key]!).segments },
    glyphs.length,
    search.get('backend') === 'webgl',
  );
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
    const edge = edges(theirs);
    let [worst, sum, off] = [0, 0, 0];
    for (let at = 0; at < ours.length; at += 1) {
      const apart = Math.abs(ours[at]! - theirs[at]!);
      sum += apart;
      if (edge[at >> 2] === 0) worst = Math.max(worst, apart);
      else if (apart > 64) off += 1;
    }
    const passes = BROWSER_IS_WRONG.has(name) || (worst <= INSIDE && off <= (MANY_EDGES.get(name) ?? AT_EDGES));
    report[name] = {
      passes,
      worstInside: worst,
      mean: sum / ours.length,
      farAtEdges: off,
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
