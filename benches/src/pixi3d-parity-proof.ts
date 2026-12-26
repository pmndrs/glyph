// Real-device proof for `@pmndrs/glyph/pixi3d`: the same scenes through PixiJS 3D (WebGPU or WebGL2, from `?backend=`)
// and through Glyph's Three renderer on WebGPU, at the same camera, read back as pixels.
import { Box, Container3D, CubeGeometry, DirectionalLight, FlatMaterial, Material3D, Mesh3D, View3D } from '@pixi/3d';
import { bitmap, glyph, msdf, slug, span, txt, type FontFace } from '@pmndrs/glyph';
import { definePixi3DConfig, Pixi3DTextMaterial, type Pixi3DText } from '@pmndrs/glyph/pixi3d';
import { defineThreeConfig } from '@pmndrs/glyph/three';
import { Application } from 'pixi.js';
import * as THREE from 'three/webgpu';

import devanagariBitmapUrl from '../fixtures/rendering/noto-sans-devanagari-bitmap-16-32.font.glb?url';
import devanagariMsdfUrl from '../fixtures/rendering/noto-sans-devanagari-mtsdf.font.glb?url';
import devanagariSlugUrl from '../fixtures/rendering/noto-sans-devanagari-slug.font.glb?url';
import fredokaBitmapUrl from '../fixtures/rendering/fredoka-issue-216-bitmap-16.font.glb?url';
import interBitmapUrl from '../fixtures/rendering/inter-bitmap-16-32.font.glb?url';
import interMsdfUrl from '../fixtures/rendering/inter-mtsdf.font.glb?url';
import interSlugUrl from '../fixtures/rendering/inter-slug.font.glb?url';
import msdfManifest from '../fixtures/rendering/showcase-mtsdf-fixtures-v0.json' with { type: 'json' };
import slugManifest from '../fixtures/rendering/showcase-slug-fixtures-v0.json' with { type: 'json' };
import type { Pixi3DBackend, Pixi3DParityCheck, Pixi3DParityCost, Pixi3DParityProof } from './pixi3d-parity-contract';
import { ROW_END_TEXTS } from './row-end-coverage';
import { SNAPPED_ROWS } from './snapped-bitmap-rows';
import { fetchAuthenticatedAsset } from './workloads/font-assets/authenticated-asset';

const WIDTH = 832;
const HEIGHT = 600;

type Technique = 'msdf' | 'slug' | 'bitmap';
/** `narrow`: a Bitmap font whose page is 1021 texels wide, not a whole number of 4-byte R8 rows. */
type Script = 'latin' | 'devanagari' | 'narrow';
type Style = NonNullable<Parameters<Pixi3DText['update']>[0]['style']>;
interface Item {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly style: Style;
  readonly script?: Script;
  /** Paragraph width; omitted items do not wrap. */
  readonly width?: number;
}
interface Scene {
  readonly technique: Technique;
  readonly items: readonly Item[];
  /** A perspective camera over a rotated page instead of the pixel-aligned orthographic view. */
  readonly perspective?: boolean;
  /** Under `perspective`, the page's turn about its centre in place of the usual one, and whether it is mirrored in x. */
  readonly pose?: { readonly rotation: readonly [number, number, number]; readonly mirrored?: boolean };
  /** Pixi only: mount this many items and draw, then add the rest 16 at a time with a shape and a frame each. */
  readonly grownFrom?: number;
  /** Pixi only: mount each item with its first character, then reveal it over 6 shaped frames. */
  readonly arriving?: boolean;
  /** Pixi only: mount every item as `Label <index>`, draw, then set the scene's text and draw again. */
  readonly edited?: boolean;
  /** Pixi only: mount each item at this paragraph width, draw, then set the scene's width and draw again. */
  readonly widenedFrom?: number;
  /** Both renderers sample Bitmap pages with the nearest texel (`bitmapFilter: 'nearest'`). */
  readonly nearest?: boolean;
  /** Both renderers draw MSDF text with the small-text filter (`msdfMinification: true`). */
  readonly minification?: boolean;
  /** Every text of both renderers is constructed with `pixelSnapping: true`. */
  readonly snapped?: boolean;
}

const backend: Pixi3DBackend = new URLSearchParams(location.search).get('backend') === 'webgl' ? 'webgl' : 'webgpu';
const drawCalls = countDrawCalls();
window.pixi3dParity = start();

/**
 * Counts GPU draw calls from here on. A WebGPU render bundle's draws are counted each time the bundle is executed,
 * and a WebGL multi-draw is one call.
 */
function countDrawCalls(): { count: number } {
  const calls = { count: 0 };
  const counted = <Target extends object>(
    target: Target | undefined,
    names: readonly string[],
    add: (owner: object) => void,
  ) => {
    if (target === undefined) return;
    for (const name of names) {
      const original = (target as Record<string, unknown>)[name];
      if (typeof original !== 'function') continue;
      (target as Record<string, unknown>)[name] = function (this: object, ...values: unknown[]): unknown {
        add(this);
        return (original as (...values: unknown[]) => unknown).apply(this, values);
      };
    }
  };
  const gpuDraws = ['draw', 'drawIndexed', 'drawIndirect', 'drawIndexedIndirect'];
  if (typeof GPURenderPassEncoder !== 'undefined') {
    counted(GPURenderPassEncoder.prototype, gpuDraws, () => void (calls.count += 1));
    const recorded = new WeakMap<object, number>();
    counted(GPURenderBundleEncoder.prototype, gpuDraws, (encoder) =>
      recorded.set(encoder, (recorded.get(encoder) ?? 0) + 1),
    );
    const finish = GPURenderBundleEncoder.prototype.finish;
    GPURenderBundleEncoder.prototype.finish = function (this: GPURenderBundleEncoder, descriptor) {
      const bundle = finish.call(this, descriptor);
      recorded.set(bundle, recorded.get(this) ?? 0);
      return bundle;
    };
    const execute = GPURenderPassEncoder.prototype.executeBundles;
    GPURenderPassEncoder.prototype.executeBundles = function (this: GPURenderPassEncoder, bundles) {
      for (const bundle of bundles) calls.count += recorded.get(bundle) ?? 0;
      execute.call(this, bundles);
    };
  }
  const glDraws = ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements'];
  counted(WebGL2RenderingContext.prototype, glDraws, () => void (calls.count += 1));
  const getExtension = WebGL2RenderingContext.prototype.getExtension;
  const wrapped = new WeakSet<object>();
  WebGL2RenderingContext.prototype.getExtension = function (this: WebGL2RenderingContext, name: string): unknown {
    const extension = (getExtension as (this: WebGL2RenderingContext, name: string) => unknown).call(this, name) as
      | object
      | null;
    if (extension !== null && name === 'WEBGL_multi_draw' && !wrapped.has(extension)) {
      wrapped.add(extension);
      const multiDraws = [
        'multiDrawArraysWEBGL',
        'multiDrawElementsWEBGL',
        'multiDrawArraysInstancedWEBGL',
        'multiDrawElementsInstancedWEBGL',
      ];
      counted(Object.getPrototypeOf(extension) as object, multiDraws, () => void (calls.count += 1));
    }
    return extension;
  } as typeof getExtension;
  return calls;
}

const SAMPLE = 'Glyph Ag fj Wy @%';
const DEVANAGARI = 'नमस्ते दुनिया, हिन्दी क्षत्रिय';
const PARAGRAPH =
  'Glyph shapes, breaks and positions text once, and every renderer draws the same glyph records. ' +
  'This paragraph wraps at its constraint width, so a width change moves whole words between lines.';

function sizes(technique: Technique, script: Script = 'latin'): Scene {
  const text = script === 'devanagari' ? DEVANAGARI : SAMPLE;
  const steps = technique === 'bitmap' ? [16, 24, 32, 48, 64] : [6, 9, 12, 16, 24, 40, 64];
  const items: Item[] = [];
  let y = 6;
  const language = script === 'devanagari' ? { language: 'hi' } : {};
  // One row per text: overlapping translucent texts would compare the engines' draw-order rules, not their glyphs.
  for (const size of steps) {
    items.push({ text, x: 8, y, script, style: { fontSize: size, color: '#ffffff', ...language } });
    y += size * 1.2 + 2;
    items.push({ text, x: 8, y, script, style: { fontSize: size, color: '#80c0ff', opacity: 0.6, ...language } });
    y += size * 1.2 + 2;
  }
  return { technique, items };
}

