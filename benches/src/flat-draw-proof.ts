import { createFontStack, span, txt, type FontSelection, type RasterFormatMetadata } from '@pmndrs/glyph';
import { defineTextMaterial, type ThreeRoot } from '@pmndrs/glyph/three';
import * as TSL from 'three/tsl';
import * as THREE from 'three/webgpu';

import { loadBenchmarkFontAsset, type BenchmarkFontAsset } from './workloads/font-assets';
import type { BenchmarkFontFixture } from './benchmark/font-fixtures';

/** One step of a scene, drawn by both engines. */
export interface FlatDrawStep {
  readonly scene: string;
  /** Whether each glyph is painted by its index and origin. */
  readonly glyphInfo: boolean;
  readonly step: number;
  readonly litPixels: number;
  /** Pixels that differ from the step before, which shows that the edit is visible. */
  readonly changedPixels: number;
  readonly differentPixels: number;
  /** The largest difference of one channel, of 255. */
  readonly largest: number;
}

export interface FlatDrawResult {
  readonly backend: 'webgpu' | 'webgl2';
  readonly steps: readonly FlatDrawStep[];
  /** Publications the flat engine made. */
  readonly published: number;
}

declare global {
  interface Window {
    flatDrawReady: Promise<FlatDrawResult>;
  }
}

/** What the module exports when it is built with the `flat` feature. */
interface FlatExports {
  /** Whether updates answer with the flat engine's publication from now on. */
  pmndrs_glyph_flat_stand_in(on: number): void;
  /** How many of its publications were sent, which shows that it was asked. */
  pmndrs_glyph_flat_stand_in_count(): number;
}

type Change = Partial<
  Pick<Parameters<ThreeRoot['createText']>[0], 'font' | 'text' | 'style' | 'constraints' | 'layout'>
>;

interface Scene {
  readonly name: string;
  readonly font: BenchmarkFontFixture;
  /** The font for the characters that `font` lacks. */
  readonly fallback?: BenchmarkFontFixture;
  readonly text: string;
  readonly changes: readonly Change[];
}

const WIDTH = 512;
const HEIGHT = 320;
const SIZE = 24;
const LATIN = 'Affluent office Wavy glyphs flow over several lines, and wrap where they must. ';
const MIXED = 'Lines run under 春は東の空に and over 光を運ぶ text. ';
const PLAIN = { fontSize: SIZE, color: '#ffffff' };
const linked = span({ decoration: { underline: true }, color: '#30c060' });
const struck = span({
  fontSize: 34,
  decoration: { lineThrough: true, underline: true, color: '#ff3030' },
});
const SCENES: readonly Scene[] = [
  {
    name: 'latin',
    font: 'inter',
    text: LATIN.repeat(3),
    changes: [
      { text: `x${LATIN.repeat(3)}` },
      { text: LATIN.repeat(3) },
      { text: LATIN.repeat(3).replace('several', 'a great many') },
      { text: LATIN.repeat(12) },
      { text: LATIN },
      { layout: { wrap: 'none' } },
      { text: `y${LATIN}` },
      { layout: { wrap: 'word' } },
      { constraints: { width: { mode: 'exact', size: 260 } } },
      { style: { fontSize: SIZE, color: '#ff8040' } },
      { style: { fontSize: 32, color: '#ffffff', letterSpacing: 2 } },
      { text: '' },
      { text: 'again' },
    ],
  },
  edits('arabic', 'amiri', 'السلام عليكم ورحمة الله وبركاته ', 'سلام '),
  edits('devanagari', 'noto-sans-devanagari', 'नमस्ते दुनिया क्षेत्र हिन्दी ', 'की '),
  edits('cjk', 'noto-sans-cjk-showcase', '春は東の空に光を運ぶ。', '光'),
  {
    name: 'decorated',
    font: 'inter',
    fallback: 'noto-sans-cjk-showcase',
    text: MIXED,
    changes: [
      { style: { ...PLAIN, decoration: { underline: true } } },
      { text: `x${MIXED}` },
      { style: { ...PLAIN, decoration: { underline: true, overline: true, lineThrough: true, color: '#ff3030' } } },
      { text: MIXED.repeat(3) },
      {
        style: {
          ...PLAIN,
          decoration: { underline: true, color: '#ffb00080', thickness: 5, offset: 4 },
        },
      },
      { constraints: { width: { mode: 'exact', size: 260 } } },
      { style: PLAIN },
      {
        text: txt`Some ${linked`words 光を`} and ${struck`larger`} ones, ${linked`光`}${struck`を`} on ${linked`two lines or more`}`,
      },
      { text: txt`Some ${linked`words`} and ${struck`larger ones, 光を`} on ${linked`two`}` },
      { text: MIXED },
    ],
  },
];
const query = new URLSearchParams(location.search);
const backing = captureEngine();
/**
 * `save` keeps the retained engine's frames for another page, and `load` compares with those another page kept, which
 * can have had another shaper module.
 */
