/**
 * Times color glyphs drawn layer by layer in one fragment shader against the same quads showing a cached texture, and
 * compares the picture with Canvas 2D. The time is that of many passes until the GPU has finished them, per pass.
 */
import { ColorAtlas } from '@pmndrs/glyph/color';
import { colorGlyph } from '@pmndrs/glyph/shaders/tsl/color';
import * as TSL from 'three/tsl';
import * as THREE from 'three/webgpu';

import { drawWithCanvas } from './color-canvas.ts';
import { GLYPH_NAMES, GLYPHS, source, type GlyphName } from './color-fixtures.ts';

const search = new URLSearchParams(location.search);
const webgl = search.get('backend') === 'webgl';
const samples = Number(search.get('samples') ?? 15);
const numbers = (name: string, otherwise: number[]) => search.get(name)?.split(',').map(Number) ?? otherwise;
const sizes = numbers('sizes', [16, 64, 256]);
const counts = numbers('counts', [1, 500]);
const timed = (search.get('glyphs')?.split(',') as GlyphName[] | undefined) ?? GLYPH_NAMES;
const TARGET = 2048;
const CACHED = 256;

const renderer = new THREE.WebGPURenderer({ antialias: false, forceWebGL: webgl });
const camera = new THREE.OrthographicCamera(0, TARGET, 0, -TARGET, -1, 1);
const atlas = new ColorAtlas(source);
const programs = GLYPH_NAMES.map((_, index) => atlas.program(index)!);

const texture = (
  data: Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>,
  lines: number,
  format: THREE.PixelFormat,
) => {
  const result = new THREE.DataTexture(
    data,
    1024,
    lines,
    format,
    data instanceof Float32Array ? THREE.FloatType : THREE.UnsignedIntType,
  );
  result.needsUpdate = true;
  return result;
};
const resources = {
  table: texture(atlas.table.data, atlas.table.lines, THREE.RGBAFormat),
  headers: texture(atlas.headers.data, atlas.headers.lines, THREE.RedIntegerFormat),
  curves: texture(atlas.curves.data, atlas.curves.lines, THREE.RGBAIntegerFormat),
};

/** Quads in rows from the upper left, starting again at the top when the target is full. */
function quads(count: number, size: number): THREE.InstancedBufferGeometry {
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], 3));
  geometry.setIndex([0, 2, 1, 0, 3, 2]);
  const columns = Math.floor(TARGET / size);
  const places = new Float32Array(count * 3);
  for (let index = 0; index < count; index += 1) {
    places.set([(index % columns) * size, (Math.floor(index / columns) % columns) * size, size], index * 3);
  }
  geometry.setAttribute('place', new THREE.InstancedBufferAttribute(places, 3));
  geometry.instanceCount = count;
  return geometry;
}

const place = TSL.attribute<'vec3'>('place', 'vec3');
function material(output: THREE.Node<'vec4'>): THREE.NodeMaterial {
  const result = new THREE.NodeMaterial();
  result.positionNode = TSL.vec3(
    place.x.add(TSL.positionGeometry.x.mul(place.z)),
    place.y.add(TSL.positionGeometry.y.mul(place.z)).negate(),
    0,
  );
  result.fragmentNode = output;
  result.transparent = true;
  result.depthTest = result.depthWrite = false;
  result.side = THREE.DoubleSide;
  result.blending = THREE.CustomBlending;
  result.blendSrc = THREE.OneFactor;
  result.blendDst = THREE.OneMinusSrcAlphaFactor;
  return result;
}

/** `salt` makes the shader's text new, so that no cache of an earlier run answers its compilation. */
function direct(name: GlyphName, salt = 0): THREE.NodeMaterial {
  const program = programs[GLYPH_NAMES.indexOf(name)]!;
  const [xMin, yMin, xMax, yMax] = program.bounds;
  const [address, count, flags] = [program.address, program.count, program.flags].map((value) =>
    TSL.uniform(value, 'int'),
  );
  const uv = TSL.varying(TSL.positionGeometry.xy);
  const coordinate = TSL.vec2(uv.x.mul(xMax - xMin).add(xMin), TSL.float(yMax).sub(uv.y.mul(yMax - yMin)));
  return material(
    TSL.Fn(() =>
      colorGlyph(
        {
          address: address!,
          count: count!,
          flags: flags!,
          bounds: TSL.uniform(new THREE.Vector4(...program.bounds)),
          text: TSL.vec3(0),
        },
        coordinate,
        resources,
        { layers: (program.flags & 1) !== 0 },
      ).mul(1 - salt),
    )(),
  );
}

function sceneOf(count: number, size: number, drawn: THREE.NodeMaterial): THREE.Scene {
  const mesh = new THREE.Mesh(quads(count, size), drawn);
  mesh.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(mesh);
  return scene;
}

const target = (size: number, mipmaps = false) =>
  new THREE.RenderTarget(size, size, {
    depthBuffer: false,
    generateMipmaps: mipmaps,
    minFilter: mipmaps ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter,
    colorSpace: THREE.NoColorSpace,
  });

async function settle(): Promise<void> {
  const { device } = renderer.backend as unknown as { device?: GPUDevice };
  if (device !== undefined) return device.queue.onSubmittedWorkDone();
  const { gl } = renderer.backend as unknown as { gl: WebGL2RenderingContext };
  const pixel = new Uint8Array(4);
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
}

const median = (values: number[]): number => values.sort((left, right) => left - right)[values.length >> 1]!;

