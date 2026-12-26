// The scenes the parity proofs draw, their fonts, and one way to draw a scene through Glyph's Three renderer and read
// its pixels back: `typegpu-parity-proof.ts` holds the direct TypeGPU renderer to it, `three-shader-parity-proof.ts`
// holds Three's TypeGPU shaders to its TSL ones.
import {
  bitmap,
  glyph,
  msdf,
  slug,
  span,
  txt,
  type Font,
  type FontFace,
  type FontFaceSelection,
  type TextFlow,
} from '@pmndrs/glyph';
import type { ThreeHandle, ThreeTextMaterial } from '@pmndrs/glyph/three';
import type { TypeGpuTextOptions } from '@pmndrs/glyph/typegpu';
import * as THREE from 'three/webgpu';

import dancingFontUrl from '../fixtures/rendering/dancing-script-mtsdf.font.glb?url';
import devanagariFontUrl from '../fixtures/rendering/noto-sans-devanagari-mtsdf.font.glb?url';
// A Latin subset bake of Inter, against the full-font bake above it.
import interLatinFontUrl from '../../apps/typegpu-hello-world/assets/inter-latin.font.glb?url';
import interBitmapFontUrl from '../fixtures/rendering/inter-bitmap-16-32.font.glb?url';
import interFontUrl from '../fixtures/rendering/inter-mtsdf.font.glb?url';
import interSlugFontUrl from '../fixtures/rendering/inter-slug.font.glb?url';
import showcaseManifest from '../fixtures/rendering/showcase-mtsdf-fixtures-v0.json' with { type: 'json' };
import slugManifest from '../fixtures/rendering/showcase-slug-fixtures-v0.json' with { type: 'json' };
import { ROW_END_TEXTS } from './row-end-coverage';
import { SNAPPED_ROWS } from './snapped-bitmap-rows';
import { fetchAuthenticatedAsset } from './workloads/font-assets/authenticated-asset';
import { loadBenchmarkFont } from './workloads/font-assets/library';

// A row of 832 RGBA pixels is a multiple of 256 bytes, which a texture-to-buffer copy requires.
export const WIDTH = 832;
export const HEIGHT = 600;

type Style = NonNullable<TypeGpuTextOptions['style']>;
export type FontName = 'inter' | 'latin' | 'dancing' | 'devanagari' | 'bitmap' | 'slug';
export type Fonts = Readonly<
  Record<FontName, FontFace<typeof msdf> | FontFace<ReturnType<typeof bitmap>> | FontFace<typeof slug>>
>;
/** `span()` takes a loaded font, not a font face; one text mixes these, so each stands for any of the formats. */
export type SpanFonts = Readonly<
  Record<'inter' | 'dancing' | 'bitmap' | 'slug', Font<typeof msdf | typeof bitmap | typeof slug>>
>;
type TextOptions = TypeGpuTextOptions;
export interface Item extends Pick<TextOptions, 'layout' | 'constraints' | 'flow'> {
  readonly font: FontName;
  readonly text: string;
  /** Formatted content drawn instead of `text`; its spans name the fonts of the page. */
  readonly rich?: (fonts: SpanFonts) => TextOptions['text'];
  readonly x: number;
  readonly y: number;
  readonly style: Style;
}
export interface Scene {
  readonly items: readonly Item[];
  /** A perspective camera over a rotated plane instead of the pixel-aligned orthographic view. */
  readonly perspective?: boolean;
  /** Under `perspective`, the page's turn about its centre in place of the usual one, and whether it is mirrored in x. */
  readonly pose?: { readonly rotation: readonly [number, number, number]; readonly mirrored?: boolean };
  /**
   * TypeGPU only: mount this many items and draw, then add the rest 16 at a time with a shape and a frame after
   * each group, crossing every capacity step on the way. Three renders the final set.
   */
  readonly grownFrom?: number;
  /**
   * TypeGPU only: mount every item displaced by this offset and draw, then move all of them a step per frame for 12
   * frames (one shape() halfway) to their positions. Three renders the final positions.
   */
  readonly movedFrom?: readonly [number, number];
  /**
   * TypeGPU only: mount every item with its first character, then reveal each text over 6 frames (shape and frame
   * after each step), so glyphs nothing has drawn arrive frame by frame. Three renders the full texts.
   */
  readonly arriving?: boolean;
  /** Both renderers keep only the true-distance channel of the MSDF atlas (`msdfAtlas: 'sdf'`). */
  readonly sdf?: boolean;
  /** Both renderers sample Bitmap pages with the nearest texel (`bitmapFilter: 'nearest'`). */
  readonly nearest?: boolean;
  /** Both renderers draw MSDF text with the small-text filter (`msdfMinification: true`). */
  readonly minification?: boolean;
  /** TypeGPU only: draw through the programs that publish glyph info. */
  readonly glyphInfo?: boolean;
  /** Every text of both renderers is constructed with `pixelSnapping: true`. */
  readonly snapped?: boolean;
}

