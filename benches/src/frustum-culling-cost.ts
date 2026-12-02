// The frustum culling page's cost mode: what automatic culling costs and saves at publication and per frame.
import type { bitmap } from '@pmndrs/glyph';
import { defineTextMaterial, type Text, type TextGroup, type ThreeRoot } from '@pmndrs/glyph/three';
import * as THREE from 'three/webgpu';

import type { CostCell, CostLane, CostParity, CostSample, FrustumCullingCostReport } from './frustum-culling-contract';
import { HEIGHT, WIDTH, countChanged, countLit } from './frustum-culling-frame';
import type { BitmapFace } from './frustum-culling-proof';

type Label = Text<typeof bitmap>;

const LANES: readonly CostLane[] = ['on', 'unculled', 'group-opt-out', 'material-opt-out'];

/** Rows of ten labels; how many of every ten rows are placed inside the view, and which workloads apply. */
const SCENES = [
  { name: 'all visible', inView: 10 },
  { name: '90% visible', inView: 9 },
  { name: '10% visible', inView: 1 },
  { name: 'none visible', inView: 0 },
  { name: 'one large text, top lines visible', inView: undefined },
] as const;

/** Far enough right that a camera moved by {@link CAMERA_SHIFT} brings the nearest column into view. */
const OFF_SCREEN_X = 300;
const CAMERA_SHIFT = 300;

/**
 * One copy of the scene; the material opt-out lane draws its own copy on its own root, every other lane the default
 * one. Times compare within a world: across the two, they also differ by whatever differs between two roots.
 */
interface World {
  readonly root: ThreeRoot;
  readonly scene: THREE.Scene;
  readonly rows: TextGroup[];
  readonly labels: Label[][];
  /** Row 0's members in their current child order, rotated by the reorder workload. */
  readonly order: Label[];
  readonly large: Label;
  readonly material: ReturnType<typeof defineTextMaterial> | undefined;
  mounted: Label[];
}