const screen = target(TARGET);
/** Milliseconds per pass, from the difference between few and many so that the cost of a frame itself drops out. */
async function time(scene: THREE.Scene): Promise<number> {
  renderer.setRenderTarget(screen);
  const run = async (passes: number) => {
    await settle();
    const start = performance.now();
    for (let pass = 0; pass < passes; pass += 1) renderer.render(scene, camera);
    await settle();
    return performance.now() - start;
  };
  await run(4);
  // Passes enough to take some 30 ms.
  const passes = Math.min(Math.max(Math.ceil(30 / ((await run(8)) / 8)), 8), 200);
  const measured: number[] = [];
  for (let sample = 0; sample < samples; sample += 1)
    measured.push(((await run(passes + 4)) - (await run(4))) / passes);
  return median(measured);
}

function pixelCamera(size: number): THREE.OrthographicCamera {
  return new THREE.OrthographicCamera(0, size, 0, -size, -1, 1);
}

/** The glyph's pixels, multiplied by alpha, from the top row down. */
async function pixels(name: GlyphName, size: number): Promise<Uint8Array> {
  const drawn = target(size);
  renderer.setRenderTarget(drawn);
  renderer.render(sceneOf(1, size, direct(name)), pixelCamera(size));
  const read = (await renderer.readRenderTargetPixelsAsync(drawn, 0, 0, size, size)) as Uint8Array;
  const row = read.length / size;
  const stride = row === size * 4 ? row : Math.ceil((size * 4) / 256) * 256;
  const result = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    const from = (webgl ? size - 1 - y : y) * stride;
    result.set(read.subarray(from, from + size * 4), y * size * 4);
  }
  return result;
}

/** How far the picture is from Canvas 2D's: the mean over all channels, and pixels further off than 8 and 64 of 255. */
async function compare(name: GlyphName, size: number, show: CanvasRenderingContext2D, column: number) {
  const ours = await pixels(name, size);
  const canvas = drawWithCanvas(GLYPHS[name], size);
  const theirs = canvas.getContext('2d')!.getImageData(0, 0, size, size).data;
  const picture = new ImageData(size, size);
  let sum = 0;
  let [off, far] = [0, 0];
  for (let index = 0; index < ours.length; index += 4) {
    const [alpha, own] = [theirs[index + 3]!, ours[index + 3]!];
    let worst = Math.abs(alpha - own);
    sum += worst;
    for (let channel = 0; channel < 3; channel += 1) {
      const apart = Math.abs((theirs[index + channel]! * alpha) / 255 - ours[index + channel]!);
      sum += apart;
      worst = Math.max(worst, apart);
      picture.data[index + channel] = own === 0 ? 0 : (ours[index + channel]! * 255) / own;
    }
    picture.data[index + 3] = own;
    if (worst > 8) off += 1;
    if (worst > 64) far += 1;
  }
  const own = new OffscreenCanvas(size, size);
  own.getContext('2d')!.putImageData(picture, 0, 0);
  show.drawImage(own, column * size, 0);
  show.drawImage(canvas, column * size, size);
  return { mean: sum / ours.length, off, far, pixels: size * size };
}

async function compile(name: GlyphName) {
  const salt = Math.random() * 1e-3;
  const scene = sceneOf(1, 64, direct(name, salt));
  renderer.setRenderTarget(screen);
  await settle();
  const start = performance.now();
  renderer.render(scene, camera);
  const call = performance.now() - start;
  await settle();
  return { call, done: performance.now() - start };
}

try {
  await renderer.init();
  renderer.setClearColor(0, 0);
  const report: Record<string, unknown> = {};
  const show = document.createElement('canvas');
  show.width = CACHED * GLYPH_NAMES.length;
  show.height = CACHED * 2;
  show.id = 'pictures';
  document.body.append(show);
  // The first render of a page starts the renderer too, so the textured quad goes first.
  const blank = new THREE.DataTexture(new Uint8Array(4), 1, 1);
  blank.needsUpdate = true;
  renderer.setRenderTarget(screen);
  renderer.render(sceneOf(1, 64, material(TSL.texture(blank, TSL.varying(TSL.positionGeometry.xy)))), camera);
  report.compile = [await compile('layers'), await compile('nested'), await compile('layers')];
  for (const [index, name] of GLYPH_NAMES.entries()) {
    report[`picture ${name}`] = await compare(name, CACHED, show.getContext('2d')!, index);
  }
  if (search.get('only') !== 'pictures') {
    for (const name of timed) {
      const cached = target(CACHED, true);
      renderer.setRenderTarget(cached);
      renderer.render(sceneOf(1, CACHED, direct(name)), pixelCamera(CACHED));
      const uv = TSL.varying(TSL.positionGeometry.xy);
      const textured = material(TSL.texture(cached.texture, webgl ? TSL.vec2(uv.x, uv.y.oneMinus()) : uv));
      const layered = direct(name);
      for (const size of sizes) {
        for (const count of counts) {
          const shown = {
            direct: await time(sceneOf(count, size, layered)),
            cached: await time(sceneOf(count, size, textured)),
          };
          report[`${name} ${size}px x${count}`] = shown;
          console.info(`${name} ${size}px x${count} ${JSON.stringify(shown)}`);
        }
      }
    }
  }
  Object.assign(window, { colorCost: report });
} catch (error) {
  Object.assign(window, { colorCost: { failed: String(error instanceof Error ? error.stack : error) } });
}
