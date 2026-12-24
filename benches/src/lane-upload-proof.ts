import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';

export interface LaneUploadResult {
  readonly layout: string;
  readonly backend: 'webgpu' | 'webgl2';
  readonly laneBytes: number;
  /** Bytes WebGL2 was handed for the frame after one edit of 128 rows, textures and buffers together. */
  readonly editBytes: number | undefined;
  readonly litPixels: number;
  /** Pixels that differ from the same frame drawn by the layout Three builds itself. */
  readonly differentPixels: number;
  /** Pixels the edit changed. */
  readonly editedPixels: number;
}

declare global {
  interface Window {
    laneUploadReady: Promise<readonly LaneUploadResult[]>;
  }
}

const WIDTH = 512;
const HEIGHT = 128;
const RECORDS = 32_768;
const EDITED = 128;
/** One layer of the array texture: eight pages of 128 rows. */
const LAYER_WIDTH = 128;
const LAYER_HEIGHT = 8;
const LAYER = LAYER_WIDTH * LAYER_HEIGHT;

window.laneUploadReady = prove();

/** Draws the same quads from a float lane and an integer lane, through each way WebGL2 can read a lane by index. */
async function prove(): Promise<readonly LaneUploadResult[]> {
  const pbo = await run('storage-texture', true);
  const layers = await run('array-texture', true);
  const buffers = await run('array-texture', false);
  const [, reference] = pbo.frames;
  return [pbo, layers, buffers].map(({ layout, backend, editBytes, frames: [before, after] }) => ({
    layout,
    backend,
    laneBytes: RECORDS * (16 + 8),
    editBytes,
    litPixels: differing(after, new Uint8Array(after.length)),
    differentPixels: differing(after, reference),
    editedPixels: differing(before, after),
  }));
}

async function run(layout: 'storage-texture' | 'array-texture', forceWebGL: boolean) {
  const renderer = new THREE.WebGPURenderer({ antialias: false, forceWebGL });
  const target = new THREE.RenderTarget(WIDTH, HEIGHT);
  renderer.setSize(WIDTH, HEIGHT, false);
  await renderer.init();
  const webgl = renderer.backend instanceof THREE.WebGLBackend;
  const count = webgl
    ? countUploads((renderer.backend as unknown as { gl: WebGL2RenderingContext }).gl)
    : { bytes: undefined };
  renderer.setRenderTarget(target);

  const rects = new Float32Array(RECORDS * 4);
  const paints = new Uint32Array(RECORDS * 2);
  const write = (from: number, to: number, height: number, paint: number): void => {
    for (let row = from; row < to; row += 1) {
      rects.set([(row % 128) * 4, Math.floor(row / 1024) * 4, 3, height], row * 4);
      paints.set([paint, 255 - (row % 200)], row * 2);
    }
  };
  write(0, RECORDS, 2, 200);

  const lanes = layout === 'storage-texture' ? storageLanes(rects, paints) : arrayLanes(rects, paints);
  const material = new THREE.MeshBasicNodeMaterial({ depthTest: false });
  const rect = TSL.vec4(lanes.rect as never);
  const paint = TSL.uvec2(lanes.paint as never);
  material.positionNode = TSL.vec3(TSL.positionGeometry.xy.mul(rect.zw).add(rect.xy), 0);
  material.colorNode = TSL.vec3(TSL.varying(TSL.vec2(paint).div(255)), 0.5);
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute(
    'position',
    new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]), 3),
  );
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  geometry.instanceCount = RECORDS;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  const scene = new THREE.Scene().add(mesh);
  const camera = new THREE.OrthographicCamera(0, WIDTH, HEIGHT, 0, -1, 1);
  const frame = async (): Promise<Uint8Array> => {
    await renderer.renderAsync(scene, camera);
    const pixels = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, WIDTH, HEIGHT)) as Uint8Array;
    if (!webgl) return pixels;
    // WebGL reads the bottom row first and WebGPU the top one.
    const flipped = new Uint8Array(pixels.length);
    const stride = WIDTH * 4;
    for (let row = 0; row < HEIGHT; row += 1) {
      flipped.set(pixels.subarray(row * stride, (row + 1) * stride), (HEIGHT - 1 - row) * stride);
    }
    return flipped;
  };
  const before = await frame();
  await frame();
  // The last rows of a layer's range, so that they are drawn over the rows sharing their place.
  const from = 9 * LAYER - EDITED;
  write(from, from + EDITED, 4, 40);
  lanes.edited(from, from + EDITED);
  if (webgl) count.bytes = 0;
  const after = await frame();
  const editBytes = count.bytes;
  renderer.dispose();
  const backend = webgl ? ('webgl2' as const) : ('webgpu' as const);
  return { layout, backend, editBytes, frames: [before, after] as const };
}