/** Two rows of 200 px glyphs; see the `msdf-row-end` and `slug-row-end` scenes. */
function rowEndScene(font: FontName): Scene {
  return {
    items: ROW_END_TEXTS.map((text, index) => ({
      font,
      text,
      x: 16,
      y: 16 + index * 280,
      style: { fontSize: 200, color: '#ffffff' },
    })),
  };
}

export const SAMPLE = 'Glyph Ag fj Wy @%';
export const DEVANAGARI = 'नमस्ते दुनिया, हिन्दी क्षत्रिय';

function fxScene(only?: 'plain' | 'outline' | 'shadow' | 'both'): Scene {
  const items: Item[] = [];
  let y = 6;
  for (const size of [6, 9, 12, 16, 24, 40, 64]) {
    const outline = { color: '#ff3030', width: size / 16 };
    const thin = { color: '#ffb000', width: size / 40 };
    const near = { color: '#3060ff', offset: [size / 20, size / 24] as const };
    const far = { color: '#30c060', offset: [-size / 6, size / 5] as const };
    const add = (style: Style, column: number): void => {
      items.push({ font: 'inter', text: SAMPLE, x: 8 + size * column, y, style: { fontSize: size, ...style } });
    };
    const base = { color: '#ffffff' };
    if (only === undefined) {
      add(base, 0);
      add({ ...base, outline }, 9);
      add({ ...base, outline, shadow: near }, 18);
      add({ ...base, shadow: far }, 27);
    } else if (only === 'plain') {
      add(base, 0);
      add({ color: '#80c0ff', opacity: 0.6 }, 9);
    } else if (only === 'outline') {
      add({ ...base, outline }, 0);
      add({ ...base, outline: thin }, 9);
    } else if (only === 'shadow') {
      add({ ...base, shadow: far }, 0);
      add({ ...base, shadow: near }, 9);
    } else {
      add({ ...base, outline, shadow: near }, 0);
      add({ ...base, outline: thin, shadow: far }, 9);
    }
    y += size * 1.5 + 4;
  }
  return { items };
}

/** Fill, outline and shadow at the sizes the small-text MSDF filter is for, all below the atlas size. */
function smallScene(left = 8, top = 8.3): Scene {
  const items: Item[] = [];
  // Off the pixel grid: at whole positions some of these quads' edges fall exactly on pixel centres, which PixiJS 3D's
  // y-flipped WebGL path gives to the other row.
  let y = top;
  for (const size of [8, 12, 16, 20]) {
    // An outline inside the baked distance range; `msdf-outline-limit` holds the ones at and past it.
    const outline = { color: '#ff3030', width: size / 32 };
    items.push({ font: 'inter', text: SAMPLE, x: left, y, style: { fontSize: size, color: '#ffffff' } });
    items.push({
      font: 'inter',
      text: SAMPLE,
      x: left + size * 11,
      y,
      style: { fontSize: size, color: '#ffffff', outline },
    });
    y += size * 1.5 + 4;
    const shadow = { color: '#3060ff', offset: [size / 20, size / 24] as const };
    items.push({ font: 'inter', text: SAMPLE, x: left, y, style: { fontSize: size, color: '#ffffff', shadow } });
    items.push({
      font: 'inter',
      text: SAMPLE,
      x: left + size * 11,
      y,
      style: { fontSize: size, color: '#ffffff', outline, shadow },
    });
    y += size * 1.5 + 4;
  }
  return { items, minification: true };
}

