import type { bitmap, Constraints, Font, msdf, RasterFormatMetadata, slug, TextStyle } from '@pmndrs/glyph';
import { defineTextMaterial } from '@pmndrs/glyph/three';
import * as TSL from 'three/tsl';
import * as THREE from 'three/webgpu';
import tgpu, { d } from 'typegpu';

import { loadBenchmarkFontAsset, type BenchmarkFontAsset } from './workloads/font-assets';
import type { BenchmarkFontFixture } from './benchmark/font-fixtures';

/** Three on either of its backends, or the TypeGPU renderer. */
type Backend = 'webgpu' | 'webgl2' | 'typegpu';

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
  readonly backend: Backend;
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

interface Change {
  readonly text?: string;
  readonly style?: TextStyle;
  readonly constraints?: Constraints;
}

interface Scene {
  readonly name: string;
  readonly font: BenchmarkFontFixture;
  readonly text: string;
  readonly changes: readonly Change[];
}

const WIDTH = 512;
const HEIGHT = 320;
const SIZE = 24;
const LATIN = 'Affluent office Wavy glyphs flow over several lines, and wrap where they must. ';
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
  (query.get('backend') ?? 'webgpu') as Backend,
);

/**
 * Where TypeGPU draws the text. GPUs round a corner to 1/256 pixel. The engines' sums differ by up to 1/16384 pixel, so a
 * corner halfway between two such steps, as some are at (16.31, 10.17), moves its whole glyph by a step.
 */
const TYPEGPU_POSITION: readonly [number, number] = [16.3105, 10.1705];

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

/** Draws a scene and each of its changes in a root of its own. */
interface Painter {
  readonly backend: Backend;
  draw(scene: Scene, font: Font<RasterFormatMetadata>, glyphInfo: boolean, name: string): Promise<Uint8Array[]>;
  dispose(): void;
}

async function threePainter(forceWebGL: boolean): Promise<Painter> {
  // Imported late, so that the module's exports are captured first.
  const { createBenchmarkThreeRoot, disposeBenchmarkThreeRoot } = await import('./three-root');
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
  return {
    backend: renderer.backend instanceof THREE.WebGLBackend ? 'webgl2' : 'webgpu',
    async draw(scene, font, glyphInfo, name) {
      const root = createBenchmarkThreeRoot(name, { glyphInfo });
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
        for (const change of [{}, ...scene.changes]) {
          Object.assign(text, change);
          await renderer.renderAsync(world, camera);
          frames.push((await renderer.readRenderTargetPixelsAsync(target, 0, 0, WIDTH, HEIGHT)) as Uint8Array);
        }
        return frames;
      } finally {
        disposeBenchmarkThreeRoot(root);
      }
    },
    dispose() {
      target.dispose();
      renderer.dispose();
    },
  };
}

