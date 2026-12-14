// Real-device proof for the direct TypeGPU renderer: the same scenes through `@pmndrs/glyph/typegpu` and through the
// Three MSDF path at the same camera, read back as pixels, plus draw/bind-group/upload counters and frame timings.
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
import { decorationSchema } from '@pmndrs/glyph/core';
import { defineTextMaterial, defineThreeConfig } from '@pmndrs/glyph/three';
import {
  defineTypeGpuConfig,
  type TypeGpuHandle,
  type TypeGpuText,
  type TypeGpuTextOptions,
} from '@pmndrs/glyph/typegpu';
import * as TSL from 'three/tsl';
import * as THREE from 'three/webgpu';
import tgpu, { d, std } from 'typegpu';

import dancingFontUrl from '../fixtures/rendering/dancing-script-mtsdf.font.glb.gz?url';
import devanagariFontUrl from '../fixtures/rendering/noto-sans-devanagari-mtsdf.font.glb.gz?url';
// A Latin subset bake of Inter, against the full-font bake above it.
import interLatinFontUrl from '../../apps/typegpu-hello-world/assets/inter-latin.font.glb?url';
import interBitmapFontUrl from '../fixtures/rendering/inter-bitmap-16-32.font.glb?url';
import interFontUrl from '../fixtures/rendering/inter-mtsdf.font.glb.gz?url';
import interSlugFontUrl from '../fixtures/rendering/inter-slug.font.glb.gz?url';
import showcaseManifest from '../fixtures/rendering/showcase-mtsdf-fixtures-v0.json' with { type: 'json' };
import slugManifest from '../fixtures/rendering/showcase-slug-fixtures-v0.json' with { type: 'json' };
import type { Counters, FontCost, GlyphInfoProof, ParityPerf, ParityProof } from './typegpu-parity-contract';
import { ROW_END_TEXTS } from './row-end-coverage';
import { SNAPPED_ROWS } from './snapped-bitmap-rows';
import { fetchAuthenticatedGzipAsset } from './workloads/font-assets/authenticated-gzip';
import { loadBenchmarkFont } from './workloads/font-assets/library';

// A row of 832 RGBA pixels is a multiple of 256 bytes, which a texture-to-buffer copy requires.
const WIDTH = 832;
const HEIGHT = 600;
/** The glyph-info callbacks shrink every glyph to this about its origin and drop odd-indexed glyphs this far. */
const FACTS_SCALE = 0.75;
const FACTS_DROP = 26;
/** Pixels a drawn glyph must show with its own index and origin; a thin stem at the smallest size has more. */
const FACTS_MINIMUM_PIXELS = 6;

type Style = NonNullable<TypeGpuTextOptions['style']>;
type FontName = 'inter' | 'latin' | 'dancing' | 'devanagari' | 'bitmap' | 'slug';
type Fonts = Readonly<
  Record<FontName, FontFace<typeof msdf> | FontFace<ReturnType<typeof bitmap>> | FontFace<typeof slug>>
>;
/** `span()` takes a loaded font, not a font face; one text mixes these, so each stands for any of the formats. */
type SpanFonts = Readonly<
  Record<'inter' | 'dancing' | 'bitmap' | 'slug', Font<typeof msdf | typeof bitmap | typeof slug>>