/** Outlines at and past the reach of the baked distance field, where only a saturated distance is left. */
function outlineLimitScene(): Scene {
  const items: Item[] = [];
  let y = 8.3;
  // Size and outline width: 1/16 of the size is the baked reach, and 1/8 is well past it.
  for (const [size, width] of [
    [8, 8 / 16],
    [12, 12 / 16],
    [12, 1],
    [16, 16 / 16],
    [32, 32 / 16],
    [48, 48 / 16],
    [32, 32 / 8],
  ] as const) {
    const style = { fontSize: size, color: '#ffffff', outline: { color: '#ff3030', width } };
    // `Wy` and `fj` overlap their neighbors, whose quads must not paint over them.
    items.push({ font: 'inter', text: 'Wy fj Ag @%', x: 8.3, y, style });
    y += size * 1.5 + 4;
  }
  return { items };
}

/** The small text near the page centre, turned about it, so every turn keeps it on screen. */
function posedScene(pose: NonNullable<Scene['pose']>): Scene {
  return { ...smallScene(200, 230), perspective: true, pose };
}

export function labelScene(count: number, font: FontName = 'inter'): Scene {
  const items: Item[] = [];
  const columns = 25;
  for (let index = 0; index < count; index += 1) {
    items.push({
      font,
      text: `Label ${String(index)}`,
      x: 2 + (index % columns) * 32,
      y: 1 + Math.floor(index / columns) * 14.9,
      style: { fontSize: 7 + (index % 5), color: '#ffffff' },
    });
  }
  return { items };
}

/**
 * Overlapping labels where plain ones alternate with outlined, shadowed and both: a batch splits into a draw per
 * run of one effect program, and later labels must still paint over earlier ones.
 */
function mixedLabelScene(): Scene {
  const styles: readonly Style[] = [
    {},
    {},
    { outline: { color: '#ff3030', width: 0.6 } },
    {},
    { shadow: { color: '#3060ff', offset: [1.2, 1.2] } },
    { outline: { color: '#ffb000', width: 0.5 }, shadow: { color: '#30c060', offset: [-1, 1.5] } },
  ];
  return {
    items: Array.from({ length: 240 }, (_, index) => ({
      font: 'inter' as const,
      text: `Mixed ${String(index)}`,
      x: 4 + (index % 20) * 40,
      y: 4 + Math.floor(index / 20) * 11,
      style: { fontSize: 14, color: index % 2 === 0 ? '#ffffff' : '#80c0ff', ...styles[index % styles.length]! },
    })),
  };
}

/** Every printable ASCII glyph in two fonts at several sizes and effects, revealed over several frames. */
function arrivingScene(font: (index: number) => FontName = (index) => (index % 2 === 0 ? 'inter' : 'dancing')): Scene {
  const lines = [
    'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
    'abcdefghijklmnopqrstuvwxyz',
    '0123456789 !"#$%&\'()*+,-./:;<=>?@[]^_`{|}~',
  ];
  const items: Item[] = [];
  let y = 6;
  for (const [index, size] of [14, 22, 34, 48].entries()) {
    for (const text of lines) {
      const effects = font(index) !== 'slug';
      items.push({
        font: font(index),
        text,
        x: 8,
        y,
        style: {
          fontSize: size,
          color: '#ffffff',
          ...(effects && index === 2 ? { outline: { color: '#ff3030', width: size / 24 } } : {}),
          ...(effects && index === 3 ? { shadow: { color: '#3060ff', offset: [size / 20, size / 20] as const } } : {}),
        },
      });
      y += size * 1.2 + 2;
    }
  }
  return { items, arriving: true };
}

