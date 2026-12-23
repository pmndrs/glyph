/** Color glyphs described by hand, in a 1000-unit em with y up. The browser draws the same descriptions as reference. */
import { path } from '@pmndrs/glyph/shape';
import {
  colorGlyphRecord,
  type ColorCommand,
  type ColorGlyphDescription,
  type ColorGlyphSource,
} from '@pmndrs/glyph/color';

/** SVG path data, in font units and so with y up, for each outline key. */
export const OUTLINES: readonly string[] = [
  // 0: a disc, 1: a blob, 2: a small disc, 3: a leaf that no mirror maps onto itself, 4: a bar, 5: a ring
  'M900 350A400 400 0 1 1 100 350A400 400 0 1 1 900 350Z',
  'M500 700C650 720 800 600 780 430C770 300 690 240 560 230C400 215 260 260 230 400C200 560 330 690 500 700Z',
  'M560 350A60 60 0 1 1 440 350A60 60 0 1 1 560 350Z',
  'M300 100C300 400 420 620 760 700C740 520 700 380 560 300C500 265 380 240 340 100Z',
  'M250 300H750V400H250Z',
  'M850 350A350 350 0 1 1 150 350A350 350 0 1 1 850 350ZM700 350A200 200 0 1 0 300 350A200 200 0 1 0 700 350Z',
];

type Rgba = readonly [number, number, number, number];
const hue = (turn: number, alpha = 1): Rgba => {
  const channel = (shift: number) => 0.5 + 0.45 * Math.cos((turn + shift) * 2 * Math.PI);
  return [channel(0), channel(1 / 3), channel(2 / 3), alpha];
};

/** Small layers on a face, like the eyes, cheeks and highlights of an emoji. */
function detail(index: number, alpha: number): ColorCommand {
  const angle = index * 2.4;
  const reach = 60 + (index % 5) * 55;
  const size = 0.35 + (index % 4) * 0.2;
  const outline = 1 + (index % 4);
  const transform = [
    Math.cos(angle) * size,
    Math.sin(angle) * size,
    -Math.sin(angle) * size,
    Math.cos(angle) * size,
    500 + Math.cos(angle) * reach - 500 * size * (Math.cos(angle) - Math.sin(angle)) + 75 * size,
    350 + Math.sin(angle) * reach - 350 * size * (Math.cos(angle) + Math.sin(angle)),
  ] as const;
  const from = { offset: 0, color: hue(index * 0.13, alpha) };
  const to = { offset: 1, color: hue(index * 0.13 + 0.3, alpha) };
  return {
    do: 'fill',
    outline,
    transform,
    paint:
      index % 3 === 0
        ? { kind: 'solid', color: hue(index * 0.17, alpha) }
        : index % 3 === 1
          ? { kind: 'linear', geometry: [300, 200, 700, 500, 100, 1400 / 3], stops: [from, to] }
          : { kind: 'radial', geometry: [500, 350, 0, 500, 350, 380], stops: [from, to] },
  };
}

const face: ColorCommand = {
  do: 'fill',
  outline: 0,
  paint: {
    kind: 'radial',
    geometry: [420, 480, 0, 500, 350, 420],
    stops: [
      { offset: 0, color: [1, 0.95, 0.5, 1] },
      { offset: 0.6, color: [1, 0.8, 0.2, 1] },
      { offset: 1, color: [0.9, 0.5, 0.1, 1] },
    ],
  },
};
const details = (from: number, count: number, alpha = 1): ColorCommand[] =>
  Array.from({ length: count }, (_, index) => detail(from + index, alpha));

const glyph = (commands: readonly ColorCommand[]): ColorGlyphDescription => ({
  unitsPerEm: 1000,
  bounds: [0, -150, 1000, 850],
  clipBox: true,
  commands,
});

/** `flat` has eight layers, as many emoji do; the other two have thirty. */
export const GLYPHS = {
  flat: glyph([face, ...details(0, 7)]),
  layers: glyph([face, ...details(0, 29)]),
  nested: glyph([
    face,
    ...details(0, 8),
    { do: 'clip', outline: 0 },
    ...details(8, 6),
    { do: 'group', mode: 'multiply' },
    ...details(14, 4),
    { do: 'group', mode: 'source-in' },
    ...details(18, 3),
    { do: 'pop' },
    { do: 'pop' },
    { do: 'pop' },
    { do: 'group', mode: 'screen' },
    { do: 'clip', outline: 5 },
    ...details(21, 4, 0.6),
    { do: 'pop' },
    { do: 'pop' },
    ...details(25, 4),
  ]),
} as const;
export type GlyphName = keyof typeof GLYPHS;
export const GLYPH_NAMES = Object.keys(GLYPHS) as GlyphName[];

export const source: ColorGlyphSource = {
  glyph: (index) => {
    const name = GLYPH_NAMES[index];
    return name === undefined ? undefined : colorGlyphRecord(GLYPHS[name]);
  },
  outline: (key) => path(OUTLINES[key]!).segments,
};