>;
type TextOptions = TypeGpuTextOptions;
interface Item extends Pick<TextOptions, 'layout' | 'constraints' | 'flow'> {
  readonly font: FontName;
  readonly text: string;
  /** Formatted content drawn instead of `text`; its spans name the fonts of the page. */
  readonly rich?: (fonts: SpanFonts) => TextOptions['text'];
  readonly x: number;
  readonly y: number;
  readonly style: Style;
}
interface Scene {
  readonly items: readonly Item[];
  /** A perspective camera over a rotated plane instead of the pixel-aligned orthographic view. */
  readonly perspective?: boolean;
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

const counters = emptyCounters();
installCounters();
window.typegpuParity = start();

function emptyCounters(): Counters {
  return {
    draws: 0,
    setBindGroup: 0,
    setPipeline: 0,
    setVertexBuffer: 0,
    createBindGroup: 0,
    createBuffer: 0,
    createTexture: 0,
    createShaderModule: 0,
    createRenderPipeline: 0,
    writeBuffer: 0,
    writeBufferBytes: 0,
    writeTexture: 0,
    writeTextureBytes: 0,
    bufferBytes: 0,
    textureBytes: 0,
  };
}
function resetCounters(): void {
  Object.assign(counters, emptyCounters());
}
function snapshot(): Counters {
  return { ...counters };
}

/** Counts what the renderer asks of the device. Installed on the prototypes, so TypeGPU's own calls are seen. */
function installCounters(): void {
  type Method = (this: unknown, ...values: never[]) => unknown;
  const wrap = (prototype: object, name: string, count: (values: readonly unknown[]) => void): void => {
    const target = prototype as Record<string, Method>;
    const original = target[name]!;
    target[name] = function (this: unknown, ...values: never[]) {
      count(values);
      return original.apply(this, values);
    };
  };
  const pass = GPURenderPassEncoder.prototype;
  wrap(pass, 'draw', () => (counters.draws += 1));
  wrap(pass, 'setBindGroup', () => (counters.setBindGroup += 1));
  wrap(pass, 'setPipeline', () => (counters.setPipeline += 1));
  wrap(pass, 'setVertexBuffer', () => (counters.setVertexBuffer += 1));
  const device = GPUDevice.prototype;
  wrap(device, 'createBindGroup', () => (counters.createBindGroup += 1));
  wrap(device, 'createBuffer', ([descriptor]) => {
    counters.createBuffer += 1;
    counters.bufferBytes += (descriptor as GPUBufferDescriptor).size;
  });
  wrap(device, 'createTexture', ([descriptor]) => {
    counters.createTexture += 1;
    const { size, format } = descriptor as GPUTextureDescriptor;
    const [width, height, layers] = extent(size);
    counters.textureBytes += width * height * layers * (format === 'r8unorm' ? 1 : 4);
  });
  wrap(device, 'createShaderModule', () => (counters.createShaderModule += 1));
  wrap(device, 'createRenderPipeline', () => (counters.createRenderPipeline += 1));
  const queue = GPUQueue.prototype;
  wrap(queue, 'writeBuffer', ([, , data, , size]) => {
    counters.writeBuffer += 1;
    counters.writeBufferBytes += (size as number | undefined) ?? (data as ArrayBufferView).byteLength;
  });
  wrap(queue, 'writeTexture', ([, , , size]) => {
    counters.writeTexture += 1;
    const [width, height, layers] = extent(size as GPUExtent3D);
    counters.writeTextureBytes += width * height * layers * 4;
  });
}

const SAMPLE = 'Glyph Ag fj Wy @%';
const DEVANAGARI = 'नमस्ते दुनिया, हिन्दी क्षत्रिय';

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

function labelScene(count: number, font: FontName = 'inter'): Scene {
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

const scenes: Readonly<Record<string, Scene>> = {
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

async function start(): Promise<ParityProof> {
  const adapter = await navigator.gpu.requestAdapter();
  if (adapter === null) throw new Error('WebGPU adapter is unavailable');
  const timestamps = adapter.features.has('timestamp-query');
  const device = await adapter.requestDevice({ requiredFeatures: timestamps ? ['timestamp-query'] : [] });
  const errors: string[] = [];
  device.addEventListener('uncapturederror', (event) => errors.push(event.error.message));
  const root = tgpu.initFromDevice({ device });
  await glyph.init();

  const manifest = (fixture: string) => {
    const found = showcaseManifest.artifacts.find((artifact) => artifact.fontFixture === fixture);
    if (found === undefined) throw new Error(`MTSDF fixture manifest for ${fixture} is missing`);
    return found;
  };
  const gzipFont = async (url: string, fixture: string) =>
    new Blob([await fetchAuthenticatedGzipAsset(url, manifest(fixture), `${fixture} MTSDF fixture`)], {
      type: 'model/gltf-binary',
    });
  const slugFixture = slugManifest.artifacts.find((artifact) => artifact.fontFixture === 'inter');
  if (slugFixture === undefined) throw new Error('Slug fixture manifest for inter is missing');
  const slugFont = new Blob([await fetchAuthenticatedGzipAsset(interSlugFontUrl, slugFixture, 'inter Slug fixture')], {
    type: 'model/gltf-binary',
  });
  const fonts: Fonts = {
    inter: glyph.fontFace(await gzipFont(interFontUrl, 'inter'), { format: msdf }),
    latin: glyph.fontFace(interLatinFontUrl, { format: msdf }),
    dancing: glyph.fontFace(await gzipFont(dancingFontUrl, 'dancing-script'), { format: msdf }),
    devanagari: glyph.fontFace(await gzipFont(devanagariFontUrl, 'noto-sans-devanagari'), { format: msdf }),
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

  const format = 'rgba8unorm';
  const matrix = root.createUniform(d.mat4x4f);
  const flat = glyph.handle('typegpu-parity:flat', defineTypeGpuConfig({ root, format }));
  const flatSdf = glyph.handle('typegpu-parity:flat-sdf', defineTypeGpuConfig({ root, format, msdfAtlas: 'sdf' }));
  const flatNearest = glyph.handle(
    'typegpu-parity:flat-nearest',
    defineTypeGpuConfig({ root, format, bitmapFilter: 'nearest' }),
  );
  const projected = glyph.handle(
    'typegpu-parity:projected',
    defineTypeGpuConfig({
      root,
      format,
      transformPosition: (position) => {
        'use gpu';
        return std.mul(matrix.$, d.vec4f(position.x, -position.y, position.z, 1));
      },
    }),
  );
  // A config that publishes glyph info: every glyph shrinks about its own origin and odd ones drop, and the
  // colour is the glyph's index and origin, so both stages' info can be read back out of the pixels.
  const info = glyph.handle(
    'typegpu-parity:glyph-info',
    defineTypeGpuConfig({
      root,
      format,
      glyphInfo: true,
      transformPosition: (position, viewport, glyphIndex, glyphOrigin) => {
        'use gpu';
        const scaled = glyphOrigin.add(position.xy.sub(glyphOrigin).mul(FACTS_SCALE));
        const moved = d.vec2f(scaled.x, scaled.y + d.f32(glyphIndex % 2) * FACTS_DROP);
        return d.vec4f((moved.x * 2) / viewport.x - 1, 1 - (moved.y * 2) / viewport.y, position.z, 1);
      },
      transformColor: (color, _fragmentPosition, glyphIndex, glyphOrigin) => {
        'use gpu';
        // Every pixel at least half covered is written whole, so a value is never blended away: the Bitmap strike is
        // drawn shrunk and filtered, and a thin stem of it need not cover any pixel fully.
        return d.vec4f(
          d.f32(glyphIndex + 1) / 255,
          glyphOrigin.x / WIDTH,
          glyphOrigin.y / HEIGHT,
          std.step(0.5, color.a),
        );
      },
    }),
  );
  // The colours of `info` without its motion, so an underline stays where Three's is.
  const painted = glyph.handle(
    'typegpu-parity:glyph-info-paint',
    defineTypeGpuConfig({
      root,
      format,
      glyphInfo: true,
      transformColor: (color, _fragmentPosition, glyphIndex, glyphOrigin) => {
        'use gpu';
        return d.vec4f(d.f32(glyphIndex + 1) / 255, glyphOrigin.x / WIDTH, glyphOrigin.y / HEIGHT, color.a);
      },
    }),
  );
  const target = device.createTexture({
    size: [WIDTH, HEIGHT],
    format,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  const targetView = target.createView();
  const readback = device.createBuffer({
    size: WIDTH * HEIGHT * 4,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const querySet = timestamps ? device.createQuerySet({ type: 'timestamp', count: 2 }) : undefined;
  const queryResolve = device.createBuffer({
    size: 16,
    usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
  });
  const queryRead = device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });

  const encodeFrame = (handle: TypeGpuHandle, timed = false): GPUCommandEncoder => {
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: targetView, clearValue: [0, 0, 0, 1], loadOp: 'clear', storeOp: 'store' }],
      ...(timed && querySet !== undefined
        ? { timestampWrites: { querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } }
        : {}),
    });
    handle.draw(pass, { width: WIDTH, height: HEIGHT });
    pass.end();
    return encoder;
  };
  const frame = (handle: TypeGpuHandle): void => {
    device.queue.submit([encodeFrame(handle).finish()]);
  };
  const readPixels = async (handle: TypeGpuHandle): Promise<Uint8Array> => {
    const encoder = encodeFrame(handle);
    encoder.copyTextureToBuffer({ texture: target }, { buffer: readback, bytesPerRow: WIDTH * 4 }, [WIDTH, HEIGHT]);
    device.queue.submit([encoder.finish()]);
    await readback.mapAsync(GPUMapMode.READ);
    const bytes = new Uint8Array(readback.getMappedRange()).slice();
    readback.unmap();
    return bytes;
  };

  // Three renders into an 8-bit linear target with no output transform, so both paths store linear blends.
  const canvas = document.querySelector<HTMLCanvasElement>('#canvas')!;
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: false });
  renderer.setSize(WIDTH, HEIGHT, false);
  renderer.setPixelRatio(1);
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  await renderer.init();
  const threeTarget = new THREE.RenderTarget(WIDTH, HEIGHT, {
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    depthBuffer: false,
  });
  threeTarget.texture.colorSpace = THREE.NoColorSpace;
  renderer.setRenderTarget(threeTarget);
  renderer.setClearColor(0x000000, 1);
  const threeMsdf = glyph.handle('typegpu-parity:three', defineThreeConfig({}));
  const threeSdf = glyph.handle('typegpu-parity:three-sdf', defineThreeConfig({ msdfAtlas: 'sdf' }));
  const threeNearest = glyph.handle('typegpu-parity:three-nearest', defineThreeConfig({ bitmapFilter: 'nearest' }));
  // Indexed transform mode, the default: the case where a material reading both values binds the most storage.
  const threeInfo = glyph.handle('typegpu-parity:three-info', defineThreeConfig({ glyphInfo: true }));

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
    plane.rotation.set(-0.5, 0.45, 0.08);
    const sheet = new THREE.Group();
    sheet.position.set(-WIDTH / 2, HEIGHT / 2, 0);
    plane.add(sheet);
    world.add(plane);
    return sheet;
  };

  /** What an item asks of either renderer, besides its font and where it goes. */
  const content = (
    item: Item,
  ): Pick<TextOptions, 'text' | 'style' | 'layout' | 'constraints'> & { readonly flow?: TextFlow } => ({
    text: item.rich === undefined ? item.text : item.rich(spanFonts),
    style: item.style,
    layout: item.layout ?? { wrap: 'none' },
    ...(item.constraints === undefined ? {} : { constraints: item.constraints }),
    ...(item.flow === undefined ? {} : { flow: item.flow }),
  });

  async function captureThree(scene: Scene): Promise<Uint8Array> {
    const world = new THREE.Scene();
    const sheet = page(world, scene);
    const texts: { removeFromParent(): unknown; dispose(): void }[] = [];
    try {
      for (const item of scene.items) {
        const text = (scene.sdf === true ? threeSdf : scene.nearest === true ? threeNearest : threeMsdf).createText({
          font: fonts[item.font] as FontFaceSelection<typeof msdf | typeof bitmap | typeof slug>,
          ...content(item),
          ...(scene.snapped === true ? { pixelSnapping: true } : {}),
        });
        text.position.set(item.x, -item.y, 0);
        sheet.add(text);
        texts.push(text);
      }
      const camera = scene.perspective === true ? perspectiveCamera : pixelCamera;
      glyph.shape();
      renderer.render(world, camera);
      const pixels = await renderer.readRenderTargetPixelsAsync(threeTarget, 0, 0, WIDTH, HEIGHT);
      if (scene.perspective === true) {
        world.updateMatrixWorld(true);
        const clip = new THREE.Matrix4()
          .multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
          .multiply(sheet.matrixWorld);
        const e = clip.elements;
        matrix.write(
          d.mat4x4f(
            e[0]!,
            e[1]!,
            e[2]!,
            e[3]!,
            e[4]!,
            e[5]!,
            e[6]!,
            e[7]!,
            e[8]!,
            e[9]!,
            e[10]!,
            e[11]!,
            e[12]!,
            e[13]!,
            e[14]!,
            e[15]!,
          ),
        );
      }
      return new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength).slice();
    } finally {
      for (const text of texts) {
        text.removeFromParent();
        text.dispose();
      }
      glyph.shape();
    }
  }

  function mount(handle: TypeGpuHandle, scene: Scene): TypeGpuText[] {
    return scene.items.map((item) =>
      handle.createText({
        font: fonts[item.font],
        ...content(item),
        position: [item.x, item.y],
        ...(scene.snapped === true ? { pixelSnapping: true } : {}),
      }),
    );
  }

  async function captureTypeGpu(scene: Scene): Promise<{ pixels: Uint8Array; gpuMs: number | undefined }> {
    const handle =
      scene.perspective === true
        ? projected
        : scene.sdf === true
          ? flatSdf
          : scene.nearest === true
            ? flatNearest
            : flat;
    const texts = mount(handle, {
      ...scene,
      items: scene.items.slice(0, scene.grownFrom).map((item) => {
        const moved =
          scene.movedFrom === undefined
            ? item
            : { ...item, x: item.x + scene.movedFrom[0], y: item.y + scene.movedFrom[1] };
        return scene.arriving === true ? { ...moved, text: item.text.slice(0, 1) } : moved;
      }),
    });
    try {
      glyph.shape();
      frame(handle);
      if (scene.grownFrom !== undefined) {
        for (let from = scene.grownFrom; from < scene.items.length; from += 16) {
          texts.push(...mount(handle, { ...scene, items: scene.items.slice(from, from + 16) }));
          glyph.shape();
          frame(handle);
        }
      }
      if (scene.movedFrom !== undefined) {
        const [dx, dy] = scene.movedFrom;
        for (let step = 1; step <= 12; step += 1) {
          const remaining = 1 - step / 12;
          for (const [index, item] of scene.items.entries()) {
            texts[index]!.update({ position: [item.x + dx * remaining, item.y + dy * remaining] });
          }
          if (step === 6) glyph.shape();
          frame(handle);
        }
      }
      if (scene.arriving === true) {
        for (let step = 1; step <= 6; step += 1) {
          for (const [index, item] of scene.items.entries()) {
            texts[index]!.update({ text: item.text.slice(0, Math.ceil((item.text.length * step) / 6)) });
          }
          glyph.shape();
          frame(handle);
        }
      }
      await device.queue.onSubmittedWorkDone();
      if (errors.length !== 0) throw new Error(errors.splice(0).join('\n'));
      const pixels = await readPixels(handle);
      return { pixels, gpuMs: await gpuPass(handle) };
    } finally {
      for (const text of texts) text.dispose();
      glyph.shape();
    }
  }

  const median = (values: number[]): number => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
  const measured = (work: () => void): Counters & { ms: number } => {
    resetCounters();
    const started = performance.now();
    work();
    const ms = performance.now() - started;
    return { ...snapshot(), ms };
  };

  /** Median render-pass time over 60 frames by timestamp query; undefined without the feature. */
  async function gpuPass(handle: TypeGpuHandle): Promise<number | undefined> {
    if (querySet === undefined) return undefined;
    const samples: number[] = [];
    for (let index = 0; index < 60; index += 1) {
      const encoder = encodeFrame(handle, true);
      encoder.resolveQuerySet(querySet, 0, 2, queryResolve, 0);
      encoder.copyBufferToBuffer(queryResolve, 0, queryRead, 0, 16);
      device.queue.submit([encoder.finish()]);
      await queryRead.mapAsync(GPUMapMode.READ);
      const [begin, end] = new BigUint64Array(queryRead.getMappedRange().slice(0));
      queryRead.unmap();
      samples.push(Number(end! - begin!) / 1e6);
    }
    return median(samples);
  }

  /** Device errors arrive asynchronously; naming the phase that just finished locates them. */
  const settle = async (phase: string): Promise<void> => {
    await device.queue.onSubmittedWorkDone();
    if (errors.length !== 0) throw new Error(`${phase}: ${errors.splice(0).join('\n')}`);
  };

  async function perf(labels: number, font: 'inter' | 'latin'): Promise<ParityPerf> {
    // One text is the 72 px "one" scene: the fill-bound case, where fragment cost dominates.
    const base = labels === 1 ? scenes.one! : labelScene(labels);
    const scene: Scene = { items: base.items.map((item) => ({ ...item, font })) };
    let texts: TypeGpuText[] = [];
    const mountCost = measured(() => {
      texts = mount(flat, scene);
      glyph.shape();
      frame(flat);
    });
    await settle('mount');
    try {
      for (let warm = 0; warm < 50; warm += 1) frame(flat);
      await settle('idle frames');
      resetCounters();
      frame(flat);
      const frameCounters = snapshot();

      const cpuSamples: number[] = [];
      for (let batch = 0; batch < 9; batch += 1) {
        const started = performance.now();
        for (let index = 0; index < 200; index += 1) frame(flat);
        cpuSamples.push((performance.now() - started) / 200);
        await device.queue.onSubmittedWorkDone();
      }
      const batchSamples: number[] = [];
      for (let batch = 0; batch < 9; batch += 1) {
        const started = performance.now();
        for (let index = 0; index < 100; index += 1) frame(flat);
        await device.queue.onSubmittedWorkDone();
        batchSamples.push((performance.now() - started) / 100);
      }
      const gpuFrameMs = await gpuPass(flat);

      // One label, same glyph count: alternate two strings of equal length.
      const subject = texts[Math.floor(labels / 2)]!;
      const original = scene.items[Math.floor(labels / 2)]!.text;
      const swapped = `${original.slice(0, -1)}X`;
      const editSamples: number[] = [];
      let edit = measured(() => undefined);
      for (let index = 0; index < 41; index += 1) {
        edit = measured(() => {
          subject.update({ text: index % 2 === 0 ? swapped : original });
          glyph.shape();
          frame(flat);
        });
        editSamples.push(edit.ms);
      }
      await settle('same-count edit');
      // One label, same glyph count, each time with a glyph nothing has drawn yet.
      const drawn = new Set(scene.items.flatMap((item) => [...item.text]));
      drawn.add('X');
      const unseen = [...'ABCDEFGHIJKMNOPQRSTUVWYZcdfghijkmnopqrstuvwxyz'].filter((value) => !drawn.has(value));
      const newGlyphSamples: number[] = [];
      for (const value of unseen.slice(0, 30)) {
        newGlyphSamples.push(
          measured(() => {
            subject.update({ text: `${original.slice(0, -1)}${value}` });
            glyph.shape();
            frame(flat);
          }).ms,
        );
      }
      subject.update({ text: original });
      glyph.shape();
      await settle('never-drawn glyph edit');
      // One label, a different glyph count.
      const countSamples: number[] = [];
      let editCount = measured(() => undefined);
      for (let index = 0; index < 41; index += 1) {
        editCount = measured(() => {
          subject.update({ text: index % 2 === 0 ? `${original} more` : original });
          glyph.shape();
          frame(flat);
        });
        countSamples.push(editCount.ms);
      }
      subject.update({ text: original });
      glyph.shape();
      await settle('count-changing edit');
      // Ten labels move; nothing else changes.
      const moveSamples: number[] = [];
      let move10 = measured(() => undefined);
      for (let index = 0; index < 41; index += 1) {
        move10 = measured(() => {
          for (let moved = 0; moved < 10; moved += 1) {
            const at = Math.floor((moved * labels) / 10);
            const item = scene.items[at]!;
            texts[at]!.update({ position: [item.x + (index % 2), item.y] });
          }
          glyph.shape();
          frame(flat);
        });
        moveSamples.push(move10.ms);
      }
      await settle('move');

      // Double the label count: every capacity crossing on the way is counted.
      const added: TypeGpuText[] = [];
      resetCounters();
      for (let index = 0; index < labels; index += 1) {
        const item = scene.items[index]!;
        added.push(
          flat.createText({
            font: fonts[font],
            text: item.text,
            position: [item.x + 3, item.y + 3],
            style: item.style,
            layout: { wrap: 'none' },
          }),
        );
        if (index % 16 === 15) {
          glyph.shape();
          frame(flat);
        }
      }
      glyph.shape();
      frame(flat);
      // A device error here is reported, not thrown: the remaining measurements stay valid.
      const growthError = await settle('growth').then(
        () => undefined,
        (error: unknown) => String(error),
      );
      const growth = { ...snapshot(), labelsAdded: added.length, error: growthError };
      for (const text of added) text.dispose();
      glyph.shape();
      frame(flat);
      await settle('removal');

      return {
        labels,
        glyphs: texts.reduce((sum, text) => sum + text.measure().glyphCount, 0),
        mount: mountCost,
        frame: frameCounters,
        cpuFrameMs: median(cpuSamples),
        gpuFrameMs,
        batchFrameMs: median(batchSamples),
        edit: { ...edit, ms: median(editSamples) },
        editNewGlyph: {
          medianMs: median([...newGlyphSamples]),
          maxMs: Math.max(...newGlyphSamples),
          count: newGlyphSamples.length,
        },
        editCount: { ...editCount, ms: median(countSamples) },
        move10: { ...move10, ms: median(moveSamples) },
        growth,
      };
    } finally {
      for (const text of texts) text.dispose();
      glyph.shape();
      await device.queue.onSubmittedWorkDone();
    }
  }

  /** Device objects each further MSDF font costs once a first one is drawing: one text per font, all kept. */
  async function fontCosts(): Promise<FontCost[]> {
    const costs: FontCost[] = [];
    const texts: TypeGpuText[] = [];
    try {
      for (const [index, name] of (['inter', 'dancing', 'devanagari'] as const).entries()) {
        const cost = measured(() => {
          texts.push(
            flat.createText({
              font: fonts[name],
              text: name === 'devanagari' ? DEVANAGARI : SAMPLE,
              position: [10, 10 + index * 60],
              style: { fontSize: 32, outline: { color: '#ff3030', width: 1 } },
              layout: { wrap: 'none' },
            }),
          );
          glyph.shape();
          frame(flat);
        });
        await settle(`font ${name}`);
        costs.push({
          font: name,
          shaderModules: cost.createShaderModule,
          pipelines: cost.createRenderPipeline,
          bindGroups: cost.createBindGroup,
          textureBytes: cost.textureBytes,
          bufferBytes: cost.bufferBytes,
        });
      }
      return costs;
    } finally {
      for (const text of texts) text.dispose();
      glyph.shape();
      await device.queue.onSubmittedWorkDone();
    }
  }

  /** Holds every inked glyph of `layout`, drawn at (`left`, `top`), to the pixels the glyph-info shaders wrote. */
  function readGlyphInfo(
    label: string,
    layout: ReturnType<TypeGpuText['glyphs']>,
    left: number,
    top: number,
    pixels: Uint8Array,
    failures: string[],
  ): number {
    let glyphs = 0;
    for (let glyphIndex = 0; glyphIndex < layout.glyphCount; glyphIndex += 1) {
      if (layout.glyphInkWidths[glyphIndex]! <= 0 || layout.glyphInkHeights[glyphIndex]! <= 0) continue;
      glyphs += 1;
      const originX = left + layout.x[glyphIndex]!;
      const originY = top + layout.y[glyphIndex]!;
      const drop = (glyphIndex % 2) * FACTS_DROP;
      const scaledX = (value: number): number => originX + (left + value - originX) * FACTS_SCALE;
      const scaledY = (value: number): number => originY + (top + value - originY) * FACTS_SCALE + drop;
      const x0 = Math.floor(scaledX(layout.glyphInkX[glyphIndex]!));
      const x1 = Math.ceil(scaledX(layout.glyphInkX[glyphIndex]! + layout.glyphInkWidths[glyphIndex]!));
      const y0 = Math.floor(scaledY(layout.glyphInkY[glyphIndex]!));
      const y1 = Math.ceil(scaledY(layout.glyphInkY[glyphIndex]! + layout.glyphInkHeights[glyphIndex]!));
      const expected = [glyphIndex + 1, (originX / WIDTH) * 255, (originY / HEIGHT) * 255] as const;
      let matching = 0;
      for (let y = Math.max(y0, 0); y < Math.min(y1, HEIGHT); y += 1) {
        for (let x = Math.max(x0, 0); x < Math.min(x1, WIDTH); x += 1) {
          const offset = (y * WIDTH + x) * 4;
          if (
            pixels[offset] === expected[0] &&
            Math.abs(pixels[offset + 1]! - expected[1]) <= 1 &&
            Math.abs(pixels[offset + 2]! - expected[2]) <= 1
          ) {
            matching += 1;
          }
        }
      }
      if (matching < FACTS_MINIMUM_PIXELS) {
        failures.push(
          `${label} glyph ${String(glyphIndex)}: ${String(matching)} pixels in [${String(x0)}, ${String(y0)}, ${String(x1)}, ${String(y1)}] carry index ${String(expected[0])} and origin (${originX.toFixed(2)}, ${originY.toFixed(2)})`,
        );
      }
    }
    return glyphs;
  }

  /**
   * Holds every underline under `world` to the pixels a renderer wrote along its middle row: the origin of the
   * line's first glyph everywhere, and an index that runs from that glyph's at the left end to the line's last glyph's
   * at the right end. The rectangles are the ones the draws hold; the indices and origins are `glyphs()` alone.
   * Glyphs draw over an underline, so a pixel a dropped glyph covers is skipped by its colour, not counted.
   */
  function readDecorationInfo(
    label: string,
    world: THREE.Object3D,
    layout: ReturnType<TypeGpuText['glyphs']>,
    left: number,
    top: number,
    pixels: Uint8Array,
    failures: string[],
  ): number {
    const rects: [number, number, number, number][] = [];
    world.traverse((object) => {
      if (!(object instanceof THREE.Mesh) || object.userData.pmndrsGlyphPrimitiveKind !== 'decoration') return;
      const geometry = object.geometry as THREE.InstancedBufferGeometry;
      const rect = geometry.getAttribute(`_pmndrsGlyph_${String(decorationSchema.buffers.rect.id)}`).array;
      const runStart = (object.userData.pmndrsGlyphRunStart as number | undefined) ?? 0;
      for (let record = runStart; record < runStart + geometry.instanceCount; record += 1) {
        rects.push([rect[record * 4]!, rect[record * 4 + 1]!, rect[record * 4 + 2]!, rect[record * 4 + 3]!]);
      }
    });
    rects.sort((a, b) => a[1] - b[1]);
    if (rects.length !== layout.lineCount) {
      failures.push(`${label} decoration: ${String(rects.length)} underlines for ${String(layout.lineCount)} lines`);
      return 0;
    }
    let read = 0;
    for (const [line, [rectLeft, rectTop, width, height]] of rects.entries()) {
      const first = layout.lineGlyphStarts[line]!;
      const last = first + layout.lineGlyphCounts[line]! - 1;
      const origin = [((left + layout.x[first]!) / WIDTH) * 255, ((top + layout.y[first]!) / HEIGHT) * 255] as const;
      const y = Math.floor(top + rectTop + height / 2);
      let matching = 0;
      let lowest = Infinity;
      let highest = -Infinity;
      for (let x = Math.ceil(left + rectLeft); x < Math.floor(left + rectLeft + width); x += 1) {
        const offset = (y * WIDTH + x) * 4;
        const along = (x + 0.5 - (left + rectLeft)) / width;
        const expected = first + along * (last - first) + 1;
        if (
          Math.abs(pixels[offset]! - expected) <= 1 &&
          Math.abs(pixels[offset + 1]! - origin[0]) <= 1 &&
          Math.abs(pixels[offset + 2]! - origin[1]) <= 1
        ) {
          matching += 1;
          lowest = Math.min(lowest, pixels[offset]!);
          highest = Math.max(highest, pixels[offset]!);
        }
      }
      read += matching;
      // Most of the row is the underline itself, and what was read spans both of its ends.
      if (matching < width * 0.6 || lowest > first + 2 || highest < last) {
        failures.push(
          `${label} decoration line ${String(line)}: ${String(matching)} of ${width.toFixed(0)} pixels on row ${String(y)} carry an index from ${String(first + 1)} to ${String(last + 1)} (read ${String(lowest)} to ${String(highest)}) and origin (${origin[0].toFixed(1)}, ${origin[1].toFixed(1)})`,
        );
      }
    }
    return read;
  }

  /**
   * One text per raster format through the TypeGPU glyph-info callbacks, then the same specimen through Three's MSDF
   * path in indexed transform mode with a material that reads both values in both stages. Each drawn glyph must put
   * enough pixels carrying its own index and origin inside the box its ink was scaled and dropped to; the expectation
   * is `glyphs()` alone. Both draw the specimen underlined too, and the same expectation holds their underlines.
   */
  async function glyphInfo(): Promise<GlyphInfoProof> {
    const specimens = [
      { font: 'inter', x: 40.5, y: 30.25, size: 56 },
      { font: 'bitmap', x: 60.25, y: 230.5, size: 32 },
      { font: 'slug', x: 30.75, y: 400.25, size: 56 },
    ] as const;
    const specimen = 'To wave ME\nline two';
    const texts = specimens.map(({ font, x, y, size }) =>
      info.createText({
        font: fonts[font] as FontFace<typeof msdf>,
        text: specimen,
        position: [x, y],
        style: { fontSize: size, color: '#ffffff' },
      }),
    );
    const failures: string[] = [];
    let glyphs = 0;
    let decorationPixels = 0;
    try {
      glyph.shape();
      const pixels = await readPixels(info);
      for (const [index, text] of texts.entries()) {
        const { font, x: left, y: top } = specimens[index]!;
        glyphs += readGlyphInfo(`typegpu ${font}`, text.glyphs(), left, top, pixels, failures);
      }
    } finally {
      for (const text of texts) text.dispose();
      glyph.shape();
    }

    const [left, top] = [40.5, 30.25];
    const world = new THREE.Scene();
    const label = threeInfo.createText({
      font: fonts.inter as FontFace<typeof msdf>,
      text: specimen,
      style: { fontSize: 56, color: '#ffffff', decoration: { underline: true, color: '#ffffff' } },
      layout: { wrap: 'none' },
      material: defineTextMaterial(
        (context) => {
          const material = context.createDefaultMaterial();
          if (context.kind === 'decoration') {
            // An underline stays where it is and is painted with the info of the glyphs it runs under.
            material.colorNode = TSL.vec3(
              TSL.float(context.glyphIndex).add(1).div(255),
              context.glyphOrigin.x.add(left).div(WIDTH),
              context.glyphOrigin.y.negate().add(top).div(HEIGHT),
            );
            return material;
          }
          if (context.format !== 'pmndrs.msdf') return material;
          const { glyphIndex, glyphOrigin, paragraphPosition, position } = context;
          // The same shrink about the origin and drop of odd glyphs, in +Y-up paragraph units.
          const fromOrigin = paragraphPosition.sub(glyphOrigin);
          const drop = TSL.float(glyphIndex.mod(2)).mul(-FACTS_DROP);
          material.positionNode = position.add(fromOrigin.mul(FACTS_SCALE - 1)).add(TSL.vec3(0, drop, 0));
          material.colorNode = TSL.vec3(
            TSL.float(glyphIndex.add(1)).div(255),
            glyphOrigin.x.add(left).div(WIDTH),
            glyphOrigin.y.negate().add(top).div(HEIGHT),
          );
          return material;
        },
        { frustumCulled: false },
      ),
    });
    try {
      label.position.set(left, -top, 0);
      world.add(label);
      glyph.shape();
      renderer.render(world, pixelCamera);
      const read = await renderer.readRenderTargetPixelsAsync(threeTarget, 0, 0, WIDTH, HEIGHT);
      const pixels = new Uint8Array(read.buffer, read.byteOffset, read.byteLength);
      glyphs += readGlyphInfo('three msdf indexed', label.glyphs(), left, top, pixels, failures);
      decorationPixels = readDecorationInfo('three', world, label.glyphs(), left, top, pixels, failures);
      const direct = painted.createText({
        font: fonts.inter,
        text: specimen,
        position: [left, top],
        style: { fontSize: 56, color: '#ffffff', decoration: { underline: true, color: '#ffffff' } },
        layout: { wrap: 'none' },
      });
      try {
        glyph.shape();
        const drawn = await readPixels(painted);
        decorationPixels += readDecorationInfo('typegpu', world, direct.glyphs(), left, top, drawn, failures);
      } finally {
        direct.dispose();
      }
    } finally {
      label.removeFromParent();
      label.dispose();
      glyph.shape();
    }
    if (errors.length !== 0) throw new Error(errors.splice(0).join('\n'));
    return { glyphs, decorationPixels, failures };
  }

  return {
    scenes: Object.keys(scenes),
    glyphInfo,
    async fontCosts() {
      const result = await fontCosts();
      if (errors.length !== 0) throw new Error(errors.splice(0).join('\n'));
      return result;
    },
    async capture(name, withThree) {
      const scene = scenes[name];
      if (scene === undefined) throw new RangeError(`unknown parity scene ${name}`);
      // Three first: the perspective scene takes its clip matrix from the Three camera.
      const threePixels = withThree || scene.perspective === true ? await captureThree(scene) : undefined;
      const typegpu = await captureTypeGpu(scene);
      if (errors.length !== 0) throw new Error(errors.splice(0).join('\n'));
      return {
        width: WIDTH,
        height: HEIGHT,
        typegpu: base64(typegpu.pixels),
        three: withThree && threePixels !== undefined ? base64(threePixels) : undefined,
        gpuMs: typegpu.gpuMs,
      };
    },
    async perf(labels, font) {
      const result = await perf(labels, font);
      if (errors.length !== 0) throw new Error(errors.splice(0).join('\n'));
      return result;
    },
    async toPng(rgba, width, height) {
      const surface = new OffscreenCanvas(width, height);
      const context = surface.getContext('2d')!;
      context.putImageData(new ImageData(new Uint8ClampedArray(unbase64(rgba)), width, height), 0, 0);
      const blob = await surface.convertToBlob({ type: 'image/png' });
      return base64(new Uint8Array(await blob.arrayBuffer()));
    },
    async fromPng(png) {
      const bitmapImage = await createImageBitmap(new Blob([unbase64(png)], { type: 'image/png' }), {
        colorSpaceConversion: 'none',
        premultiplyAlpha: 'none',
      });
      const surface = new OffscreenCanvas(bitmapImage.width, bitmapImage.height);
      const context = surface.getContext('2d')!;
      context.drawImage(bitmapImage, 0, 0);
      return base64(new Uint8Array(context.getImageData(0, 0, bitmapImage.width, bitmapImage.height).data.buffer));
    },
  };
}

function extent(size: GPUExtent3D): [number, number, number] {
  if (Symbol.iterator in size) {
    const [width = 1, height = 1, layers = 1] = size;
    return [width, height, layers];
  }
  return [size.width, size.height ?? 1, size.depthOrArrayLayers ?? 1];
}
function base64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}
function unbase64(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