/** What the renderer does today: a storage attribute, which Three's fallback samples as one 2D texture. */
function storageLanes(rects: Float32Array, paints: Uint32Array) {
  const rect = new THREE.StorageInstancedBufferAttribute(rects, 4);
  const paint = new THREE.StorageInstancedBufferAttribute(paints, 2);
  const read = (attribute: THREE.StorageInstancedBufferAttribute, type: string) =>
    TSL.storage(attribute, type as never, RECORDS)
      .setPBO(true)
      .element(TSL.instanceIndex);
  return {
    rect: read(rect, 'vec4'),
    paint: read(paint, 'uvec2'),
    edited(): void {
      for (const attribute of [rect, paint] as (THREE.StorageInstancedBufferAttribute & {
        pbo?: THREE.DataTexture;
      })[]) {
        const texture = attribute.pbo!;
        (texture.image.data as unknown as Float32Array).set(attribute === rect ? rects : paints);
        texture.needsUpdate = true;
      }
    },
  };
}

/**
 * The same rows as layers of an array texture, whose layers Three uploads one by one. The shader chooses while it is
 * built, so one material reads the storage buffer where there is one.
 */
function arrayLanes(rects: Float32Array, paints: Uint32Array) {
  const lane = (array: Float32Array | Uint32Array, width: number, format: THREE.AnyPixelFormat, type: string) => {
    const texture = new THREE.DataArrayTexture(array as never, LAYER_WIDTH, LAYER_HEIGHT, RECORDS / LAYER);
    texture.format = format;
    texture.type = array instanceof Float32Array ? THREE.FloatType : THREE.UnsignedIntType;
    texture.needsUpdate = true;
    const attribute = new THREE.StorageInstancedBufferAttribute(array, width);
    const read = TSL.Fn((_: unknown, builder: THREE.NodeBuilder) => {
      const row = TSL.instanceIndex;
      if ((builder as unknown as { isAvailable(name: string): boolean }).isAvailable('storageBuffer'))
        return TSL.storage(attribute, type as never, RECORDS).element(row);
      const texel = TSL.ivec2(TSL.int(row.mod(LAYER_WIDTH)), TSL.int(row.div(LAYER_WIDTH).mod(LAYER_HEIGHT)));
      const loaded = TSL.textureLoad(texture, texel).depth(TSL.int(row.div(LAYER)));
      return width === 2 ? (loaded as unknown as { xy: typeof loaded }).xy : loaded;
    }) as unknown as () => unknown;
    return { read: read(), texture, attribute };
  };
  const rect = lane(rects, 4, THREE.RGBAFormat, 'vec4');
  const paint = lane(paints, 2, THREE.RGIntegerFormat, 'uvec2');
  return {
    rect: rect.read,
    paint: paint.read,
    edited(from: number, to: number): void {
      for (const { texture, attribute } of [rect, paint]) {
        for (let layer = Math.floor(from / LAYER); layer * LAYER < to; layer += 1) texture.addLayerUpdate(layer);
        texture.needsUpdate = true;
        attribute.addUpdateRange(from * attribute.itemSize, (to - from) * attribute.itemSize);
        attribute.needsUpdate = true;
      }
    },
  };
}

/** Adds up what WebGL's upload calls are handed. */
function countUploads(gl: WebGL2RenderingContext): { bytes: number } {
  const count = { bytes: 0 };
  const target = gl as unknown as Record<string, (...args: unknown[]) => unknown>;
  for (const name of ['texSubImage2D', 'texSubImage3D', 'bufferSubData', 'bufferData']) {
    const call = target[name]!.bind(gl);
    target[name] = (...args: unknown[]) => {
      const data = args.find((arg): arg is ArrayBufferView => ArrayBuffer.isView(arg));
      if (data !== undefined) {
        const ranged = name === 'bufferSubData' && typeof args[4] === 'number' && args[4] > 0;
        count.bytes += ranged ? (args[4] as number) * (data as Float32Array).BYTES_PER_ELEMENT : data.byteLength;
      }
      return call(...args);
    };
  }
  return count;
}

function differing(a: Uint8Array, b: Uint8Array): number {
  let count = 0;
  for (let at = 0; at < a.length; at += 4) {
    if (a[at] !== b[at] || a[at + 1] !== b[at + 1] || a[at + 2] !== b[at + 2]) count += 1;
  }
  return count;
}