export async function measureCullingCost(
  renderer: THREE.WebGPURenderer,
  roots: readonly [ThreeRoot, ThreeRoot],
  font: BitmapFace,
  target: THREE.RenderTarget,
  transformMode: 'indexed' | 'direct',
  options: { labels: number; rounds: number; samples: number },
): Promise<FrustumCullingCostReport> {
  const camera = new THREE.OrthographicCamera(-WIDTH / 2, WIDTH / 2, HEIGHT / 2, -HEIGHT / 2, 0.1, 10);
  camera.position.z = 1;
  const optOutMaterial = defineTextMaterial((context) => context.createDefaultMaterial(), { frustumCulled: false });
  const culled = createWorld(roots[0], font, options.labels, undefined);
  const unculledMaterial = createWorld(roots[1], font, options.labels, optOutMaterial);
  const intersectsObject = THREE.Frustum.prototype.intersectsObject;
  const cells = new Map<string, CostCell & { samples: CostSample[] }>();
  const parity: CostParity[] = [];
  let lane: CostLane = 'on';

  const worldOf = (which: CostLane) => (which === 'material-opt-out' ? unculledMaterial : culled);
  const setLane = (next: CostLane) => {
    lane = next;
    // Answers before reading any bound: the frustum work of a draw that predates culling.
    THREE.Frustum.prototype.intersectsObject = next === 'unculled' ? () => true : intersectsObject;
    const optOut = next === 'group-opt-out';
    for (const row of culled.rows) row.frustumCulled = !optOut;
    culled.large.frustumCulled = !optOut;
  };
  const frame = async (): Promise<Omit<CostSample, 'round'>> => {
    const { scene } = worldOf(lane);
    const started = performance.now();
    scene.updateMatrixWorld();
    const published = performance.now();
    renderer.setRenderTarget(target);
    renderer.info.reset();
    renderer.render(scene, camera);
    const rendered = performance.now();
    const calls = renderer.info.render.drawCalls;
    const gpuMs = (await renderer.resolveTimestampsAsync(THREE.TimestampQuery.RENDER)) ?? null;
    return { publishMs: published - started, renderMs: rendered - published, gpuMs, calls };
  };
  const pixels = async () => {
    await frame();
    return new Uint8Array(await renderer.readRenderTargetPixelsAsync(target, 0, 0, WIDTH, HEIGHT));
  };

  try {
    for (const scene of SCENES) {
      for (const world of [culled, unculledMaterial]) placeScene(world, scene.inView);
      camera.position.x = 0;
      const changedChannels = {} as Record<CostLane, number>;
      setLane('on');
      const reference = await pixels();
      for (const each of LANES) {
        setLane(each);
        changedChannels[each] = countChanged(reference, await pixels());
      }
      if (Object.values(changedChannels).some((changed) => changed !== 0)) {
        throw new Error(`${scene.name}: a culling lane changed pixels ${JSON.stringify(changedChannels)}`);
      }
      parity.push({ scene: scene.name, litChannels: countLit(reference), changedChannels });

      const workloads = workloadsFor(scene.inView, worldOf, () => lane, camera, font);
      for (let round = 0; round < options.rounds; round += 1) {
        // Rotated each round, so no lane always follows the same neighbour.
        for (let offset = 0; offset < LANES.length; offset += 1) {
          setLane(LANES[(round + offset) % LANES.length]!);
          for (const [workload, step] of workloads) {
            for (let warm = 0; warm < 2; warm += 1) await frame();
            const key = `${scene.name}|${lane}|${workload}`;
            let cell = cells.get(key);
            if (cell === undefined) {
              cell = { scene: scene.name, lane, workload, samples: [] };
              cells.set(key, cell);
            }
            for (let sample = 0; sample < options.samples; sample += 1) {
              const committed = step(sample);
              cell.samples.push({ round, ...(await frame()) });
              for (const label of committed) {
                const state = label.commitState().status;
                if (state !== 'committed') throw new Error(`${key}: the changed label is ${state} after its frame`);
              }
            }
          }
        }
      }
      camera.position.x = 0;
    }
  } finally {
    THREE.Frustum.prototype.intersectsObject = intersectsObject;
  }
  return {
    backend: renderer.backend instanceof THREE.WebGLBackend ? 'webgl2' : 'webgpu',
    transformMode,
    crossOriginIsolated: globalThis.crossOriginIsolated,
    labels: options.labels,
    rounds: options.rounds,
    cells: [...cells.values()],
    parity,
  };
}

function createWorld(
  root: ThreeRoot,
  font: BitmapFace,
  count: number,
  material: ReturnType<typeof defineTextMaterial> | undefined,
): World {
  const scene = new THREE.Scene();
  const rows: TextGroup[] = [];
  const labels: Label[][] = [];
  for (let index = 0; index < count; index += 10) {
    const row = root.createTextGroup({ batching: 'group' });
    const members: Label[] = [];
    for (let column = 0; column < 10 && index + column < count; column += 1) {
      const label = createLabel(root, font, `Label ${String(index + column)}`, material);
      label.position.x = column * 24;
      row.add(label);
      members.push(label);
    }
    scene.add(row);
    rows.push(row);
    labels.push(members);
  }
  // About 8,000 glyphs in one paragraph: one draw whose bound covers every record.
  const lines = Array.from({ length: 160 }, (_, line) => `Line ${String(line).padStart(3, '0')} ${'glyph '.repeat(8)}`);
  const large = createLabel(root, font, lines.join('\n'), material);
  scene.add(large);
  return { root, scene, rows, labels, order: [...labels[0]!], large, material, mounted: [] };
}

function createLabel(
  root: ThreeRoot,
  font: BitmapFace,
  text: string,
  material: ReturnType<typeof defineTextMaterial> | undefined,
): Label {
  const label = root.createText({ font, text, style: { fontSize: 12 } });
  if (material !== undefined) label.material = material;
  return label;
}