function snappedBitmapItems(): Item[] {
  const items: Item[] = [];
  for (const { x: left, y } of SNAPPED_ROWS) {
    items.push({
      font: 'bitmap',
      text: 'Snapped 16 px: Glyph Ag fj Wy',
      x: left,
      y,
      style: { fontSize: 16 },
    });
    items.push({ font: 'bitmap', text: 'Snapped 32 px: Ag', x: left, y: y + 24, style: { fontSize: 32 } });
    items.push({
      font: 'bitmap',
      text: 'Label 0123',
      x: left + 410,
      y,
      style: { fontSize: 16, color: '#80c0ff', opacity: 0.6 },
    });
  }
  return items;
}

const ESSAY =
  'Text flows through its regions in order and around the shapes cut out of them. Each line asks how much of the ' +
  'region is free at its height, so a shape in the middle splits the line in two and one at an edge shortens it. ' +
  'When a region is full the next line starts the next one, and the paragraph stays a single text.';

/** Two regions with a disc and a corner cut out of them, in each raster format. */
function flowScene(): Scene {
  const disc = Array.from({ length: 24 }, (_, index) => {
    const turn = (index / 24) * Math.PI * 2;
    return [120 + Math.cos(turn) * 44, 92 + Math.sin(turn) * 44] as const;
  });
  return {
    items: (['inter', 'bitmap', 'slug'] as const).map((font, index) => ({
      font,
      text: ESSAY,
      x: 10.3 + index * 272,
      y: 12.4,
      style: { fontSize: 16, color: index === 1 ? '#80c0ff' : '#ffffff' },
      layout: { overflow: 'clip' },
      flow: {
        regions: [
          {
            key: 'disc',
            shape: { kind: 'rectangle', bounds: [0, 0, 240, 190] },
            exclusions: [
              { key: 'disc', shape: { kind: 'polygon', vertices: disc }, wrapSide: 'both', marginInline: 4 },
            ],
          },
          {
            key: 'corner',
            shape: { kind: 'rectangle', bounds: [20, 220, 240, 560] },
            exclusions: [{ key: 'corner', shape: { kind: 'rectangle', bounds: [140, 220, 240, 280] } }],
          },
        ],
      },
    })),
  };
}

/** Spans that change colour, size, spacing, opacity, effects and font (so raster format) inside one paragraph. */
function spanScene(): Scene {
  const rich = (fonts: SpanFonts): TextOptions['text'] => {
    const red = span({ color: '#ff3030' });
    const large = span({ fontSize: 34, color: '#ffb000' });
    const spaced = span({ letterSpacing: 4, opacity: 0.55 });
    const outlined = span(fonts.inter, { fontSize: 30, outline: { color: '#3060ff', width: 1.5 } });
    const shadowed = span(fonts.dancing, { fontSize: 36, shadow: { color: '#30c060', offset: [2, 2] } });
    const curves = span(fonts.slug, { fontSize: 30 });
    const strike = span(fonts.bitmap, { fontSize: 16, color: '#80c0ff' });
    return txt`One ${red`paragraph`} with ${large`large ${red`and red`} letters`}, ${spaced`spacing`}, ${outlined`an outline`}, ${shadowed`a shadow`}, ${curves`curves`} and ${strike`a bitmap strike`}, wrapped as one text.`;
  };
  const base = { text: '', rich, layout: { wrap: 'word' } } as const;
  return {
    items: (['inter', 'slug', 'bitmap'] as const).map((font, index) => ({
      ...base,
      font,
      x: 12.3,
      y: 10.4 + index * 195,
      style: { fontSize: 22, color: '#ffffff' },
      constraints: { width: { mode: 'exact', size: 560 + index * 90 } },
    })),
  };
}