const reference = query.get('reference');
window.flatDrawReady = prove(
  (query.get('raster') ?? 'bitmap') as BenchmarkFontAsset['technique'],
  query.get('backend') === 'webgl2',
);

/** Paints a glyph by its index and origin, so that a wrong one shows. */
const paintedByInfo = defineTextMaterial((context) => {
  const material = context.createDefaultMaterial();
  if (context.kind !== 'glyph' || !('glyphIndex' in context)) return material;
  material.colorNode = TSL.vec3(
    TSL.float(context.glyphIndex.mod(255).add(1)).div(255),
    context.glyphOrigin.x.div(WIDTH),
    context.glyphOrigin.y.negate().div(HEIGHT),
  );
  return material;
});

function edits(name: string, font: BenchmarkFontFixture, phrase: string, typed: string): Scene {
  const text = phrase.repeat(8);
  const middle = phrase.length * 3;
  const edited = text.slice(0, middle) + typed + text.slice(middle);
  return {
    name,
    font,
    text,
    changes: [
      { text: edited },
      { text },
      { text: typed + text },
      { constraints: { width: { mode: 'exact', size: 260 } } },
      { text: edited },
    ],
  };
}

/** Draws every scene and step with the retained engine and again with the flat one. */
async function prove(technique: BenchmarkFontAsset['technique'], forceWebGL: boolean): Promise<FlatDrawResult> {
  // Imported late, so that the module's exports are captured first.
  const { createBenchmarkThreeRoot, disposeBenchmarkThreeRoot } = await import('./three-root');
  const engine = await backing;
  const canvas = document.querySelector<HTMLCanvasElement>('#canvas')!;
  const renderer = new THREE.WebGPURenderer({
    canvas,
    antialias: false,
    forceWebGL,
  });
  const target = new THREE.RenderTarget(WIDTH, HEIGHT, {
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
  });
  renderer.setSize(WIDTH, HEIGHT, false);
  renderer.setPixelRatio(1);
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.setClearColor(0x000000, 1);
  await renderer.init();
  renderer.setRenderTarget(target);
  const camera = new THREE.OrthographicCamera(-WIDTH / 2, WIDTH / 2, HEIGHT / 2, -HEIGHT / 2, 0.1, 10);
  camera.position.set(0.31, 0.17, 1);

  const draw = async (
    scene: Scene,
    font: FontSelection<RasterFormatMetadata>,
    other: FontSelection<RasterFormatMetadata>,
    glyphInfo: boolean,
    flat: boolean,
  ): Promise<Uint8Array[]> => {
    engine.pmndrs_glyph_flat_stand_in(flat ? 1 : 0);
    const root = createBenchmarkThreeRoot(`flat-draw-${scene.name}-${String(flat)}`, { glyphInfo });
    try {
      const world = new THREE.Scene();
      const text = root.createText({
        font,
        text: scene.text,
        style: { fontSize: SIZE, color: '#ffffff' },
        constraints: { width: { mode: 'exact', size: 480 } },
        ...(glyphInfo ? { material: paintedByInfo } : {}),
      });
      text.position.set(-240, 150, 0);
      world.add(text);
      const frames: Uint8Array[] = [];
      // Last another raster format, which gives the text other buffers and draws.
      const formats: Change[] = [
        { text: 'abc' },
        { font: other },
        { layout: { wrap: 'none' } },
        { text: 'abcd' },
        { font },
      ];
      for (const change of [{}, ...scene.changes, ...formats]) {
        Object.assign(text, change);
        await renderer.renderAsync(world, camera);
        frames.push((await renderer.readRenderTargetPixelsAsync(target, 0, 0, WIDTH, HEIGHT)) as Uint8Array);
      }
      return frames;
    } finally {
      disposeBenchmarkThreeRoot(root);
      engine.pmndrs_glyph_flat_stand_in(0);
    }
  };

  const steps: FlatDrawStep[] = [];
  try {
    for (const scene of SCENES) {
      const load = async (fixture: BenchmarkFontFixture, raster: BenchmarkFontAsset['technique']) => {
        const { loaded } = await loadBenchmarkFontAsset(
          raster === 'bitmap'
            ? { technique: raster, fixture, delivery: 'baked', bitmapDensity: 'live' }
            : { technique: raster, fixture, delivery: 'baked' },
        );
        return loaded;
      };
      const stack = async (raster: BenchmarkFontAsset['technique']) => {
        const loaded = await load(scene.font, raster);
        return scene.fallback === undefined ? loaded : createFontStack(loaded, await load(scene.fallback, raster));
      };
      const font = await stack(technique);
      const other = await stack(technique === 'bitmap' ? 'slug' : 'bitmap');
      for (const glyphInfo of [false, true]) {
        const place = `/${technique}/${String(forceWebGL)}/${scene.name}/${String(glyphInfo)}`;
        const retained =
          reference === 'load' ? await keptFrames(place) : await draw(scene, font, other, glyphInfo, false);
        if (reference === 'save') {
          await keepFrames(place, retained);
          continue;
        }
        const flat = await draw(scene, font, other, glyphInfo, true);
        if (retained.length !== flat.length) throw new Error(`no kept frames for ${place}`);
        for (const [step, frame] of retained.entries()) {
          const blank = new Uint8Array(frame.length);
          const { count, largest } = differing(frame, flat[step]!);
          steps.push({
            scene: scene.name,
            glyphInfo,
            step,
            litPixels: differing(frame, blank).count,
            changedPixels: differing(frame, retained[step - 1] ?? blank).count,
            differentPixels: count,
            largest,
          });
        }
      }
    }
    return {
      backend: renderer.backend instanceof THREE.WebGLBackend ? 'webgl2' : 'webgpu',
      steps,
      published: engine.pmndrs_glyph_flat_stand_in_count(),
    };
  } finally {
    target.dispose();
    renderer.dispose();
  }
}