/** The row-end glyphs at 200 px. The driver holds Slug to MSDF on this scene. */
function rowEnd(technique: Technique): Scene {
  return {
    technique,
    items: ROW_END_TEXTS.map((text, index) => ({
      text,
      x: 16,
      y: 16 + index * 280,
      style: { fontSize: 200, color: '#ffffff' },
    })),
  };
}

function effects(): Scene {
  const items: Item[] = [];
  let y = 6;
  for (const size of [9, 16, 24, 40, 64]) {
    items.push({
      text: SAMPLE,
      x: 8,
      y,
      style: { fontSize: size, color: '#ffffff', outline: { color: '#ff3030', width: size / 16 } },
    });
    y += size * 1.2 + 4;
    items.push({
      text: SAMPLE,
      x: 8,
      y,
      style: { fontSize: size, color: '#ffffff', shadow: { color: '#3060ff', offset: [size / 20, size / 24] } },
    });
    y += size * 1.2 + 4;
  }
  return { technique: 'msdf', items };
}

/** Fill, outline and shadow at the sizes the small-text MSDF filter is for, all below the atlas size. */
function small(left = 8, top = 8.3): Scene {
  const items: Item[] = [];
  // Off the pixel grid: at whole positions some of these quads' edges fall exactly on pixel centres, which PixiJS 3D's
  // y-flipped WebGL path gives to the other row.
  let y = top;
  for (const size of [8, 12, 16, 20]) {
    // An outline inside the baked distance range; `msdf-outline-limit` holds the ones at and past it.
    const outline = { color: '#ff3030', width: size / 32 };
    items.push({ text: SAMPLE, x: left, y, style: { fontSize: size, color: '#ffffff' } });
    items.push({ text: SAMPLE, x: left + size * 11, y, style: { fontSize: size, color: '#ffffff', outline } });
    y += size * 1.5 + 4;
    const shadow = { color: '#3060ff', offset: [size / 20, size / 24] as const };
    items.push({ text: SAMPLE, x: left, y, style: { fontSize: size, color: '#ffffff', shadow } });
    items.push({ text: SAMPLE, x: left + size * 11, y, style: { fontSize: size, color: '#ffffff', outline, shadow } });
    y += size * 1.5 + 4;
  }
  return { technique: 'msdf', items, minification: true };
}

/** Outlines at and past the reach of the baked distance field, where only a saturated distance is left. */
function outlineLimit(): Scene {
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
    items.push({ text: 'Wy fj Ag @%', x: 8.3, y, style });
    y += size * 1.5 + 4;
  }
  return { technique: 'msdf', items };
}

/** The small text near the page centre, turned about it, so every turn keeps it on screen. */
function posed(pose: NonNullable<Scene['pose']>): Scene {
  return { ...small(200, 230), perspective: true, pose };
}

function labels(technique: Technique, count = 200): Scene {
  return {
    technique,
    items: Array.from({ length: count }, (_, index) => ({
      text: `Label ${String(index)}`,
      x: 2 + (index % 25) * 32,
      y: 1 + Math.floor(index / 25) * 14.9,
      style: { fontSize: technique === 'bitmap' ? 16 : 7 + (index % 5), color: '#ffffff' },
    })),
  };
}

function paragraph(technique: Technique, width: number): Scene {
  return {
    technique,
    items: [16, 24].map((size, index) => ({
      text: PARAGRAPH,
      x: 12,
      y: 12 + index * 220,
      width,
      style: { fontSize: size, color: '#ffffff' },
    })),
  };
}

function arriving(technique: Technique): Scene {
  const lines = [
    'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
    'abcdefghijklmnopqrstuvwxyz',
    '0123456789 !"#$%&\'()*+,-./:;<=>?@[]^_`{|}~',
  ];
  const items: Item[] = [];
  let y = 6;
  for (const size of technique === 'bitmap' ? [16, 32] : [14, 22, 34]) {
    for (const text of lines) {
      items.push({ text, x: 8, y, style: { fontSize: size, color: '#ffffff' } });
      y += size * 1.2 + 2;
    }
  }
  return { technique, items, arriving: true };
}

function grown(technique: Technique): Scene {
  return { ...labels(technique, 400), grownFrom: 40 };
}

function edited(technique: Technique): Scene {
  return {
    ...labels(technique),
    items: labels(technique).items.map((item, index) =>
      index % 3 === 0 ? { ...item, text: `Edit ${String(index)}` } : item,
    ),
    edited: true,
  };
}

/**
 * Strikes at their own sizes (1:1), on whole-pixel positions and at fractional ones, some underlined: snapping rounds
 * every glyph quad and decoration corner onto the pixel grid, so both filters read whole texels.
 */
function snapped(nearest: boolean): Scene {
  const items: Item[] = [];
  for (const { x: left, y } of SNAPPED_ROWS) {
    items.push({
      text: 'Snapped 16 px: Glyph Ag fj Wy',
      x: left,
      y,
      style: { fontSize: 16, color: '#ffffff' },
    });
    items.push({ text: 'Snapped 32 px: Ag', x: left, y: y + 24, style: { fontSize: 32, color: '#ffffff' } });
    items.push({
      text: 'Underlined 0123',
      x: left + 410,
      y,
      // White decorations: PixiJS 3D's decoration material encodes its paint for display (the package's lit default),
      // which the proof's unlit display-space text material does not, so only full-intensity paint stores alike.
      style: { fontSize: 16, color: '#80c0ff', decoration: { underline: true, color: '#ffffff' } },
    });
    items.push({
      text: 'Struck 32',
      x: left + 410,
      y: y + 24,
      style: { fontSize: 32, color: '#ffffff', opacity: 0.6, decoration: { lineThrough: true } },
    });
  }
  return { technique: 'bitmap', items, snapped: true, nearest };
}

/**
 * Green glyphs crossed by a red underline and line-through: the underline draws under the descenders and the
 * line-through over the ink, as Three paints them, whatever order the meshes joined the view in.
 */
function decorated(technique: Technique): Scene {
  const decoration = { underline: true, lineThrough: true, color: '#ff0000', thickness: 6 };
  return {
    technique,
    items: [
      { text: 'gjpy Hxkl', x: 60, y: 80, style: { fontSize: 64, color: '#00ff00', decoration } },
      { text: 'Quietly, yes', x: 60, y: 260, style: { fontSize: 40, color: '#00ff00', decoration } },
    ],
  };
}

const scenes: Readonly<Record<string, Scene>> = {
  'msdf-sizes': sizes('msdf'),
  'msdf-effects': effects(),
  'msdf-outline-limit': outlineLimit(),
  'msdf-outline-limit-filtered': { ...outlineLimit(), minification: true },
  'msdf-small': small(),
  'msdf-small-tilted': posed({ rotation: [-1.1, 0.5, 0] }),
  'msdf-small-turned': posed({ rotation: [0, 0, 0.5] }),
  'msdf-small-mirrored': posed({ rotation: [0, 0, 0], mirrored: true }),
  'msdf-paragraph': paragraph('msdf', 380),
  'msdf-labels': labels('msdf'),
  'msdf-devanagari': sizes('msdf', 'devanagari'),
  'msdf-arriving': arriving('msdf'),
  'msdf-grown': grown('msdf'),
  'msdf-edit': edited('msdf'),
  'msdf-width': { ...paragraph('msdf', 520), widenedFrom: 260 },
  'msdf-persp': { ...sizes('msdf'), perspective: true },
  'msdf-row-end': rowEnd('msdf'),
  'msdf-decorated': decorated('msdf'),
  'slug-sizes': sizes('slug'),
  'slug-row-end': rowEnd('slug'),
  'slug-decorated': decorated('slug'),
  'slug-paragraph': paragraph('slug', 380),
  'slug-labels': labels('slug'),
  'slug-devanagari': sizes('slug', 'devanagari'),
  'slug-arriving': arriving('slug'),
  'slug-grown': grown('slug'),
  'slug-edit': edited('slug'),
  'slug-width': { ...paragraph('slug', 520), widenedFrom: 260 },
  'slug-persp': { ...sizes('slug'), perspective: true },
  'bitmap-sizes': sizes('bitmap'),
  'bitmap-paragraph': paragraph('bitmap', 380),
  'bitmap-labels': labels('bitmap'),
  'bitmap-devanagari': sizes('bitmap', 'devanagari'),
  'bitmap-arriving': arriving('bitmap'),
  'bitmap-grown': grown('bitmap'),
  'bitmap-edit': edited('bitmap'),
  'bitmap-width': { ...paragraph('bitmap', 520), widenedFrom: 260 },
  'bitmap-decorated': decorated('bitmap'),
  'bitmap-narrow-page': sizes('bitmap', 'narrow'),
  // The sizes scene read texel by texel. Nearest sampling picks a texel by convention where a pixel centre lies
  // exactly on a texel edge (Three's WebGPU texel load floors, a sampler rounds in fixed point), and these strikes'
  // quads sit on half pixels, so each row starts on a whole pixel moved 0.3 px, off texel edges at 1x, 1.5x and 2x.
  // Named apart from `bitmap-*`: snapped quads own whole pixels, so WebGL's pixel-centre edge budget does not apply.
  'snapped-bitmap': snapped(false),
  'snapped-bitmap-nearest': snapped(true),
  'bitmap-nearest': {
    ...sizes('bitmap'),
    items: sizes('bitmap').items.map((item) => ({ ...item, x: item.x + 0.3, y: Math.round(item.y) + 0.3 })),
    nearest: true,
  },
};

