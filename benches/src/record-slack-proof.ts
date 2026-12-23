import { bitmap, glyph, msdf, slug, type FontFace } from '@pmndrs/glyph';
import * as THREE from 'three/webgpu';
import mtsdfFontUrl from '../fixtures/rendering/inter-mtsdf.font.glb.gz?url';
import slugFontUrl from '../fixtures/rendering/inter-slug.font.glb.gz?url';
import mtsdfManifest from '../fixtures/rendering/showcase-mtsdf-fixtures-v0.json' with { type: 'json' };
import slugManifest from '../fixtures/rendering/showcase-slug-fixtures-v0.json' with { type: 'json' };
import { fetchAuthenticatedGzipAsset } from './workloads/font-assets/authenticated-gzip';
import { createBenchmarkThreeRoot, disposeBenchmarkThreeRoot } from './three-root';

export interface RecordSlackResult {
  readonly backend: 'webgpu' | 'webgl2';
  readonly litPixels: number;
  readonly differentPixels: number;
  /** Pixels that change when the slack holds a copy of a drawn record instead, which shows it is drawn at all. */
  readonly controlPixels: number;
  readonly records: number;
  readonly instances: number;
}

declare global {
  interface Window {
    recordSlackReady: Promise<RecordSlackResult>;
  }
}

const SHOWN = 'Affluent office Wavy glyphs';
const WIDTH = 512;
const HEIGHT = 128;
const query = new URLSearchParams(location.search);
window.recordSlackReady = prove(query.get('raster') ?? 'bitmap', query.get('backend') === 'webgl2');

/**
 * Draws a text, then draws it again with every record moved to every third row and zeros between. A layout that keeps
 * slack between its records needs both frames to be the same.
 */
async function prove(raster: string, forceWebGL: boolean): Promise<RecordSlackResult> {
  const canvas = document.querySelector<HTMLCanvasElement>('#canvas')!;
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: false, forceWebGL });
  const target = new THREE.RenderTarget(WIDTH, HEIGHT, { format: THREE.RGBAFormat, type: THREE.UnsignedByteType });
  const root = createBenchmarkThreeRoot(`record-slack-${raster}`);
  const fontFace: FontFace = await load(raster);
  try {
    renderer.setSize(WIDTH, HEIGHT, false);
    renderer.setPixelRatio(1);
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.setClearColor(0x000000, 1);
    await renderer.init();
    renderer.setRenderTarget(target);
    const scene = new THREE.Scene();
    // Off the pixel grid, so that a quad collapsed to a point would still cover a sample if it drew one.
    const camera = new THREE.OrthographicCamera(-WIDTH / 2, WIDTH / 2, HEIGHT / 2, -HEIGHT / 2, 0.1, 10);
    camera.position.set(0.31, 0.17, 1);
    const text = root.createText({
      font: fontFace,
      // Longer than what is compared, so that the lanes have room for slack.
      text: SHOWN.repeat(5),
      style: { fontSize: 32, color: '#ffffff' },
    });
    text.position.set(-240, 20, 0);
    scene.add(text);
    const frame = async (): Promise<Uint8Array> => {
      await renderer.renderAsync(scene, camera);
      return (await renderer.readRenderTargetPixelsAsync(target, 0, 0, WIDTH, HEIGHT)) as Uint8Array;
    };
    await frame();
    text.text = SHOWN;
    const packed = await frame();
    const draws: THREE.Mesh<THREE.InstancedBufferGeometry>[] = [];
    scene.traverse((object) => {
      if (object instanceof THREE.Mesh && object.geometry instanceof THREE.InstancedBufferGeometry) draws.push(object);
    });
    if (draws.length !== 1) throw new Error(`expected one draw, found ${String(draws.length)}`);
    const geometry = draws[0]!.geometry;
    const records = geometry.instanceCount;
    const lanes = Object.entries(geometry.attributes)
      .filter(([name]) => name.startsWith('_pmndrsGlyph_'))
      .map(([, lane]) => lane as THREE.BufferAttribute);
    const drawn = lanes.map((lane) => lane.array.slice(0, records * lane.itemSize));
    const spread = (slack: (lane: number) => ArrayLike<number> | undefined): void => {
      for (const [index, lane] of lanes.entries()) {
        const size = lane.itemSize;
        if (lane.array.length < records * 3 * size) throw new Error('the lane has no room for slack');
        lane.array.fill(0, 0, records * 3 * size);
        for (let record = 0; record < records; record += 1) {
          const row = drawn[index]!.subarray(record * size, (record + 1) * size);
          lane.array.set(row, (record * 3 + 1) * size);
          const filler = slack(index);
          if (filler !== undefined) lane.array.set(filler, record * 3 * size);
        }
        lane.clearUpdateRanges();
        lane.needsUpdate = true;
        // On WebGL2 the shader reads the lane through a texture of the same array.
        const { pbo } = lane as THREE.BufferAttribute & { pbo?: THREE.DataTexture };
        if (pbo !== undefined) {
          (pbo.image.data as unknown as typeof lane.array).set(lane.array);
          pbo.needsUpdate = true;
        }
      }
      geometry.instanceCount = records * 3;
    };
    spread(() => undefined);
    const slack = await frame();
    // White on white hides a copy of the same glyph, so the control draws the first glyph under every other one's row.
    spread((lane) => {
      const first = drawn[lane]!.slice(0, lanes[lane]!.itemSize);
      if (lanes[lane]!.array instanceof Float32Array && lane === shiftedLane(lanes)) first[0]! += 9;
      return first;
    });
    const control = await frame();
    return {
      backend: renderer.backend instanceof THREE.WebGLBackend ? 'webgl2' : 'webgpu',
      litPixels: differing(packed, new Uint8Array(packed.length)),
      differentPixels: differing(packed, slack),
      controlPixels: differing(packed, control),
      records,
      instances: geometry.instanceCount,
    };
  } finally {
    disposeBenchmarkThreeRoot(root);
    fontFace.dispose();
    target.dispose();
    renderer.dispose();
  }
}

/** The first float lane, whose first component is the glyph's inline position in every raster's record. */
function shiftedLane(lanes: readonly THREE.BufferAttribute[]): number {
  return lanes.findIndex((lane) => lane.array instanceof Float32Array);
}

/** Pixels whose color differs. Alpha is left out: the empty reference has none. */
function differing(a: Uint8Array, b: Uint8Array): number {
  let count = 0;
  for (let at = 0; at < a.length; at += 4) {
    if (a[at] !== b[at] || a[at + 1] !== b[at + 1] || a[at + 2] !== b[at + 2]) count += 1;
  }
  return count;
}

async function load(raster: string): Promise<FontFace> {
  if (raster === 'bitmap') {
    const face = glyph.fontFace('/fixtures/rendering/inter-bitmap-16.font.glb', { format: bitmap({ strikes: [16] }) });
    await face.load();
    return face;
  }
  const [url, manifest] =
    raster === 'slug' ? ([slugFontUrl, slugManifest] as const) : ([mtsdfFontUrl, mtsdfManifest] as const);
  const entry = manifest.artifacts.find((artifact) => artifact.fontFixture === 'inter');
  if (entry === undefined) throw new Error(`the Inter ${raster} fixture has no manifest entry`);
  const artifact = await fetchAuthenticatedGzipAsset(url, entry, `${raster} font fixture`);
  const format = raster === 'slug' ? slug : msdf;
  const face = glyph.fontFace(new Blob([artifact], { type: 'model/gltf-binary' }), { format });
  await face.load();
  return face;
}