/** Every decoration line on every raster format, over wrapped lines, spans and an effect, and translucent. */
function decorationScene(): Scene {
  const items: Item[] = [];
  for (const [index, font] of (['inter', 'bitmap', 'slug'] as const).entries()) {
    const x = 10.3 + index * 274;
    items.push(
      {
        font,
        text: 'Underlined, then wrapped onto more lines: gypq',
        x,
        y: 8.4,
        style: { fontSize: 24, color: '#ffffff', decoration: { underline: true } },
        layout: { wrap: 'word' },
        constraints: { width: { mode: 'exact', size: 250 } },
      },
      {
        font,
        text: 'All three gypq',
        x,
        y: 130.4,
        style: {
          fontSize: 32,
          color: '#80c0ff',
          decoration: { underline: true, overline: true, lineThrough: true, color: '#ff3030' },
        },
        layout: { wrap: 'none' },
      },
      {
        font,
        text: 'Thick and translucent',
        x,
        y: 200.4,
        style: {
          fontSize: 22,
          color: '#ffffff',
          opacity: 0.5,
          decoration: { underline: true, lineThrough: true, color: '#ffb00080', thickness: 5, offset: 4 },
        },
        layout: { wrap: 'none' },
      },
      {
        font,
        text: '',
        rich: (fonts) =>
          txt`A ${span({ decoration: { underline: true }, color: '#30c060' })`linked`} word, a ${span(fonts.slug, {
            fontSize: 30,
            decoration: { lineThrough: true, color: '#ff3030' },
          })`struck`} one and ${span(fonts.inter, {
            decoration: { underline: true },
            outline: { color: '#3060ff', width: 1 },
          })`an outlined`} one.`,
        x,
        y: 260.4,
        style: { fontSize: 24, color: '#ffffff' },
        layout: { wrap: 'word' },
        constraints: { width: { mode: 'exact', size: 250 } },
      },
    );
  }
  return { items };
}