async function start(): Promise<Pixi3DParityProof> {
  await glyph.init();
  const fixtureBytes = async (url: string, manifest: typeof msdfManifest | typeof slugManifest, fixture: string) => {
    const artifact = manifest.artifacts.find((candidate) => candidate.fontFixture === fixture);
    if (artifact === undefined) throw new Error(`fixture manifest for ${fixture} is missing`);
    return new Blob([await fetchAuthenticatedAsset(url, artifact, `${fixture} fixture`)], {
      type: 'model/gltf-binary',
    });
  };
  type AnyFace = FontFace<typeof msdf> | FontFace<typeof slug> | FontFace<ReturnType<typeof bitmap>>;
  const interMsdf = glyph.fontFace(await fixtureBytes(interMsdfUrl, msdfManifest, 'inter'), { format: msdf });
  const interSlug = glyph.fontFace(await fixtureBytes(interSlugUrl, slugManifest, 'inter'), { format: slug });
  const fonts: Record<Technique, Record<Script, AnyFace>> = {
    msdf: {
      latin: interMsdf,
      narrow: interMsdf,
      devanagari: glyph.fontFace(await fixtureBytes(devanagariMsdfUrl, msdfManifest, 'noto-sans-devanagari'), {
        format: msdf,
      }),
    },
    slug: {
      latin: interSlug,
      narrow: interSlug,
      devanagari: glyph.fontFace(await fixtureBytes(devanagariSlugUrl, slugManifest, 'noto-sans-devanagari'), {
        format: slug,
      }),
    },
    bitmap: {
      latin: glyph.fontFace(interBitmapUrl, { format: bitmap({ strikes: [16, 32] }) }),
      devanagari: glyph.fontFace(devanagariBitmapUrl, { format: bitmap({ strikes: [16, 32] }) }),
      narrow: glyph.fontFace(fredokaBitmapUrl, { format: bitmap({ strikes: [16] }) }),
    },
  };
  await Promise.all(Object.values(fonts).flatMap((faces) => Object.values(faces).map((font) => font.load())));
  const fontOf = (scene: Scene, item: Item) => fonts[scene.technique][item.script ?? 'latin'];

  // Three: an 8-bit linear target with no output transform, as in the TypeGPU parity proof.
  const threeCanvas = document.querySelector<HTMLCanvasElement>('#three')!;
  const renderer = new THREE.WebGPURenderer({ canvas: threeCanvas, antialias: false });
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
  const threeHandle = glyph.handle('pixi3d-parity:three', defineThreeConfig({}));
  const threeNearest = glyph.handle('pixi3d-parity:three-nearest', defineThreeConfig({ bitmapFilter: 'nearest' }));
  const threeMinified = glyph.handle('pixi3d-parity:three-minified', defineThreeConfig({ msdfMinification: true }));
  const pixelCamera = new THREE.OrthographicCamera(0, WIDTH, 0, -HEIGHT, 0.1, 10);
  pixelCamera.position.z = 1;
  const perspectiveCamera = new THREE.PerspectiveCamera(50, WIDTH / HEIGHT, 10, 4000);
  perspectiveCamera.position.set(WIDTH / 2 + 60, -HEIGHT / 2 - 40, 640);
  perspectiveCamera.lookAt(WIDTH / 2, -HEIGHT / 2, 0);

  // PixiJS 3D: no MSAA, the same cameras, and an unlit material in display space, so the stored value is the same
  // linear blend Three stores. The package's default lit PBR material has no unlit Three counterpart.
  const app = new Application();
  await app.init({
    canvas: document.querySelector<HTMLCanvasElement>('#pixi')!,
    width: WIDTH,
    height: HEIGHT,
    preference: backend,
    antialias: false,
    resolution: 1,
    autoStart: false,
    background: 0x000000,
    preserveDrawingBuffer: true,
  });
  if (app.renderer.name !== backend) throw new Error(`PixiJS chose ${app.renderer.name}, not ${backend}`);
  const view = new View3D({ width: WIDTH, height: HEIGHT, background: 0x000000, toneMapping: 'none' });
  app.stage.addChild(view);
  const pixiHandle = glyph.handle('pixi3d-parity:pixi', definePixi3DConfig());
  const pixiNearest = glyph.handle('pixi3d-parity:pixi-nearest', definePixi3DConfig({ bitmapFilter: 'nearest' }));
  const pixiMinified = glyph.handle('pixi3d-parity:pixi-minified', definePixi3DConfig({ msdfMinification: true }));
  /** The handle whose config suits the scene. */
  const threeFor = (scene: Scene) =>
    scene.minification === true ? threeMinified : scene.nearest === true ? threeNearest : threeHandle;
  const pixiFor = (scene: Scene) =>
    scene.minification === true ? pixiMinified : scene.nearest === true ? pixiNearest : pixiHandle;
  const unlit = new Pixi3DTextMaterial({
    shared: true,
    nativeRecords: true,
    create: ({ bits }) => new FlatMaterial({ alphaMode: 'blend', doubleSided: true, fog: false, extraBits: bits }),
  });
  /** The same material made for each mesh rather than shared. */
  const unlitPerMesh = new Pixi3DTextMaterial({
    create: ({ bits }) => new FlatMaterial({ alphaMode: 'blend', doubleSided: true, fog: false, extraBits: bits }),
  });

  const textOptions = (scene: Scene, item: Item, text = item.text, width = item.width) => ({
    font: fontOf(scene, item),
    text,
    style: item.style,
    ...(scene.snapped === true ? { pixelSnapping: true } : {}),
    ...(width === undefined
      ? { layout: { wrap: 'none' as const } }
      : { constraints: { width: { mode: 'at-most' as const, size: width } } }),
  });

  function threePage(world: THREE.Scene, scene: Scene): THREE.Object3D {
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
  }

  async function captureThree(scene: Scene, target = threeTarget): Promise<Uint8Array> {
    const world = new THREE.Scene();
    const sheet = threePage(world, scene);
    const texts: { removeFromParent(): unknown; dispose(): void }[] = [];
    try {
      for (const item of scene.items) {
        const handle = threeFor(scene);
        const text = handle.createText(textOptions(scene, item) as Parameters<typeof handle.createText>[0]);
        text.position.set(item.x, -item.y, 0);
        sheet.add(text);
        texts.push(text);
      }
      glyph.shape();
      renderer.render(world, scene.perspective === true ? perspectiveCamera : pixelCamera);
      const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, target.width, target.height);
      return new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength).slice();
    } finally {
      for (const text of texts) {
        text.removeFromParent();
        text.dispose();
      }
      glyph.shape();
    }
  }

  function pixiPage(scene: Scene): { root: Container3D; sheet: Container3D } {
    const root = new Container3D();
    view.root.addChild(root);
    const camera = view.camera;
    if (scene.perspective !== true) {
      camera.useOrthographic(WIDTH / 2, 0.1, 10);
      camera.position.set(WIDTH / 2, -HEIGHT / 2, 1);
      // A perspective scene aimed the camera with lookAt, which writes its quaternion: reset that, not the Euler.
      camera.quaternion.identity();
      return { root, sheet: root };
    }
    camera.usePerspective(50, 10, 4000);
    camera.position.set(WIDTH / 2 + 60, -HEIGHT / 2 - 40, 640);
    camera.lookAt({ x: WIDTH / 2, y: -HEIGHT / 2, z: 0 });
    const plane = new Container3D();
    plane.position.set(WIDTH / 2, -HEIGHT / 2, 0);
    plane.rotation.set(...(scene.pose?.rotation ?? [-0.5, 0.45, 0.08]));
    if (scene.pose?.mirrored === true) plane.scale.set(-1, 1, 1);
    const sheet = new Container3D();
    sheet.position.set(-WIDTH / 2, HEIGHT / 2, 0);
    plane.addChild(sheet);
    root.addChild(plane);
    return { root, sheet };
  }

  /**
   * Draws one frame and reads the canvas back in the same task, before the swap chain can present it. No scene calls
   * `glyph.shape()` for PixiJS 3D: the render publishes what the task changed.
   */
  function pixiFrame(scale = 1): Uint8Array {
    app.render();
    const surface = new OffscreenCanvas(WIDTH * scale, HEIGHT * scale);
    const context = surface.getContext('2d', { colorSpace: 'srgb' })!;
    context.drawImage(app.canvas, 0, 0);
    return new Uint8Array(context.getImageData(0, 0, WIDTH * scale, HEIGHT * scale).data.buffer);
  }

  /** `prepare` runs on the scene's texts before the judged frame; `scale` is the renderer's resolution. */
  function capturePixi(
    scene: Scene,
    scale = 1,
    prepare: (texts: readonly Pixi3DText[]) => void = () => {},
  ): { pixels: Uint8Array; meshes: number } {
    const { root, sheet } = pixiPage(scene);
    const texts: Pixi3DText[] = [];
    const mount = (items: readonly Item[]) => {
      for (const item of items) {
        const index = texts.length;
        const text =
          scene.arriving === true
            ? item.text.slice(0, 1)
            : scene.edited === true
              ? `Label ${String(index)}`
              : item.text;
        const handle = pixiFor(scene);
        const created = handle.createText({
          ...textOptions(scene, item, text, scene.widenedFrom ?? item.width),
          material: unlit,
        } as Parameters<typeof handle.createText>[0]);
        created.position.set(item.x, -item.y, 0);
        sheet.addChild(created);
        texts.push(created);
      }
    };
    try {
      mount(scene.items.slice(0, scene.grownFrom));
      pixiFrame();
      if (scene.grownFrom !== undefined) {
        for (let from = scene.grownFrom; from < scene.items.length; from += 16) {
          mount(scene.items.slice(from, from + 16));
          pixiFrame();
        }
      }
      if (scene.arriving === true) {
        for (let step = 1; step <= 6; step += 1) {
          for (const [index, item] of scene.items.entries()) {
            texts[index]!.text = item.text.slice(0, Math.ceil((item.text.length * step) / 6));
          }
          pixiFrame();
        }
      }
      if (scene.edited === true) {
        for (const [index, item] of scene.items.entries()) texts[index]!.text = item.text;
      }
      if (scene.widenedFrom !== undefined) {
        for (const [index, item] of scene.items.entries()) {
          texts[index]!.constraints = { width: { mode: 'at-most', size: item.width! } };
        }
      }
      pixiFrame(scale);
      prepare(texts);
      const pixels = pixiFrame(scale);
      const meshes = texts.reduce((count, text) => count + text.children.length, 0);
      return { pixels, meshes };
    } finally {
      for (const text of texts) text.dispose();
      root.destroy({ children: true });
      // The next scene's first frame publishes the disposal with its own texts.
    }
  }

  /** Resolves once the GPU has finished everything submitted so far. */
  async function gpuDone(): Promise<void> {
    const pixi = app.renderer as unknown as {
      gpu?: { device: GPUDevice };
      gl?: WebGL2RenderingContext;
    };
    if (pixi.gpu !== undefined) await pixi.gpu.device.queue.onSubmittedWorkDone();
    else pixi.gl?.finish();
  }

  async function costPixi(scene: Scene, frames: number, offscreen: boolean): Promise<Pixi3DParityCost> {
    const { root, sheet } = pixiPage(scene);
    const texts: Pixi3DText[] = [];
    try {
      for (const item of scene.items) {
        const handle = pixiFor(scene);
        const text = handle.createText({ ...textOptions(scene, item), material: unlit } as Parameters<
          typeof handle.createText
        >[0]);
        text.position.set(item.x, -item.y, 0);
        sheet.addChild(text);
        texts.push(text);
      }
      if (offscreen) view.camera.position.x += WIDTH * 4;
      // Warm: publication, pipelines and uploads belong to the first frames, not to a steady one.
      for (let frame = 0; frame < 8; frame += 1) app.render();
      await gpuDone();
      const before = drawCalls.count;
      app.render();
      const draws = drawCalls.count - before;
      const times: number[] = [];
      for (let frame = 0; frame < frames; frame += 1) {
        const started = performance.now();
        app.render();
        await gpuDone();
        times.push(performance.now() - started);
      }
      times.sort((left, right) => left - right);
      const meshes = texts.reduce((count, text) => count + text.children.length, 0);
      return { texts: texts.length, meshes, draws, frameMs: times[times.length >> 1]! };
    } finally {
      for (const text of texts) text.dispose();
      root.destroy({ children: true });
      app.render();
    }
  }

  const litPixels = (pixels: Uint8Array): number => {
    let lit = 0;
    for (let offset = 0; offset < pixels.length; offset += 4) {
      if (Math.max(pixels[offset]!, pixels[offset + 1]!, pixels[offset + 2]!) > 0) lit += 1;
    }
    return lit;
  };
  const differingPixels = (left: Uint8Array, right: Uint8Array): number => {
    let differing = 0;
    for (let offset = 0; offset < left.length; offset += 4) {
      if (
        left[offset] !== right[offset] ||
        left[offset + 1] !== right[offset + 1] ||
        left[offset + 2] !== right[offset + 2]
      )
        differing += 1;
    }
    return differing;
  };

  /**
   * PixiJS 3D culls a text's draws by the bounds Glyph states. With the camera moved so texts cross every edge of the
   * view, a culled frame must equal the frame of the same view with culling off, pixel for pixel: culling may only
   * ever drop a draw that lights nothing.
   */
  function cullingCheck(): Pixi3DParityCheck {
    const facts: string[] = [];
    const failures: string[] = [];
    const judge = (label: string, mount: (sheet: Container3D) => Pixi3DText[], scene: Scene): void => {
      const { root, sheet } = pixiPage(scene);
      const texts = mount(sheet);
      const home = view.camera.position.clone();
      try {
        let lit = 0;
        let differing = 0;
        const shifts = [
          [0, 0],
          [0.47, 0],
          [-0.47, 0],
          [0, 0.47],
          [0, -0.47],
          [0.83, 0.83],
          [-0.83, -0.83],
        ] as const;
        for (const [x, y] of shifts) {
          view.camera.position.set(home.x + x * WIDTH, home.y + y * HEIGHT, home.z);
          view.cull = 'gpu';
          const culled = pixiFrame();
          view.cull = 'off';
          const unculled = pixiFrame();
          lit += litPixels(unculled);
          differing += differingPixels(culled, unculled);
        }
        facts.push(
          `${label}: ${String(lit)} lit pixels over ${String(shifts.length)} cameras, ${String(differing)} differ when culled`,
        );
        if (lit < 1000) failures.push(`${label}: only ${String(lit)} pixels lit, so the check saw no text`);
        if (differing !== 0) failures.push(`${label}: culling changed ${String(differing)} pixels`);
      } finally {
        view.cull = 'gpu';
        view.camera.position.copyFrom(home);
        for (const text of texts) text.dispose();
        root.destroy({ children: true });
      }
    };
    const mountScene = (scene: Scene, options: { material?: Pixi3DTextMaterial }) => (sheet: Container3D) =>
      scene.items.map((item) => {
        const handle = pixiFor(scene);
        const text = handle.createText({
          ...textOptions(scene, item),
          material: options.material ?? unlit,
        } as Parameters<typeof handle.createText>[0]);
        text.position.set(item.x, -item.y, 0);
        sheet.addChild(text);
        return text;
      });
    for (const name of [
      'bitmap-labels',
      'snapped-bitmap',
      'msdf-labels',
      'msdf-effects',
      'msdf-persp',
      'slug-labels',
      'slug-sizes',
      'slug-persp',
    ]) {
      judge(name, mountScene(scenes[name]!, {}), scenes[name]!);
    }
    // A caller's vertex code carries every glyph 300 px from the quad Glyph placed: half the labels start outside the
    // view and are drawn inside it. Undeclared, the draws are never culled; declared, they are culled by the padded box.
    const carry = 300;
    const carried = (boundsPadding?: number): Pixi3DTextMaterial =>
      new Pixi3DTextMaterial({
        shared: true,
        extraBits: [
          {
            name: 'pixi3d-parity:carry',
            gpu: { vertex: { beforeTransform: `position.x += ${String(carry)}.0;` } },
            gl: { vertex: { beforeTransform: `position.x += ${String(carry)}.0;` } },
          },
        ],
        ...(boundsPadding === undefined ? {} : { boundsPadding }),
        create: ({ bits }) => new FlatMaterial({ alphaMode: 'blend', doubleSided: true, fog: false, extraBits: bits }),
      });
    const shifted = (scene: Scene): Scene => ({
      ...scene,
      items: scene.items.map((item) => ({ ...item, x: item.x - carry })),
    });
    for (const technique of ['bitmap', 'msdf', 'slug'] as const) {
      const scene = shifted(scenes[`${technique}-labels`]!);
      judge(`${technique}-labels carried by a caller bit`, mountScene(scene, { material: carried() }), scene);
      judge(
        `${technique}-labels carried, boundsPadding ${String(carry)}`,
        mountScene(scene, { material: carried(carry) }),
        scene,
      );
    }
    return { facts, failures };
  }

  /** Mean of the brightest channel over the pixels a frame lights, and how many it lights. */
  const brightness = (pixels: Uint8Array): { lit: number; mean: number } => {
    let lit = 0;
    let sum = 0;
    for (let offset = 0; offset < pixels.length; offset += 4) {
      const value = Math.max(pixels[offset]!, pixels[offset + 1]!, pixels[offset + 2]!);
      if (value === 0) continue;
      lit += 1;
      sum += value;
    }
    return { lit, mean: lit === 0 ? 0 : sum / lit };
  };

  /**
   * The package's default material is PixiJS 3D's lit PBR one. A light that shines onto the face of a text lights it
   * and one behind it does not, and a mesh between the light and the text shadows it unless the text opts out.
   */
  function lightingCheck(): Pixi3DParityCheck {
    const facts: string[] = [];
    const failures: string[] = [];
    for (const technique of ['bitmap', 'msdf', 'slug'] as const) {
      const scene = scenes[`${technique}-paragraph`]!;
      const { root, sheet } = pixiPage(scene);
      // A directional light shines along its local -Z: unrotated, straight onto the page the camera reads.
      // The page is 832 by 600 world units, a pixel each. Fitted to the slab below, the shadow map's texels would be
      // over the 0.15 units PixiJS 3D warns about, so the shadow covers the page the texts are on.
      const light = new DirectionalLight({
        intensity: 3,
        castShadow: true,
        shadow: { bounds: Box.fromCenterSize({ x: WIDTH / 2, y: -HEIGHT / 2, z: 0 }, { x: WIDTH, y: HEIGHT, z: 20 }) },
      });
      root.addChild(light);
      const texts = scene.items.map((item) => {
        const text = pixiHandle.createText(textOptions(scene, item) as Parameters<typeof pixiHandle.createText>[0]);
        text.position.set(item.x, -item.y, 0);
        sheet.addChild(text);
        return text;
      });
      // Behind the camera, on the path of the oblique light below to every text of the page.
      const slab = new Mesh3D({
        geometry: new CubeGeometry({ width: WIDTH * 2, height: HEIGHT * 2, depth: 10 }),
        material: new Material3D(),
      });
      slab.position.set(WIDTH / 2 + 600, -HEIGHT / 2, 600);
      try {
        pixiFrame();
        const towards = brightness(pixiFrame());
        light.rotation.set(0, Math.PI, 0);
        const behind = brightness(pixiFrame());
        light.rotation.set(0, Math.PI / 4, 0);
        const oblique = brightness(pixiFrame());
        root.addChild(slab);
        pixiFrame();
        const shadowed = brightness(pixiFrame());
        for (const text of texts) text.receiveShadow = false;
        pixiFrame();
        const exempt = brightness(pixiFrame());
        const total = ({ lit, mean }: { lit: number; mean: number }): number => Math.round(lit * mean);
        facts.push(
          `${technique}: lit from the front ${towards.mean.toFixed(1)} over ${String(towards.lit)} px, from behind ${behind.mean.toFixed(1)} over ${String(behind.lit)} px, obliquely ${oblique.mean.toFixed(1)} over ${String(oblique.lit)} px; under a shadow ${shadowed.mean.toFixed(1)} over ${String(shadowed.lit)} px, with receiveShadow off ${exempt.mean.toFixed(1)} over ${String(exempt.lit)} px`,
        );
        if (towards.lit < 1000 || towards.mean < 64)
          failures.push(`${technique}: a light on the face of the text does not light it`);
        if (total(behind) * 4 > total(towards)) failures.push(`${technique}: a light behind the text lights its face`);
        if (total(oblique) * 4 < total(towards))
          failures.push(`${technique}: an oblique light does not light the text`);
        if (total(shadowed) * 4 > total(oblique))
          failures.push(`${technique}: a mesh in the light's path does not shadow the text`);
        if (total(exempt) * 2 < total(oblique))
          failures.push(`${technique}: receiveShadow: false still shadows the text`);
        // A lone character draws from a native material row on the shared quad, not from the paragraph's vertices.
        for (const text of texts) text.visible = false;
        root.removeChild(slab);
        const lone = pixiHandle.createText({
          font: fontOf(scene, scene.items[0]!),
          text: 'W',
          style: { fontSize: 96 },
        });
        lone.position.set(WIDTH / 2, -HEIGHT / 2, 0);
        sheet.addChild(lone);
        texts.push(lone);
        light.rotation.set(0, 0, 0);
        pixiFrame();
        const loneFront = brightness(pixiFrame());
        light.rotation.set(0, Math.PI, 0);
        const loneBehind = brightness(pixiFrame());
        facts.push(
          `${technique}: a lone character lit from the front ${loneFront.mean.toFixed(1)} over ${String(loneFront.lit)} px, from behind ${loneBehind.mean.toFixed(1)} over ${String(loneBehind.lit)} px`,
        );
        if (loneFront.lit < 200 || loneFront.mean < 64 || total(loneBehind) * 4 > total(loneFront))
          failures.push(`${technique}: a lone character is not lit from its front alone`);
      } finally {
        for (const text of texts) text.dispose();
        slab.destroy();
        root.destroy({ children: true });
      }
    }
    return { facts, failures };
  }

  /** Pixels of a frame inside the text's box whose brightest channel is `channel` (0 red, 1 green, 2 blue) at full. */
  const pure = (pixels: Uint8Array, channel: 0 | 1 | 2, box: readonly [number, number, number, number]): number => {
    let count = 0;
    for (let y = box[1]; y < box[1] + box[3]; y++)
      for (let x = box[0]; x < box[0] + box[2]; x++) {
        const offset = (y * WIDTH + x) * 4;
        if (pixels[offset + channel]! > 200 && [0, 1, 2].every((c) => c === channel || pixels[offset + c]! < 60))
          count += 1;
      }
    return count;
  };
  const differingIn = (left: Uint8Array, right: Uint8Array, box: readonly [number, number, number, number]): number => {
    let differing = 0;
    for (let y = box[1]; y < box[1] + box[3]; y++)
      for (let x = box[0]; x < box[0] + box[2]; x++) {
        const offset = (y * WIDTH + x) * 4;
        if ([0, 1, 2].some((c) => left[offset + c] !== right[offset + c])) differing += 1;
      }
    return differing;
  };

  /**
   * A text's blended meshes all sit at its origin, so PixiJS 3D's back-to-front sort ties them, and its tie follows add
   * order until a mesh leaves: removal moves the last mesh into the hole. Glyph gives each mesh of a text its own
   * `renderOrder` in paint order: a blue underline below the glyphs, the green glyphs, a red line-through above them.
   * Blended siblings at the same origin join before the text and leave one by one; every frame must equal the frame of
   * the text alone. Two controls: with every order reset to 0, the same removals must change the text's pixels, and
   * the documented order must show more red and less blue than the line-through or the underline moved across the glyphs.
   */
  function orderingCheck(): Pixi3DParityCheck {
    const facts: string[] = [];
    const failures: string[] = [];
    const origin = { x: 60, y: 120 };
    // The text's pixels: generous on every side of a 64 px line, and clear of the siblings at x >= 600.
    const box = [20, 60, 520, 160] as const;
    for (const technique of ['bitmap', 'msdf', 'slug'] as const) {
      const scene: Scene = { technique, items: [] };
      const { root, sheet } = pixiPage(scene);
      const siblingMaterial = new FlatMaterial({ alphaMode: 'blend', alpha: 0.5, baseColor: 0xffffff, fog: false });
      const siblings: Mesh3D[] = [];
      const underlined = span({ decoration: { underline: true, color: '#0000ff', thickness: 8 } });
      const struck = span({ decoration: { lineThrough: true, color: '#ff0000', thickness: 8 } });
      const mount = (): Pixi3DText => {
        const text = pixiHandle.createText({
          font: fontOf(scene, { text: '', x: 0, y: 0, style: {} }),
          text: txt`${underlined`gjpy`} ${struck`Hxkl`}`,
          style: { fontSize: 64, color: '#00ff00' },
          layout: { wrap: 'none' },
          material: unlit,
        } as Parameters<typeof pixiHandle.createText>[0]);
        text.position.set(origin.x, -origin.y, 0);
        sheet.addChild(text);
        return text;
      };
      const textMeshes = (text: Pixi3DText): Mesh3D[] =>
        text.children.filter((child): child is Mesh3D => child instanceof Mesh3D);
      /** The text alone. */
      const alone = (): Uint8Array => pixiFrame();
      /** Siblings join, then the text, then each sibling leaves: the text's box in each frame. */
      const withSiblings = (prepare: (text: Pixi3DText) => void): { frames: Uint8Array[]; text: Pixi3DText } => {
        // The view's camera at (WIDTH / 2, -HEIGHT / 2, 1) mirrored through the text's origin: exactly the text's
        // distance, so the sort ties them, and far from the text's box, so their pixels never meet.
        const mirror = { x: WIDTH - origin.x, y: -(HEIGHT - origin.y) };
        for (let index = 0; index < 3; index++) {
          const sibling = new Mesh3D({
            geometry: new CubeGeometry({ width: 16, height: 16, depth: 1 }),
            material: siblingMaterial,
          });
          sibling.position.set(mirror.x, mirror.y, 0);
          sheet.addChild(sibling);
          siblings.push(sibling);
        }
        pixiFrame();
        const text = mount();
        pixiFrame();
        prepare(text);
        const frames = [pixiFrame()];
        while (siblings.length > 0) {
          siblings.shift()!.destroy();
          frames.push(pixiFrame());
        }
        return { frames, text };
      };
      try {
        const text = mount();
        const reference = alone();
        const meshes = textMeshes(text);
        const orders = meshes.map((mesh) => mesh.renderOrder);
        const lit = litPixels(reference);
        const red = pure(reference, 0, box);
        const blue = pure(reference, 2, box);
        // The line-through under the glyphs, then the underline over them. Between the two decorations, one glyph
        // mesh per font resource the text draws from.
        const under = meshes[0];
        const over = meshes.at(-1);
        over!.renderOrder = -1;
        const redUnder = pure(alone(), 0, box);
        over!.renderOrder = orders.at(-1)!;
        under!.renderOrder = orders.length;
        const blueOver = pure(alone(), 2, box);
        under!.renderOrder = orders[0]!;
        text.dispose();
        facts.push(
          `${technique}: ${String(meshes.length)} meshes with renderOrder ${orders.join(', ')}; ${String(lit)} lit px, ${String(red)} red (${String(redUnder)} with the line-through under the glyphs), ${String(blue)} blue (${String(blueOver)} with the underline over them)`,
        );
        if (orders.some((order, index) => order !== index) || orders.length < 3)
          failures.push(`${technique}: the text's meshes are ordered ${orders.join(', ')}`);
        if (lit < 2000) failures.push(`${technique}: only ${String(lit)} pixels lit, so the check saw no text`);
        if (!(red > redUnder)) failures.push(`${technique}: the line-through does not draw over the glyphs`);
        if (!(blue < blueOver)) failures.push(`${technique}: the underline does not draw under the glyphs`);

        const ordered = withSiblings(() => {});
        const changed = ordered.frames.map((frame) => differingIn(frame, reference, box));
        ordered.text.dispose();
        const tied = withSiblings((tiedText) => {
          for (const mesh of textMeshes(tiedText)) mesh.renderOrder = 0;
        });
        const tiedChanged = tied.frames.map((frame) => differingIn(frame, reference, box));
        tied.text.dispose();
        facts.push(
          `${technique}: pixels that differ from the text alone as 3 siblings leave: ${changed.join(', ')}; with every order 0: ${tiedChanged.join(', ')}`,
        );
        if (changed.some((count) => count !== 0))
          failures.push(`${technique}: the text's pixels change as siblings leave (${changed.join(', ')})`);
        if (tiedChanged.every((count) => count === 0))
          failures.push(`${technique}: tied orders survive every removal, so the check cannot see order`);
      } finally {
        for (const sibling of siblings) sibling.destroy();
        siblingMaterial.destroy();
        root.destroy({ children: true });
      }
    }
    return { facts, failures };
  }

  /**
   * Pixel snapping rounds onto the physical grid: at a renderer resolution of 2 the snapped scene must match Three
   * snapping into a target twice the size, the grid its `screenSize` gives. PixiJS 3D gives a material only the logical
   * image size, so Glyph hands snapped materials the renderer's resolution; the control sets it back to 1, the logical
   * grid, and must differ from Three.
   */
  async function resolutionCheck(): Promise<Pixi3DParityCheck> {
    const facts: string[] = [];
    const failures: string[] = [];
    const scale = 2;
    const scene = scenes['snapped-bitmap']!;
    const target = new THREE.RenderTarget(WIDTH * scale, HEIGHT * scale, {
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthBuffer: false,
    });
    target.texture.colorSpace = THREE.NoColorSpace;
    renderer.setRenderTarget(target);
    let three: Uint8Array;
    try {
      three = await captureThree(scene, target);
    } finally {
      renderer.setRenderTarget(threeTarget);
      target.dispose();
    }
    const ratios = new Set<unknown>();
    const snappedMeshes = (texts: readonly Pixi3DText[]): Mesh3D[] =>
      texts.flatMap((text) => text.children.filter((child): child is Mesh3D => child instanceof Mesh3D));
    app.renderer.resize(WIDTH, HEIGHT, scale);
    try {
      const physical = capturePixi(scene, scale, (texts) => {
        for (const mesh of snappedMeshes(texts)) ratios.add(mesh.material.data.glyphPixelRatio);
      }).pixels;
      const logical = capturePixi(scene, scale, (texts) => {
        for (const mesh of snappedMeshes(texts)) mesh.material.data.glyphPixelRatio = 1;
      }).pixels;
      const lit = litPixels(three);
      const over = (pixels: Uint8Array): number => {
        let count = 0;
        for (let offset = 0; offset < pixels.length; offset += 4)
          if ([0, 1, 2].some((c) => Math.abs(pixels[offset + c]! - three[offset + c]!) > 8)) count += 1;
        return count;
      };
      const [physicalOver, logicalOver] = [over(physical), over(logical)];
      facts.push(
        `snapped-bitmap at resolution ${String(scale)}: materials hold glyphPixelRatio ${[...ratios].join(', ')}; ${String(physicalOver)} of ${String(lit)} Three-lit px over 8/255 from Three, ${String(logicalOver)} on the logical grid`,
      );
      if (lit < 1000) failures.push(`only ${String(lit)} pixels lit, so the check saw no text`);
      if ([...ratios].join() !== String(scale)) failures.push(`snapped materials hold ${[...ratios].join(', ')}`);
      if (physicalOver !== 0) failures.push(`${String(physicalOver)} pixels differ from Three's physical snapping`);
      if (logicalOver * 10 < lit)
        failures.push('snapping on the logical grid matches Three, so the check cannot see it');
    } finally {
      app.renderer.resize(WIDTH, HEIGHT, 1);
    }
    return { facts, failures };
  }

  /** The scenes the multi-Application and device-loss checks draw: each format, plain and decorated, all flat. */
  const restoredScenes = [
    'bitmap-labels',
    'msdf-effects',
    'slug-sizes',
    'bitmap-decorated',
    'msdf-decorated',
    'slug-decorated',
  ] as const;

  /** Mounts every item of a scene in `sheet` through the page's handle, with an unlit material. */
  const mountItems = (scene: Scene, sheet: Container3D, material = unlit) =>
    scene.items.map((item) => {
      const handle = pixiFor(scene);
      const text = handle.createText({ ...textOptions(scene, item), material } as Parameters<
        typeof handle.createText
      >[0]);
      text.position.set(item.x, -item.y, 0);
      sheet.addChild(text);
      return text;
    });

  /** Draws one frame of `application` and reads its canvas back in the same task. */
  const frameOf = (application: Application): Uint8Array => {
    application.render();
    const surface = new OffscreenCanvas(WIDTH, HEIGHT);
    const context = surface.getContext('2d', { colorSpace: 'srgb' })!;
    context.drawImage(application.canvas, 0, 0);
    return new Uint8Array(context.getImageData(0, 0, WIDTH, HEIGHT).data.buffer);
  };

  /**
   * Draws a frame inside a validation error scope of the Application's WebGPU device: WebGPU reports a destroyed buffer
   * bound in a submit that way and still draws the frame. `error` is undefined on WebGL2.
   */
  const scoped = (
    application: Application,
    draw: () => Uint8Array,
  ): { readonly frame: Uint8Array; readonly error: Promise<string | undefined> } => {
    const device = (application.renderer as unknown as { gpu?: { device: GPUDevice } }).gpu?.device;
    device?.pushErrorScope('validation');
    const frame = draw();
    const error = device?.popErrorScope().then((found) => found?.message.split('\n')[0]) ?? Promise.resolve(undefined);
    return { frame, error };
  };

  /**
   * Two more `Application`s drawing the scene through the page's own handle, so every text material is shared by
   * three renderers: created before or after the page's texts, each drawn in turn, then destroyed while the others keep
   * drawing. The second is destroyed first, after drawing last, and its texts outlive it and move to a third
   * Application; the first is destroyed with its texts. Every frame must equal this page's frame of the scene alone.
   *
   * PixiJS 3D 0.2.1 fails the next render of an Application that draws a material a destroyed Application also drew;
   * Glyph gives its text meshes new materials when a renderer is destroyed, which this check proves for every format,
   * plain, decorated and pixel-snapped, with a shared and a per-mesh custom material.
   */
  async function applicationsCheck(): Promise<Pixi3DParityCheck> {
    const facts: string[] = [];
    const failures: string[] = [];
    const deviceErrors: string[] = [];
    const judged = async (label: string, application: Application, draw: () => Uint8Array) => {
      const { frame, error } = scoped(application, draw);
      const message = await error;
      if (message !== undefined) deviceErrors.push(`${label}: ${message}`);
      return [label, frame] as [string, Uint8Array];
    };
    const page = (label: string) => judged(label, app, () => pixiFrame());
    const other = (label: string, application: Application) => judged(label, application, () => frameOf(application));
    const another = async (): Promise<{ application: Application; view: View3D }> => {
      const application = new Application();
      await application.init({
        canvas: document.createElement('canvas'),
        width: WIDTH,
        height: HEIGHT,
        preference: backend,
        antialias: false,
        resolution: 1,
        autoStart: false,
        background: 0x000000,
        preserveDrawingBuffer: true,
      });
      const otherView = new View3D({ width: WIDTH, height: HEIGHT, background: 0x000000, toneMapping: 'none' });
      otherView.camera.useOrthographic(WIDTH / 2, 0.1, 10);
      otherView.camera.position.set(WIDTH / 2, -HEIGHT / 2, 1);
      application.stage.addChild(otherView);
      return { application, view: otherView };
    };
    const materials = [
      ['shared', unlit],
      ['per mesh', unlitPerMesh],
    ] as const;
    for (const name of [...restoredScenes, 'snapped-bitmap'] as const) {
      const scene = scenes[name]!;
      for (const [materialName, material] of materials) {
        for (const order of ['created after', 'created before'] as const) {
          const { root, sheet } = pixiPage(scene);
          const applications: { application: Application; view: View3D }[] = [];
          const texts: Pixi3DText[] = [];
          try {
            if (order === 'created before') applications.push(await another());
            texts.push(...mountItems(scene, sheet, material));
            const reference = pixiFrame();
            while (applications.length < 2) applications.push(await another());
            const [first, second] = applications as [(typeof applications)[0], (typeof applications)[0]];
            texts.push(...mountItems(scene, first.view.root, material));
            const moved = mountItems(scene, second.view.root, material);
            texts.push(...moved);
            const frames: [string, Uint8Array][] = [
              await other('first', first.application),
              await other('second', second.application),
              await page('page'),
              await other('first again', first.application),
              await other('second again', second.application),
            ];
            for (const text of moved) second.view.root.removeChild(text);
            second.application.destroy(undefined, { children: true });
            applications.splice(1, 1);
            frames.push(await page('page after the second is destroyed'));
            frames.push(await other('first after it', first.application));
            first.application.destroy(undefined, { children: true });
            applications.splice(0, 1);
            frames.push(await page('page after the first is destroyed with its texts'));
            const third = await another();
            applications.push(third);
            for (const text of moved) third.view.root.addChild(text);
            frames.push(await other('a new Application with the texts of the second', third.application));
            frames.push(await page('page beside it'));
            third.application.destroy(undefined, { children: true });
            applications.splice(0, 1);
            frames.push(await page('page after it is destroyed'));
            const counts = frames.map(([, frame]) => differingPixels(reference, frame));
            const lit = litPixels(reference);
            const differing = frames.flatMap(([label], index) =>
              counts[index] === 0 ? [] : [`${label} ${String(counts[index])}`],
            );
            facts.push(
              `${name}, ${materialName} material, ${order}: ${String(lit)} lit px; ${String(frames.length)} frames, ${String(Math.max(...counts))} px differ at most from this page alone`,
            );
            if (lit < 1000) failures.push(`${name}: only ${String(lit)} pixels lit`);
            if (differing.length !== 0) failures.push(`${name}, ${materialName}, ${order}: ${differing.join('; ')}`);
            if (deviceErrors.length !== 0)
              failures.push(`${name}, ${materialName}, ${order}: ${deviceErrors.splice(0).join('; ')}`);
          } finally {
            for (const text of texts) text.dispose();
            for (const { application } of applications) application.destroy(undefined, { children: true });
            root.destroy({ children: true });
          }
        }
      }
    }
    return { facts, failures };
  }

  /**
   * `@pixi/react`: two `<Application>`s each draw a `<Text>` in every format through the default handle, with no
   * provider and the default lit material, so their texts share materials. Unmounting one destroys its Application; the other's frames must stay
   * those it drew before, and a third Application mounted afterwards must draw the same frame.
   */
  async function reactCheck(): Promise<Pixi3DParityCheck> {
    const facts: string[] = [];
    const failures: string[] = [];
    const [{ createElement }, { createRoot }, pixiReact, { Text }] = await Promise.all([
      import('react'),
      import('react-dom/client'),
      import('@pixi/react'),
      import('@pmndrs/glyph/pixi3d/react'),
    ]);
    pixiReact.extend({ View3D });
    const lines = [
      [fonts.bitmap.latin, 'Bitmap through the default handle'],
      [fonts.msdf.latin, 'MSDF through the default handle'],
      [fonts.slug.latin, 'Slug through the default handle'],
    ] as const;
    interface Mounted {
      readonly host: HTMLElement;
      readonly unmount: () => void;
      readonly application: Application;
    }
    const mount = async (): Promise<Mounted> => {
      const host = document.createElement('div');
      document.body.append(host);
      const root = createRoot(host);
      let application: Application | undefined;
      const texts = Promise.withResolvers<void>();
      const ready = Promise.withResolvers<Application>();
      let mounted = 0;
      const ref = (text: unknown): void => {
        if (text !== null && ++mounted === lines.length) texts.resolve();
      };
      const placeCamera = (scene: View3D | null): void => {
        if (scene === null) return;
        scene.camera.useOrthographic(WIDTH / 2, 0.1, 10);
        scene.camera.position.set(WIDTH / 2, -HEIGHT / 2, 1);
        // The texts keep the default lit material, which a light shows.
        scene.root.addChild(new DirectionalLight({ intensity: 3 }));
      };
      root.render(
        createElement(
          pixiReact.Application,
          {
            width: WIDTH,
            height: HEIGHT,
            preference: backend,
            antialias: false,
            resolution: 1,
            autoStart: false,
            background: 0x000000,
            preserveDrawingBuffer: true,
            onInit: (value: Application) => {
              application = value;
              ready.resolve(value);
            },
          },
          createElement(
            'pixiView3D',
            { width: WIDTH, height: HEIGHT, background: 0x000000, toneMapping: 'none', ref: placeCamera },
            lines.map(([font, text], index) =>
              createElement(Text, { key: index, font, ref, position: { x: 40, y: -120 - index * 160, z: 0 } }, text),
            ),
          ),
        ),
      );
      await ready.promise;
      await texts.promise;
      return { host, unmount: () => root.unmount(), application: application! };
    };
    const first = await mount();
    const second = await mount();
    const mountedApplications: Mounted[] = [first, second];
    try {
      const reference = frameOf(second.application);
      const errors: Promise<string | undefined>[] = [];
      const frames: [string, Uint8Array][] = [];
      const judge = (label: string, application: Application): void => {
        const { frame, error } = scoped(application, () => frameOf(application));
        frames.push([label, frame]);
        errors.push(error.then((message) => (message === undefined ? undefined : `${label}: ${message}`)));
      };
      judge('the first', first.application);
      judge('the second again', second.application);
      judge('the first again', first.application);
      // `@pixi/react` destroys the Application once the unmount commits; the second draws in the same task.
      const destroyed = Promise.withResolvers<void>();
      const destroy = first.application.destroy.bind(first.application);
      first.application.destroy = ((...options: Parameters<Application['destroy']>) => {
        // React reports a throw from here to the console and carries on, so it is recorded.
        try {
          destroy(...options);
          judge('the second as the first is destroyed', second.application);
        } catch (error) {
          failures.push(`the second as the first is destroyed threw: ${(error as Error).message}`);
        } finally {
          destroyed.resolve();
        }
      }) as Application['destroy'];
      first.unmount();
      await destroyed.promise;
      mountedApplications.splice(0, 1);
      first.host.remove();
      judge('the second after', second.application);
      const third = await mount();
      mountedApplications.push(third);
      judge('a third mounted after', third.application);
      judge('the second beside it', second.application);
      const counts = frames.map(([, frame]) => differingPixels(reference, frame));
      const lit = litPixels(reference);
      facts.push(
        `${String(lit)} lit px in the second's first frame; ${frames.map(([label], index) => `${label} ${String(counts[index])}`).join(', ')} px differ`,
      );
      if (lit < 1000) failures.push(`only ${String(lit)} pixels lit`);
      const differing = frames.flatMap(([label], index) =>
        counts[index] === 0 ? [] : [`${label} ${String(counts[index])}`],
      );
      if (differing.length !== 0) failures.push(`frames differ: ${differing.join('; ')}`);
      for (const message of await Promise.all(errors)) if (message !== undefined) failures.push(message);
    } finally {
      for (const { host, unmount } of mountedApplications) {
        unmount();
        host.remove();
      }
    }
    return { facts, failures };
  }

  /**
   * A lost WebGL2 context or WebGPU device, which PixiJS restores and `@pixi/3d` 0.2.1 draws again after: the first
   * frame once the renderer has its new device must equal the frame before the loss. Glyph's buffers and textures all
   * keep their data on the CPU, which PixiJS uploads again. Run last: every GPU object of the page is new afterwards.
   */
  async function contextCheck(): Promise<Pixi3DParityCheck> {
    const facts: string[] = [];
    const failures: string[] = [];
    const loseAndRestore = async (): Promise<void> => {
      const restored = new Promise<void>((resolve) => {
        const listener = {
          contextChange: () => {
            app.renderer.runners.contextChange.remove(listener);
            resolve();
          },
        };
        app.renderer.runners.contextChange.add(listener);
      });
      const pixiRenderer = app.renderer as unknown as {
        context?: { forceContextLoss(): void };
        gpu?: { device: GPUDevice };
      };
      if (backend === 'webgl') pixiRenderer.context!.forceContextLoss();
      else pixiRenderer.gpu!.device.destroy();
      await restored;
    };
    const mounted = restoredScenes.map((name) => {
      const scene = scenes[name]!;
      if (scene.perspective === true) throw new Error(`${name} is not flat`);
      const page = pixiPage(scene);
      return { name, page, texts: mountItems(scene, page.sheet) };
    });
    const show = (index: number): void => {
      for (const [other, entry] of mounted.entries()) entry.page.root.visible = other === index;
    };
    try {
      const before = mounted.map((_, index) => {
        show(index);
        return pixiFrame();
      });
      show(0);
      await loseAndRestore();
      for (const [index, entry] of mounted.entries()) {
        show(index);
        const counts = [pixiFrame(), pixiFrame()].map((frame) => differingPixels(before[index]!, frame));
        const lit = litPixels(before[index]!);
        facts.push(
          `${entry.name}: ${String(lit)} lit px before the loss; after it ${String(counts[0])} differ in the first frame, ${String(counts[1])} in the next`,
        );
        if (lit < 1000) failures.push(`${entry.name}: only ${String(lit)} pixels lit`);
        if (counts.some((count) => count !== 0))
          failures.push(`${entry.name}: the restored frame differs (${counts.join(', ')})`);
      }
    } finally {
      for (const { page, texts } of mounted) {
        for (const text of texts) text.dispose();
        page.root.destroy({ children: true });
      }
    }
    return { facts, failures };
  }

  const checks: Readonly<Record<string, () => Pixi3DParityCheck | Promise<Pixi3DParityCheck>>> = {
    culling: cullingCheck,
    lighting: lightingCheck,
    ordering: orderingCheck,
    resolution: resolutionCheck,
    applications: applicationsCheck,
    react: reactCheck,
    // Last: a restored device leaves every GPU object of the page new.
    context: contextCheck,
  };

  return {
    backend,
    scenes: Object.keys(scenes),
    checks: Object.keys(checks),
    async check(name) {
      const check = checks[name];
      if (check === undefined) throw new Error(`unknown check ${name}`);
      return check();
    },
    async cost(name, frames, offscreen) {
      const scene = scenes[name];
      if (scene === undefined) throw new Error(`unknown scene ${name}`);
      return costPixi(scene, frames, offscreen);
    },
    async capture(name) {
      const scene = scenes[name];
      if (scene === undefined) throw new Error(`unknown scene ${name}`);
      const pixi = capturePixi(scene);
      const three = await captureThree(scene);
      return { width: WIDTH, height: HEIGHT, pixi: base64(pixi.pixels), three: base64(three), meshes: pixi.meshes };
    },
    async toPng(rgba, width, height) {
      const surface = new OffscreenCanvas(width, height);
      surface.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(unbase64(rgba)), width, height), 0, 0);
      const blob = await surface.convertToBlob({ type: 'image/png' });
      return base64(new Uint8Array(await blob.arrayBuffer()));
    },
  };
}

function base64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function unbase64(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (character) => character.charCodeAt(0));
}