/** Row `i` is in view when `i % 10 < inView`; `undefined` shows only the large text, its first lines in view. */
function placeScene(world: World, inView: number | undefined): void {
  // Lanes reorder their own world a different number of times; parity compares the canonical order.
  for (const label of world.labels[0]!) {
    world.rows[0]!.remove(label);
    world.rows[0]!.add(label);
  }
  world.order.splice(0, world.order.length, ...world.labels[0]!);
  world.rows.forEach((row, index) => {
    row.visible = inView !== undefined;
    if (index % 10 < (inView ?? 0)) row.position.set(-124 + (index % 4) * 6, 56 - (index % 16) * 7, 0);
    else row.position.set(OFF_SCREEN_X + (index % 7) * 300, 56 - (index % 16) * 7, 0);
  });
  world.large.visible = inView === undefined;
  world.large.position.set(-WIDTH / 2 + 4, HEIGHT / 2 - 4, 0);
}

/** Each step changes the world of the current lane and returns the labels its publication must commit. */
type Step = (sample: number) => readonly Label[];

function workloadsFor(
  inView: number | undefined,
  worldOf: (lane: CostLane) => World,
  lane: () => CostLane,
  camera: THREE.OrthographicCamera,
  font: BitmapFace,
): [string, Step][] {
  const world = () => worldOf(lane());
  const steady: [string, Step] = ['steady', () => []];
  if (inView === undefined) {
    return [
      steady,
      [
        'edit the large text',
        (sample) => {
          const { large } = world();
          large.text = large.text.replace(/^Line|^Lime/, sample % 2 === 0 ? 'Lime' : 'Line');
          return [large];
        },
      ],
    ];
  }
  // Row 0 is in view whenever any row is; row 9 whenever any row is not.
  const edit =
    (row: number): Step =>
    (sample) => {
      const label = world().labels[row]![3]!;
      // Odd samples restore the text, so every world ends a block as it began.
      label.text = `${sample % 2 === 0 ? 'Edited' : 'Label'} ${String(row * 10 + 3)}`;
      return [label];
    };
  // The record buffers are root-wide: an edit that changes a label's glyph count moves the records of every draw
  // after it, and one that keeps the count writes only its own. Row 0 is published first, the last row last.
  const editInPlace: Step = (sample) => {
    const label = world().labels[0]![3]!;
    label.text = `${sample % 2 === 0 ? 'Lobed' : 'Label'} 3`;
    return [label];
  };
  const lastRow = world().labels.length - 1;
  const workloads: [string, Step][] = [steady];
  if (inView > 0) {
    workloads.push(['edit one label in view', edit(0)], ['edit one label in view, same glyph count', editInPlace]);
  }
  if (inView < 10) workloads.push(['edit one label off screen', edit(9)]);
  workloads.push(['edit one label in the last row', edit(lastRow)]);
  workloads.push(
    [
      'move the camera (labels enter and leave)',
      (sample) => {
        camera.position.x = sample % 2 === 0 ? CAMERA_SHIFT : 0;
        return [];
      },
    ],
    [
      'reorder one row',
      () => {
        const { rows, order } = world();
        const first = order.shift()!;
        rows[0]!.remove(first);
        rows[0]!.add(first);
        order.push(first);
        return [first];
      },
    ],
    [
      'mount or unmount 10 labels',
      (sample) => {
        const current = world();
        if (sample % 2 === 1) {
          for (const label of current.mounted) label.dispose();
          current.mounted = [];
          return [];
        }
        current.mounted = current.rows.slice(0, 10).map((row, index) => {
          const label = createLabel(current.root, font, `Mounted ${String(index)}`, current.material);
          label.position.y = -12;
          row.add(label);
          return label;
        });
        return current.mounted;
      },
    ],
  );
  return workloads;
}