export const scenes: Readonly<Record<string, Scene>> = {
  flow: flowScene(),
  spans: spanScene(),
  decorations: decorationScene(),
  // A rectangle has hard edges, and at its first position one pixel centre fell on one within float error, where each
  // renderer's own projection rounds its own way. A fraction of a pixel keeps centres off every edge.
  'decorations-persp': {
    items: decorationScene().items.map((item) => ({ ...item, x: item.x + 0.27, y: item.y + 0.19 })),
    perspective: true,
  },
  // A snapped line keeps a whole-pixel distance from its line's snapped baseline, at every fractional position.
  'snapped-decorations': {
    items: snappedBitmapItems().map((item) => ({
      ...item,
      style: { ...item.style, decoration: { underline: true, lineThrough: true, color: '#ff3030' } },
    })),
    snapped: true,
  },
  one: { items: [{ font: 'inter', text: 'Hello, TypeGPU!', x: 24, y: 40, style: { fontSize: 72, color: '#ffffff' } }] },
  fx: fxScene(),
  'fx-plain': fxScene('plain'),
  'fx-outline': fxScene('outline'),
  'fx-shadow': fxScene('shadow'),
  'fx-both': fxScene('both'),
  'fx-persp': { ...fxScene(), perspective: true },
  devanagari: {
    items: [14, 24, 40, 72].flatMap((size, index) => {
      const y = 10 + [0, 34, 86, 170][index]!;
      const base = { fontSize: size, color: '#ffffff', language: 'hi' } as const;
      return [
        { font: 'devanagari', text: DEVANAGARI, x: 10, y, style: base },
        {
          font: 'devanagari',
          text: DEVANAGARI,
          x: 410,
          y,
          style: {
            ...base,
            outline: { color: '#ff3030', width: size / 24 },
            shadow: { color: '#3060ff', offset: [size / 16, size / 16] },
          },
        },
      ] satisfies Item[];
    }),
  },
  labels: labelScene(1000),
  // Doubling past 1,000 labels reallocates the lanes and the session placement table.
  'labels-grown': {
    items: [
      ...labelScene(1000).items,
      ...labelScene(1000).items.map((item) => ({ ...item, x: item.x + 13, y: item.y + 5 })),
    ],
    grownFrom: 1000,
  },
  'labels-moving': { ...labelScene(200), movedFrom: [-37, -11] },
  'labels-mixed': mixedLabelScene(),
  'glyphs-arriving': arrivingScene(),
  'fx-sdf': { ...fxScene(), sdf: true },
  'arriving-sdf': { ...arrivingScene(), sdf: true },
  // Slug batches like MSDF: one draw per buffer set, growth past 1,000 labels included.
  slug: {
    items: [
      ...[9, 14, 24, 40, 64].map((size, index) => ({
        font: 'slug' as const,
        text: 'Slug Ag fj Wy 0123',
        x: 10,
        y: 10 + [0, 14, 34, 66, 116][index]!,
        style: { fontSize: size, color: index % 2 === 0 ? '#ffffff' : '#80c0ff' },
      })),
      ...labelScene(200, 'slug').items.map((item) => ({ ...item, y: item.y + 200 })),
    ],
  },
  // Glyphs with a curve that ends on the last texel of a curve row. The driver holds Slug to MSDF on this pair.
  'msdf-row-end': rowEndScene('inter'),
  'msdf-outline-limit': outlineLimitScene(),
  'msdf-outline-limit-filtered': { ...outlineLimitScene(), minification: true },
  'msdf-small': smallScene(),
  'msdf-small-sdf': { ...smallScene(), sdf: true },
  'msdf-small-info': { ...smallScene(), glyphInfo: true },
  'msdf-small-tilted': posedScene({ rotation: [-1.1, 0.5, 0] }),
  'msdf-small-turned': posedScene({ rotation: [0, 0, 0.5] }),
  'msdf-small-mirrored': posedScene({ rotation: [0, 0, 0], mirrored: true }),
  'slug-row-end': rowEndScene('slug'),
  // Glyphs arrive over six frames, fill only (Slug draws no effects): band curves become resident across frames and grow past several
  // doublings of the resident texture.
  'slug-arriving': arrivingScene(() => 'slug'),
  // The same text drawn in one frame, so the arriving capture can be compared with it.
  'slug-arrived': { items: arrivingScene(() => 'slug').items },
  'slug-labels': labelScene(1000, 'slug'),
  'slug-labels-grown': {
    items: [
      ...labelScene(1000, 'slug').items,
      ...labelScene(1000, 'slug').items.map((item) => ({ ...item, x: item.x + 13, y: item.y + 5 })),
    ],
    grownFrom: 1000,
  },
  bitmap: {
    items: [
      { font: 'bitmap', text: 'Bitmap strike 16 px: Glyph Ag fj Wy', x: 10, y: 10, style: { fontSize: 16 } },
      { font: 'bitmap', text: 'Bitmap strike 32 px: Glyph Ag', x: 10, y: 40, style: { fontSize: 32 } },
      { font: 'bitmap', text: 'Scaled 24 px #80c0ff', x: 10, y: 90, style: { fontSize: 24, color: '#80c0ff' } },
      ...labelScene(200).items.map((item) => ({ ...item, font: 'bitmap' as const, y: item.y + 140 })),
    ],
  },
  // Pixel-art reading of the same strikes, magnified (1.5x, 2x, 3x), minified and at 1:1. Nearest sampling picks a
  // texel by convention where a pixel centre lies exactly on a texel edge (Three's WebGPU texel load floors, a
  // sampler rounds in fixed point), and these strikes' quads sit on half pixels, so every text is moved 0.3 px on
  // both axes to keep pixel centres off texel edges at each of these scales.
  // Pixel-snapped strikes at their own sizes (1:1), on whole-pixel positions and at fractional ones: snapping rounds
  // every quad corner onto the pixel grid, so both filters read whole texels. The same items under both filters; the
  // proof holds each to Three with no pixel over the tolerance.
  'snapped-bitmap': { items: snappedBitmapItems(), snapped: true },
  'snapped-bitmap-nearest': { items: snappedBitmapItems(), snapped: true, nearest: true },
  'bitmap-nearest': {
    nearest: true,
    items: [
      { font: 'bitmap', text: 'Nearest 16 px: Glyph Ag fj Wy', x: 10, y: 10, style: { fontSize: 16 } },
      { font: 'bitmap', text: 'Nearest 32 px: Glyph Ag', x: 10, y: 34, style: { fontSize: 32 } },
      { font: 'bitmap', text: 'Scaled 24 px: Glyph Ag', x: 10, y: 80, style: { fontSize: 24 } },
      { font: 'bitmap', text: 'Scaled 48 px', x: 10, y: 112, style: { fontSize: 48 } },
      { font: 'bitmap', text: 'Scaled 96 px', x: 10, y: 170, style: { fontSize: 96, color: '#80c0ff' } },
      { font: 'bitmap', text: 'Shrunk 12 px: Glyph Ag fj Wy', x: 10, y: 300, style: { fontSize: 12 } },
    ].map((item) => ({ ...item, font: 'bitmap' as const, x: item.x + 0.3, y: item.y + 0.3 })),
  },
};