async function keepFrames(place: string, frames: readonly Uint8Array[]): Promise<void> {
  const cache = await caches.open('flat-draw');
  for (const [step, frame] of frames.entries())
    await cache.put(`${place}/${String(step)}`, new Response(frame.slice()));
}

async function keptFrames(place: string): Promise<Uint8Array[]> {
  const cache = await caches.open('flat-draw');
  const frames: Uint8Array[] = [];
  for (;;) {
    const kept = await cache.match(`${place}/${String(frames.length)}`);
    if (kept === undefined) return frames;
    frames.push(new Uint8Array(await kept.arrayBuffer()));
  }
}

/** Resolves with the engine's exports once the package has made its module. */
function captureEngine(): Promise<FlatExports> {
  const { instantiate } = WebAssembly;
  return new Promise((resolve) => {
    WebAssembly.instantiate = (async (...given: Parameters<typeof instantiate>) => {
      const made: unknown = await instantiate(...given);
      const instance =
        made instanceof WebAssembly.Instance ? made : (made as { instance: WebAssembly.Instance }).instance;
      if ('pmndrs_glyph_flat_stand_in' in instance.exports) resolve(instance.exports as unknown as FlatExports);
      return made;
    }) as typeof instantiate;
  });
}

/** Pixels whose color differs. Alpha is left out: the empty reference has none. */
function differing(a: Uint8Array, b: Uint8Array): { readonly count: number; readonly largest: number } {
  let count = 0;
  let largest = 0;
  for (let at = 0; at < a.length; at += 4) {
    const by = Math.max(
      Math.abs(a[at]! - b[at]!),
      Math.abs(a[at + 1]! - b[at + 1]!),
      Math.abs(a[at + 2]! - b[at + 2]!),
    );
    if (by !== 0) count += 1;
    largest = Math.max(largest, by);
  }
  return { count, largest };
}