async function typeGpuPainter(): Promise<Painter> {
  const { createFontStack, glyph } = await import('@pmndrs/glyph');
  const { defineTypeGpuConfig } = await import('@pmndrs/glyph/typegpu');
  await glyph.init();
  const adapter = await navigator.gpu.requestAdapter();
  if (adapter === null) throw new Error('the flat draw proof needs a WebGPU adapter');
  const device = await adapter.requestDevice();
  const invalid: string[] = [];
  device.addEventListener('uncapturederror', ({ error }) => invalid.push(error.message));
  const format = 'rgba8unorm';
  const root = tgpu.initFromDevice({ device });
  const plain = glyph.handle('flat-draw:typegpu', defineTypeGpuConfig({ root, format }));
  const painted = glyph.handle(
    'flat-draw:typegpu:info',
    defineTypeGpuConfig({
      root,
      format,
      glyphInfo: true,
      transformColor: (color, _position, glyphIndex, glyphOrigin) => {
        'use gpu';
        const index = d.f32((glyphIndex % 255) + 1) / 255;
        return d.vec4f(index, glyphOrigin.x / WIDTH, glyphOrigin.y / HEIGHT, color.a);
      },
    }),
  );
  const target = device.createTexture({
    size: [WIDTH, HEIGHT],
    format,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  // 512 four-byte pixels make a row that WebGPU can copy without padding.
  const readback = device.createBuffer({
    size: WIDTH * HEIGHT * 4,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  return {
    backend: 'typegpu',
    async draw(scene, font, glyphInfo, name) {
      const drawn = (glyphInfo ? painted : plain)(name);
      const text = drawn.createText({
        font: createFontStack(font as Font<typeof bitmap | typeof msdf | typeof slug>),
        text: scene.text,
        style: { fontSize: SIZE, color: '#ffffff' },
        constraints: { width: { mode: 'exact', size: 480 } },
        position: TYPEGPU_POSITION,
      });
      try {
        const frames: Uint8Array[] = [];
        for (const change of [{}, ...scene.changes]) {
          text.update(change);
          glyph.shape();
          const encoder = device.createCommandEncoder();
          const pass = encoder.beginRenderPass({
            colorAttachments: [
              { view: target.createView(), clearValue: [0, 0, 0, 1], loadOp: 'clear', storeOp: 'store' },
            ],
          });
          drawn.draw(pass, { width: WIDTH, height: HEIGHT });
          pass.end();
          encoder.copyTextureToBuffer({ texture: target }, { buffer: readback, bytesPerRow: WIDTH * 4 }, [
            WIDTH,
            HEIGHT,
          ]);
          device.queue.submit([encoder.finish()]);
          await readback.mapAsync(GPUMapMode.READ);
          frames.push(new Uint8Array(readback.getMappedRange()).slice());
          readback.unmap();
          if (invalid.length !== 0) throw new Error(`TypeGPU drew an invalid frame: ${invalid.join(' | ')}`);
        }
        return frames;
      } finally {
        text.dispose();
        drawn.dispose();
      }
    },
    dispose() {
      plain.dispose();
      painted.dispose();
      target.destroy();
      readback.destroy();
      device.destroy();
    },
  };
}

/** Draws every scene and step with the retained engine and again with the flat one. */
async function prove(technique: BenchmarkFontAsset['technique'], backend: Backend): Promise<FlatDrawResult> {
  const painter = await (backend === 'typegpu' ? typeGpuPainter() : threePainter(backend === 'webgl2'));
  const draw = async (
    scene: Scene,
    font: Font<RasterFormatMetadata>,
    glyphInfo: boolean,
    flat: boolean,
  ): Promise<Uint8Array[]> => {
    // Loading a font is what makes the engine.
    const engine = await backing;
    engine.pmndrs_glyph_flat_stand_in(flat ? 1 : 0);
    try {
      return await painter.draw(scene, font, glyphInfo, `flat-draw-${scene.name}-${String(flat)}`);
    } finally {
      engine.pmndrs_glyph_flat_stand_in(0);
    }
  };

  const steps: FlatDrawStep[] = [];
  try {
    for (const scene of SCENES) {
      const { loaded } = await loadBenchmarkFontAsset(
        technique === 'bitmap'
          ? {
              technique,
              fixture: scene.font,
              delivery: 'baked',
              bitmapDensity: 'live',
            }
          : { technique, fixture: scene.font, delivery: 'baked' },
      );
      for (const glyphInfo of [false, true]) {
        const place = `/${technique}/${backend}/${scene.name}/${String(glyphInfo)}`;
        const retained = reference === 'load' ? await keptFrames(place) : await draw(scene, loaded, glyphInfo, false);
        if (reference === 'save') {
          await keepFrames(place, retained);
          continue;
        }
        const flat = await draw(scene, loaded, glyphInfo, true);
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
      backend: painter.backend,
      steps,
      published: (await backing).pmndrs_glyph_flat_stand_in_count(),
    };
  } finally {
    painter.dispose();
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