/** Loads every font the scenes name, once `glyph.init()` has run. */
export async function loadSceneFonts(): Promise<{ readonly fonts: Fonts; readonly spanFonts: SpanFonts }> {
  const manifest = (fixture: string) => {
    const found = showcaseManifest.artifacts.find((artifact) => artifact.fontFixture === fixture);
    if (found === undefined) throw new Error(`MTSDF fixture manifest for ${fixture} is missing`);
    return found;
  };
  const fixtureFont = async (url: string, fixture: string) =>
    new Blob([await fetchAuthenticatedAsset(url, manifest(fixture), `${fixture} MTSDF fixture`)], {
      type: 'model/gltf-binary',
    });
  const slugFixture = slugManifest.artifacts.find((artifact) => artifact.fontFixture === 'inter');
  if (slugFixture === undefined) throw new Error('Slug fixture manifest for inter is missing');
  const slugFont = new Blob([await fetchAuthenticatedAsset(interSlugFontUrl, slugFixture, 'inter Slug fixture')], {
    type: 'model/gltf-binary',
  });
  const fonts: Fonts = {
    inter: glyph.fontFace(await fixtureFont(interFontUrl, 'inter'), { format: msdf }),
    latin: glyph.fontFace(interLatinFontUrl, { format: msdf }),
    dancing: glyph.fontFace(await fixtureFont(dancingFontUrl, 'dancing-script'), { format: msdf }),
    devanagari: glyph.fontFace(await fixtureFont(devanagariFontUrl, 'noto-sans-devanagari'), { format: msdf }),
    bitmap: glyph.fontFace(interBitmapFontUrl, { format: bitmap({ strikes: [16, 32] }) }),
    slug: glyph.fontFace(slugFont, { format: slug }),
  };
  await Promise.all(Object.values(fonts).map((font) => font.load()));
  const [spanInter, spanDancing, spanBitmap, spanSlug] = await Promise.all([
    loadBenchmarkFont({ baked: interFontUrl }, msdf),
    loadBenchmarkFont({ baked: dancingFontUrl }, msdf),
    loadBenchmarkFont({ baked: interBitmapFontUrl }, bitmap({ strikes: [16, 32] })),
    loadBenchmarkFont({ baked: interSlugFontUrl }, slug),
  ]);
  const spanFonts: SpanFonts = { inter: spanInter, dancing: spanDancing, bitmap: spanBitmap, slug: spanSlug };
  return { fonts, spanFonts };
}

/** What an item asks of either renderer, besides its font and where it goes. */
export const sceneContent = (
  item: Item,
  spanFonts: SpanFonts,
): Pick<TextOptions, 'text' | 'style' | 'layout' | 'constraints'> & { readonly flow?: TextFlow } => ({
  text: item.rich === undefined ? item.text : item.rich(spanFonts),
  style: item.style,
  layout: item.layout ?? { wrap: 'none' },
  ...(item.constraints === undefined ? {} : { constraints: item.constraints }),
  ...(item.flow === undefined ? {} : { flow: item.flow }),
});

export interface ThreeSceneRenderer {
  readonly renderer: THREE.WebGPURenderer;
  readonly target: THREE.RenderTarget;
  /** One unit per pixel, y down from the top left. */
  readonly pixelCamera: THREE.OrthographicCamera;
  /** Draws `scene` through `handle`; `clip` is the matrix from page coordinates to clip space. */
  capture(
    scene: Scene,
    handle: ThreeHandle,
    material?: ThreeTextMaterial,
  ): Promise<{ readonly pixels: Uint8Array; readonly clip: THREE.Matrix4 }>;
}

