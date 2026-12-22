/** Times whole frames of many vector shapes, and the same picture as Three's own SVG meshes. */
import { path, type ShapePath } from '@pmndrs/glyph/shape';
import { Shape, ShapeGroup } from '@pmndrs/glyph/three/shape';
import { SVGLoader } from 'three/addons/loaders/SVGLoader.js';
import * as THREE from 'three/webgpu';

const search = new URLSearchParams(location.search);
const count = Number(search.get('shapes') ?? 10_000);
const samples = Number(search.get('samples') ?? 60);
const WIDTH = 1280;
const HEIGHT = 800;

const ICONS = [
  'M12 2L15 9L22 9L16 14L18 22L12 17L6 22L8 14L2 9L9 9Z',
  'M12 21C2 14 2 3 8 3C11 3 12 6 12 6C12 6 13 3 16 3C22 3 22 14 12 21Z',
  'M4 4H20V20H4ZM8 8V16H16V8Z',
  'M12 2A10 10 0 1 1 11.9 2ZM12 7A5 5 0 1 0 12.1 7Z',
];

const renderer = new THREE.WebGPURenderer({ antialias: false, forceWebGL: search.get('backend') === 'webgl' });
renderer.setSize(WIDTH, HEIGHT);
document.body.append(renderer.domElement);

interface Subject {
  readonly root: THREE.Object3D;
  readonly items: readonly THREE.Object3D[];
}

function place(item: THREE.Object3D, index: number, scale: number): void {
  const columns = Math.ceil(Math.sqrt((count * WIDTH) / HEIGHT));
  const step = WIDTH / columns;
  item.position.set((index % columns) * step, -Math.floor(index / columns) * step, 0);
  item.scale.setScalar(scale);
}

const scale = WIDTH / Math.ceil(Math.sqrt((count * WIDTH) / HEIGHT)) / 24;

function shapes(): Subject {
  const outlines = ICONS.map((d) => path(d));
  const root = new ShapeGroup();
  const items = Array.from({ length: count }, (_, index) => {
    const shape = new Shape({
      path: outlines[index % outlines.length] as ShapePath,
      fill: new THREE.Color().setHSL((index % 97) / 97, 0.7, 0.5),
      stroke: index % 2 === 0 ? 0xffffff : null,
      strokeWidth: 1,
    });
    place(shape, index, scale);
    root.add(shape);
    return shape;
  });
  return { root, items };
}

/** The usual way without Glyph: triangulated fills, one mesh each, with no strokes and no antialiasing. */
function meshes(): Subject {
  const loader = new SVGLoader();
  const geometries = ICONS.map((d) => {
    const parsed = loader.parse(`<svg><path d="${d}"/></svg>`).paths[0]!;
    const geometry = new THREE.ShapeGeometry(SVGLoader.createShapes(parsed));
    return geometry.scale(1, -1, 1);
  });
  const materials = Array.from(
    { length: 97 },
    (_, index) =>
      new THREE.MeshBasicNodeMaterial({
        color: new THREE.Color().setHSL(index / 97, 0.7, 0.5),
        side: THREE.DoubleSide,
      }),
  );
  const root = new THREE.Group();
  const items = Array.from({ length: count }, (_, index) => {
    const mesh = new THREE.Mesh(geometries[index % geometries.length], materials[index % 97]);
    place(mesh, index, scale);
    root.add(mesh);
    return mesh;
  });
  return { root, items };
}

const camera = new THREE.OrthographicCamera(0, WIDTH, 0, -HEIGHT, -100, 100);

async function settle(): Promise<void> {
  const { device } = renderer.backend as unknown as { device?: GPUDevice };
  if (device !== undefined) return device.queue.onSubmittedWorkDone();
  const gl = (renderer.backend as unknown as { gl: WebGL2RenderingContext }).gl;
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
}

const median = (values: number[]): number => values.sort((left, right) => left - right)[values.length >> 1]!;

/** The median time of a whole `render` call, and until the GPU has finished it. */
async function time(scene: THREE.Scene, change: (frame: number) => void): Promise<{ call: number; done: number }> {
  const calls: number[] = [];
  const dones: number[] = [];
  for (let frame = -10; frame < samples; frame += 1) {
    await new Promise(requestAnimationFrame);
    await settle();
    change(frame);
    const start = performance.now();
    renderer.render(scene, camera);
    const call = performance.now() - start;
    await settle();
    if (frame < 0) continue;
    calls.push(call);
    dones.push(performance.now() - start);
  }
  return { call: median(calls), done: median(dones) };
}

try {
  await renderer.init();
  const report: Record<string, unknown> = {};
  for (const [name, make] of [['glyph', shapes] as const, ['meshes', meshes] as const]) {
    if (search.get('only') !== null && search.get('only') !== name) continue;
    const built = performance.now();
    const subject = make();
    const build = performance.now() - built;
    const scene = new THREE.Scene();
    scene.add(subject.root);
    renderer.info.reset();
    const start = performance.now();
    renderer.render(scene, camera);
    const first = performance.now() - start;
    report[name] = {
      build,
      first,
      draws: renderer.info.render.drawCalls,
      still: await time(scene, () => undefined),
      pan: await time(scene, (frame) => camera.position.setX(frame % 2)),
      one: await time(scene, (frame) => subject.items[5]!.position.setZ(frame % 2)),
      all: await time(scene, (frame) => {
        for (const item of subject.items) item.rotation.z = frame * 0.01;
      }),
      zoomed: await time(scene, (frame) => {
        camera.zoom = 8;
        camera.position.setX(400 + (frame % 2));
        camera.updateProjectionMatrix();
      }),
      zoomedDraws: renderer.info.render.drawCalls,
    };
    camera.zoom = 1;
    camera.position.setX(0);
    camera.updateProjectionMatrix();
  }
  Object.assign(window, { shapeCost: report });
} catch (error) {
  Object.assign(window, { shapeCost: { failed: String(error instanceof Error ? error.stack : error) } });
}