export async function createThreeSceneRenderer(
  { fonts, spanFonts }: { readonly fonts: Fonts; readonly spanFonts: SpanFonts },
  forceWebGL = false,
): Promise<ThreeSceneRenderer> {
  // Three renders into an 8-bit linear target with no output transform, so both paths store linear blends.
  const canvas = document.querySelector<HTMLCanvasElement>('#canvas')!;
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: false, forceWebGL });
  renderer.setSize(WIDTH, HEIGHT, false);
  renderer.setPixelRatio(1);
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  await renderer.init();
  const target = new THREE.RenderTarget(WIDTH, HEIGHT, {
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    depthBuffer: false,
  });
  target.texture.colorSpace = THREE.NoColorSpace;
  renderer.setRenderTarget(target);
  renderer.setClearColor(0x000000, 1);

  const pixelCamera = new THREE.OrthographicCamera(0, WIDTH, 0, -HEIGHT, 0.1, 10);
  pixelCamera.position.z = 1;
  const perspectiveCamera = new THREE.PerspectiveCamera(50, WIDTH / HEIGHT, 10, 4000);
  perspectiveCamera.position.set(WIDTH / 2 + 60, -HEIGHT / 2 - 40, 640);
  perspectiveCamera.lookAt(WIDTH / 2, -HEIGHT / 2, 0);

  /** The object texts are added to, in page coordinates; under perspective the page turns about its centre. */
  const page = (world: THREE.Scene, scene: Scene): THREE.Object3D => {
    if (scene.perspective !== true) return world;
    const plane = new THREE.Group();
    plane.position.set(WIDTH / 2, -HEIGHT / 2, 0);
    plane.rotation.set(...(scene.pose?.rotation ?? [-0.5, 0.45, 0.08]));
    if (scene.pose?.mirrored === true) plane.scale.x = -1;
    const sheet = new THREE.Group();
    sheet.position.set(-WIDTH / 2, HEIGHT / 2, 0);
    plane.add(sheet);
    world.add(plane);
    return sheet;
  };

  const capture: ThreeSceneRenderer['capture'] = async (scene, handle, material) => {
    const world = new THREE.Scene();
    const sheet = page(world, scene);
    const texts: { removeFromParent(): unknown; dispose(): void }[] = [];
    try {
      for (const item of scene.items) {
        const text = handle.createText({
          font: fonts[item.font] as FontFaceSelection<typeof msdf | typeof bitmap | typeof slug>,
          ...sceneContent(item, spanFonts),
          ...(material === undefined ? {} : { material }),
          ...(scene.snapped === true ? { pixelSnapping: true } : {}),
        });
        text.position.set(item.x, -item.y, 0);
        sheet.add(text);
        texts.push(text);
      }
      const camera = scene.perspective === true ? perspectiveCamera : pixelCamera;
      glyph.shape();
      renderer.render(world, camera);
      const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, WIDTH, HEIGHT);
      world.updateMatrixWorld(true);
      const clip = new THREE.Matrix4()
        .multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
        .multiply(sheet.matrixWorld);
      return { pixels: new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength).slice(), clip };
    } finally {
      for (const text of texts) {
        text.removeFromParent();
        text.dispose();
      }
      glyph.shape();
    }
  };
  return { renderer, target, pixelCamera, capture };
}

/** RGBA rows to a PNG file, base64. */
export async function rgbaToPng(rgba: string, width: number, height: number): Promise<string> {
  const surface = new OffscreenCanvas(width, height);
  const context = surface.getContext('2d')!;
  context.putImageData(new ImageData(new Uint8ClampedArray(unbase64(rgba)), width, height), 0, 0);
  const blob = await surface.convertToBlob({ type: 'image/png' });
  return base64(new Uint8Array(await blob.arrayBuffer()));
}
export function base64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}
export function unbase64(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
