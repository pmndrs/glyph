import { bitmap, glyph, msdf, slug } from '@pmndrs/glyph';
import { defineTextMaterial, defineThreeConfig, type Text, type TextGroup, type ThreeRoot } from '@pmndrs/glyph/three';
import * as THREE from 'three/webgpu';
import { uniform, vec3 } from 'three/tsl';

import type {
  FrustumCullingCostReport,
  FrustumCullingReport,
  MaterialCullingReport,
  OptOutReport,
  StaleBoundControl,
  TimingSample,
  TimingWorkload,
} from './frustum-culling-contract';
import { measureCullingCost } from './frustum-culling-cost';
import { CullingProof, HEIGHT, WIDTH, countChanged, countLit, createRenderTarget } from './frustum-culling-frame';
import { r3fLifecycle } from './frustum-culling-r3f';
import msdfManifest from '../fixtures/rendering/showcase-mtsdf-fixtures-v0.json' with { type: 'json' };
import slugManifest from '../fixtures/rendering/showcase-slug-fixtures-v0.json' with { type: 'json' };
import { fetchAuthenticatedGzipAsset } from './workloads/font-assets/authenticated-gzip';

declare global {
  interface Window {
    frustumCullingReady: Promise<FrustumCullingReport>;
    frustumCullingCostReady: Promise<FrustumCullingCostReport>;
  }
}

const bitmapFontUrl = '/fixtures/rendering/inter-bitmap-16.font.glb';
const msdfFontUrl = '/fixtures/rendering/inter-mtsdf.font.glb.gz';
const slugFontUrl = '/fixtures/rendering/inter-slug.font.glb.gz';

type AnyText = Text<typeof bitmap> | Text<typeof msdf> | Text<typeof slug>;
export type BitmapFace = ReturnType<typeof bitmapFace>;
type MsdfFace = ReturnType<typeof msdfFace>;
type SlugFace = ReturnType<typeof slugFace>;

const bitmapFace = () => glyph.fontFace(bitmapFontUrl, { format: bitmap({ strikes: [16] }) });
const msdfFace = (bytes: Uint8Array<ArrayBuffer>) =>
  glyph.fontFace(new Blob([bytes], { type: 'model/gltf-binary' }), { format: msdf });
const slugFace = (bytes: Uint8Array<ArrayBuffer>) =>
  glyph.fontFace(new Blob([bytes], { type: 'model/gltf-binary' }), { format: slug });

/** The labels every parity case moves: one per format in a batched group, a snapped Bitmap and a standalone Slug. */
interface LabelScene {
  readonly root: ThreeRoot;
  readonly bitmapFont: BitmapFace;
  readonly parent: THREE.Group;
  readonly group: TextGroup;
  readonly bitmap: Text<typeof bitmap>;
  readonly msdf: Text<typeof msdf>;
  readonly slug: Text<typeof slug>;
  readonly snapped: Text<typeof bitmap>;
  readonly standalone: Text<typeof slug>;
  readonly edgeLabels: readonly AnyText[];
}

if (new URLSearchParams(location.search).get('mode') === 'cost') window.frustumCullingCostReady = cost();
else window.frustumCullingReady = prove();

/** Times publication and frames with culling on against each way of turning it off; asserts no lane changes pixels. */
async function cost(): Promise<FrustumCullingCostReport> {
  await glyph.init();
  const query = new URLSearchParams(location.search);
  const transformMode = query.get('transforms') === 'direct' ? 'direct' : 'indexed';
  const renderer = new THREE.WebGPURenderer({
    antialias: false,
    forceWebGL: query.get('backend') === 'webgl2',
    trackTimestamp: true,
  });
  const target = createRenderTarget();
  const handle = glyph.handle('frustum-culling-cost', defineThreeConfig({ transformMode }));
  const font = bitmapFace();
  try {
    renderer.setSize(WIDTH, HEIGHT, false);
    renderer.setPixelRatio(1);
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.setClearColor(0x000000, 1);
    await renderer.init();
    await font.load();
    return await measureCullingCost(
      renderer,
      [handle('culled'), handle('material-opt-out')],
      font,
      target,
      transformMode,
      {
        labels: Number(query.get('labels') ?? 1_000),
        rounds: Number(query.get('rounds') ?? 6),
        samples: Number(query.get('samples') ?? 8),
      },
    );
  } finally {
    handle.dispose();
    font.dispose();
    target.dispose();
    renderer.dispose();
  }
}

async function prove(): Promise<FrustumCullingReport> {
  await glyph.init();
  const query = new URLSearchParams(location.search);
  const transformMode = query.get('transforms') === 'direct' ? 'direct' : 'indexed';
  const renderer = new THREE.WebGPURenderer({
    antialias: false,
    forceWebGL: query.get('backend') === 'webgl2',
    trackTimestamp: true,
  });
  const target = createRenderTarget();
  const passTarget = createRenderTarget();
  const handle = glyph.handle('frustum-culling-proof', defineThreeConfig({ transformMode }));
  const fonts: { dispose(): void }[] = [];
  const scene = new THREE.Scene();
  const orthographic = new THREE.OrthographicCamera(-WIDTH / 2, WIDTH / 2, HEIGHT / 2, -HEIGHT / 2, 0.1, 10);
  orthographic.position.z = 1;
  const proof = new CullingProof(renderer, scene, target, orthographic);
  try {
    renderer.setSize(WIDTH, HEIGHT, false);
    renderer.setPixelRatio(1);
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.setClearColor(0x000000, 1);
    await renderer.init();
    const bitmapFont = bitmapFace();
    const msdfFont = msdfFace(await fixture(msdfFontUrl, msdfManifest.artifacts, 'MTSDF'));
    const slugFont = slugFace(await fixture(slugFontUrl, slugManifest.artifacts, 'Slug'));
    fonts.push(bitmapFont, msdfFont, slugFont);
    await Promise.all([bitmapFont.load(), msdfFont.load(), slugFont.load()]);
    const labels = createLabels(handle('proof'), scene, bitmapFont, msdfFont, slugFont);

    await edgeCases(proof, labels);
    await shearCases(proof, labels);
    await grazingCases(proof, labels);
    proof.camera = orthographic;
    await memberCases(proof, labels);
    await detachedCases(proof, labels);
    await secondPassCase(proof, labels, passTarget);
    const materialCulling = await materialCases(proof, labels);
    const optOut = await optOutCases(proof, labels);
    const staleBounds = await retainedBoundCases(proof, labels, transformMode);
    const negativeControlDetected = await negativeControl(proof, labels);
    for (const label of [...labels.edgeLabels, labels.standalone]) label.dispose();
    const timings = await measure(
      proof,
      labels,
      Number(query.get('labels') ?? 2_000),
      Number(query.get('samples') ?? 40),
    );
    // The R3F lane patches the frustum test with its own oracle, so this one's patch is released first.
    proof.dispose();
    const backend = renderer.backend instanceof THREE.WebGLBackend ? 'webgl2' : 'webgpu';
    const r3f = await r3fLifecycle(backend, handle('r3f'), { bitmap: bitmapFont, msdf: msdfFont, slug: slugFont });
    return {
      backend,
      transformMode,
      threeRevision: THREE.REVISION,
      cases: proof.cases,
      negativeControlDetected,
      staleBounds,
      materialCulling,
      optOut,
      r3fLifecycle: r3f,
      timings,
    };
  } finally {
    proof.dispose();
    handle.dispose();
    for (const font of fonts) font.dispose();
    target.dispose();
    passTarget.dispose();
    renderer.dispose();
  }
}

function createLabels(
  root: ThreeRoot,
  scene: THREE.Scene,
  bitmapFont: BitmapFace,
  msdfFont: MsdfFace,
  slugFont: SlugFace,
): LabelScene {
  const parent = new THREE.Group();
  const group = root.createTextGroup({ batching: 'group' });
  parent.add(group);
  scene.add(parent);
  const decorated = { color: '#ffffff', decoration: { underline: true } } as const;
  const bitmapLabel = root.createText({
    font: bitmapFont,
    text: 'Bitmap glyphs',
    style: { ...decorated, fontSize: 16 },
  });
  const msdfLabel = root.createText({
    font: msdfFont,
    text: 'MSDF effects',
    style: {
      ...decorated,
      fontSize: 22,
      outline: { color: '#ff3030', width: 3 },
      shadow: { color: '#3080ff', offset: [5, -4] },
    },
  });
  const slugLabel = root.createText({ font: slugFont, text: 'Slug fringe', style: { ...decorated, fontSize: 22 } });
  group.add(bitmapLabel, msdfLabel, slugLabel);
  const standalone = root.createText({ font: slugFont, text: 'Standalone', style: { color: '#80ff80', fontSize: 18 } });
  // Snapping rounds projected corners to pixel edges; fractional placements make it move them.
  const snapped = root.createText({
    font: bitmapFont,
    text: 'Snapped bitmap',
    pixelSnapping: true,
    style: { color: '#ffd040', fontSize: 16 },
  });
  scene.add(standalone, snapped);
  return {
    root,
    bitmapFont,
    parent,
    group,
    bitmap: bitmapLabel,
    msdf: msdfLabel,
    slug: slugLabel,
    snapped,
    standalone,
    edgeLabels: [bitmapLabel, msdfLabel, slugLabel, snapped],
  };
}

function place(labels: LabelScene, x: number, y: number): void {
  labels.bitmap.position.set(x, y + 34, 0);
  labels.msdf.position.set(x, y, 0);
  labels.slug.position.set(x, y - 34, 0);
  labels.snapped.position.set(x + 0.37, y + 52.61, 0);
}

function inkWorld(scene: THREE.Scene, label: AnyText): THREE.Box3 {
  scene.updateMatrixWorld(true);
  return label.computeBoundingBox().clone().applyMatrix4(label.matrixWorld);
}

/** Each edge straddled, then ink a fraction of a pixel to a few pixels past it, upright and turned. */
async function edgeCases(proof: CullingProof, labels: LabelScene): Promise<void> {
  labels.standalone.position.set(-120, -40, 0);
  place(labels, -80, 20);
  await proof.parity('visible');
  for (const [x, y] of [
    [WIDTH / 2 - 30, 20],
    [-WIDTH / 2 - 60, 20],
    [-40, HEIGHT / 2 + 16],
    [-40, -HEIGHT / 2 + 30],
  ] as const) {
    place(labels, x, y);
    await proof.parity(`straddles ${String(x)},${String(y)}`);
  }
  // Quad padding, cells, fringes and shadows decide these. Turned glyphs reach furthest: Slug's coverage fringe spans
  // up to half a pixel times sqrt(2) past a diagonal edge.
  const gaps = [
    ...[0.05, 0.3, 0.5, 0.8, 1.2, 2, 4, 8].map((gap) => [0, gap] as const),
    ...[0.02, 0.08, 0.15, 0.25, 0.4].flatMap((gap) => [[0.35, gap] as const, [Math.PI / 4, gap] as const]),
  ];
  const sides = [
    ['right of', (label: AnyText, gap: number) => WIDTH / 2 + gap - inkWorld(proof.scene, label).min.x, 'x'],
    ['left of', (label: AnyText, gap: number) => -WIDTH / 2 - gap - inkWorld(proof.scene, label).max.x, 'x'],
    ['above', (label: AnyText, gap: number) => HEIGHT / 2 + gap - inkWorld(proof.scene, label).min.y, 'y'],
  ] as const;
  for (const [angle, gap] of gaps) {
    for (const [side, offset, axis] of sides) {
      place(labels, -60, 0);
      for (const label of labels.edgeLabels) {
        label.rotation.z = angle;
        label.position[axis] = 0;
        label.position[axis] = offset(label, gap);
      }
      await proof.parity(`ink ${String(gap)}px ${side} the view, turned ${angle.toFixed(2)}`, 'any');
    }
  }
  for (const label of labels.edgeLabels) label.rotation.z = 0;
  place(labels, 600, 0);
  labels.standalone.position.x = 600;
  await proof.parity('everything off-screen', 'empty', true);
}

/** A rotation inside a non-uniform scale, which `Sphere.applyMatrix4` underestimates. */
async function shearCases(proof: CullingProof, labels: LabelScene): Promise<void> {
  labels.parent.rotation.z = 0.35;
  labels.parent.scale.set(1.6, 0.6, 1);
  labels.group.rotation.z = -0.5;
  labels.group.scale.set(0.8, 1.3, 1);
  for (const x of [-150, -90, 60, 120]) {
    place(labels, x, 0);
    await proof.parity(`sheared at ${String(x)}`, 'any');
  }
  labels.parent.rotation.z = 0;
  labels.parent.scale.set(1, 1, 1);
  labels.group.rotation.z = 0;
  labels.group.scale.set(1, 1, 1);
}

/** Perspective, with the text plane turned nearly edge-on beside a side plane and the top plane. */
async function grazingCases(proof: CullingProof, labels: LabelScene): Promise<void> {
  const perspective = new THREE.PerspectiveCamera(50, WIDTH / HEIGHT, 1, 2_000);
  perspective.position.z = 300;
  proof.camera = perspective;
  const halfWidth = Math.tan(THREE.MathUtils.degToRad(25)) * (WIDTH / HEIGHT) * 300;
  for (const angle of [70, 85, 88, 89.5]) {
    labels.group.rotation.y = THREE.MathUtils.degToRad(angle);
    for (const x of [halfWidth - 20, halfWidth - 4, halfWidth, halfWidth + 4, -halfWidth + 2]) {
      place(labels, x, 0);
      await proof.parity(`grazing ${String(angle)}deg at ${x.toFixed(1)}`, 'any');
    }
  }
  labels.group.rotation.y = 0;
  labels.group.rotation.x = THREE.MathUtils.degToRad(88);
  for (const y of [60, 110, 140]) {
    place(labels, -40, y);
    await proof.parity(`grazing top at ${String(y)}`, 'any');
  }
  labels.group.rotation.x = 0;
}

/** Batched members that move, change, leave and join. */
async function memberCases(proof: CullingProof, labels: LabelScene): Promise<void> {
  place(labels, -80, 20);
  labels.standalone.position.x = -120;
  await proof.parity('members return');
  labels.slug.position.x = 900;
  labels.msdf.text = 'MSDF effects edited off-screen';
  labels.msdf.position.x = 900;
  await proof.parity('two members leave, one edited');
  labels.msdf.position.x = -60;
  await proof.parity('edited member returns');
  labels.bitmap.text = `${'wide '.repeat(30)}label`;
  labels.bitmap.position.x = -700;
  await proof.parity('off-screen member grows into view');
  labels.msdf.removeFromParent();
  await proof.parity('one member removed');
  labels.group.add(labels.msdf);
  await proof.parity('member added back');
  const added = labels.root.createText({ font: labels.bitmapFont, text: 'Added late', style: { fontSize: 16 } });
  added.position.set(110, -10, 0);
  labels.group.add(added);
  await proof.parity('new member at the edge');
  added.dispose();
  labels.bitmap.text = 'Bitmap glyphs';
  place(labels, -80, 20);
  await proof.parity('members restored');
}

/** A detached split whose per-glyph matrices carry glyphs across the edge with no publication. */
async function detachedCases(proof: CullingProof, labels: LabelScene): Promise<void> {
  const [glyphs, decorations] = labels.msdf.split();
  decorations?.dispose();
  labels.msdf.visible = false;
  glyphs.position.copy(labels.msdf.position);
  labels.group.add(glyphs);
  const matrix = new THREE.Matrix4();
  for (const offset of [0, 180, 400]) {
    for (let index = 0; index < glyphs.count; index += 1) {
      glyphs.getMatrixAt(index, matrix);
      const origin = new THREE.Vector3().setFromMatrixPosition(matrix);
      matrix.setPosition(origin.x + (index % 2 === 0 ? offset : -offset) / 4, origin.y + index, 0);
      glyphs.setMatrixAt(index, matrix);
    }
    await proof.parity(`detached glyphs scattered by ${String(offset)}`, 'any');
  }
  glyphs.position.x = 900;
  await proof.parity('detached copy off-screen');
  glyphs.dispose();
  labels.msdf.visible = true;
}

/** A second camera into a second target in the same frame, as a shadow or reflection pass would. */
async function secondPassCase(proof: CullingProof, labels: LabelScene, passTarget: THREE.RenderTarget): Promise<void> {
  const overhead = new THREE.OrthographicCamera(-WIDTH, WIDTH, HEIGHT, -HEIGHT, 0.1, 10);
  overhead.position.set(200, 0, 1);
  place(labels, -100, 0);
  const passes = async (enabled: boolean) => {
    const main = await proof.frame(enabled);
    const camera = proof.camera;
    proof.camera = overhead;
    const pass = await proof.frame(enabled, passTarget);
    proof.camera = camera;
    return { main, pass };
  };
  const unculled = await passes(false);
  const culled = await passes(true);
  if (
    countChanged(unculled.main.bytes, culled.main.bytes) !== 0 ||
    countChanged(unculled.pass.bytes, culled.pass.bytes) !== 0
  ) {
    throw new Error('a second camera pass changed pixels under culling');
  }
  proof.cases.push({
    name: 'second camera pass',
    litChannels: countLit(culled.pass.bytes),
    unculledCalls: unculled.pass.calls,
    culledCalls: culled.pass.calls,
    culledDraws: culled.pass.culled,
  });
}

/** The furthest the displacing material below moves a vertex, and so the padding it declares. */
const DISPLACEMENT = 200;
/** Just past the right edge: only the displacement brings the label's glyphs into view. */
const SOURCE_X = WIDTH / 2 + 20;

/**
 * A caller material that moves every vertex `shift` units left in its draw-local `position`. With `shift` at its
 * maximum the displaced ink is swept across each edge: declared with that maximum as its padding it is culled with
 * no change of pixels; declared with half of it, culling must drop on-screen glyphs (the negative control); declared
 * `frustumCulled: false` it is never culled.
 */
async function materialCases(proof: CullingProof, labels: LabelScene): Promise<MaterialCullingReport> {
  const shift = uniform(DISPLACEMENT);
  const displacing = (options?: Parameters<typeof defineTextMaterial>[1]) =>
    defineTextMaterial((context) => {
      const material = context.createDefaultMaterial();
      material.positionNode = context.position.sub(vec3(shift, 0, 0));
      return material;
    }, options);
  const label = labels.msdf;
  place(labels, 600, 0);
  labels.standalone.position.x = 600;
  label.material = displacing();
  label.position.set(SOURCE_X, 0, 0);
  const sourceCulled = await proof.frame(true);
  const reference = await proof.frame(false);
  const undeclaredPops = countChanged(reference.bytes, sourceCulled.bytes) !== 0;
  if (!undeclaredPops) throw new Error('an undeclared displacement was not culled with its source quads');

  label.material = displacing({ boundsPadding: DISPLACEMENT });
  const before = proof.cases.length;
  /** Places the displaced ink `gap` pixels past an edge (negative: overlapping it). */
  const sides = [
    ['left of', (gap: number) => -WIDTH / 2 - gap - (inkWorld(proof.scene, label).max.x - shift.value), 'x'],
    ['right of', (gap: number) => WIDTH / 2 + gap - (inkWorld(proof.scene, label).min.x - shift.value), 'x'],
    ['above', (gap: number) => HEIGHT / 2 + gap - inkWorld(proof.scene, label).min.y, 'y'],
  ] as const;
  for (const amount of [DISPLACEMENT, DISPLACEMENT / 2]) {
    shift.value = amount;
    for (const [side, offset, axis] of sides) {
      for (const gap of [-8, -1, 0.05, 0.3, 1, 4]) {
        label.position.set(SOURCE_X, 0, 0);
        label.position[axis] = 0;
        label.position[axis] = offset(gap);
        await proof.parity(`displaced ${String(amount)}: ink ${String(gap)}px ${side} the view`, 'any');
      }
    }
  }
  shift.value = DISPLACEMENT;
  label.position.set(SOURCE_X, 0, 0);
  await proof.parity('displaced ink on screen, source off screen', 'visible');
  label.position.x = 900;
  await proof.parity('displaced and source both off screen', 'empty', true);
  const paddedCases = proof.cases.length - before;

  // Half the reach, swept until the padded source bound (a sphere around the padded box) has left the view while
  // displaced glyphs are still on it: culling must then drop them.
  label.material = displacing({ boundsPadding: DISPLACEMENT / 2 });
  let undersizedPops = 0;
  for (let x = SOURCE_X; x < WIDTH / 2 + DISPLACEMENT && undersizedPops === 0; x += 4) {
    label.position.set(x, 0, 0);
    const unculled = await proof.frame(false);
    if (countLit(unculled.bytes) === 0) break;
    undersizedPops = countChanged(unculled.bytes, (await proof.frame(true)).bytes);
  }
  if (undersizedPops === 0) throw new Error('an undersized padding did not pop the displaced glyphs');

  label.material = displacing({ frustumCulled: false });
  shift.value = 900;
  label.position.x = 900 - 40;
  await proof.parity('frustumCulled: false material', 'visible');
  const neverCulled = drawsOf(proof.scene).some(
    (draw) => !draw.frustumCulled && draw.userData.pmndrsGlyphPrimitiveKind === 'glyph',
  );
  if (!neverCulled) throw new Error('the frustumCulled: false material draw was culled');
  label.material = undefined;
  place(labels, -80, 20);
  labels.standalone.position.x = -120;
  return { undeclaredPops, paddedCases, undersizedPaddingChannels: undersizedPops, neverCulled };
}

/**
 * Three's own `frustumCulled = false` on a Text, a TextGroup and a detached Glyphs, every label off screen. Draw calls
 * are the oracle: an opted-out object draws no pixel there, but its draws must still be submitted.
 */
async function optOutCases(proof: CullingProof, labels: LabelScene): Promise<OptOutReport> {
  place(labels, 600, 0);
  labels.standalone.position.x = 600;
  const baseline = await proof.frame(true);
  if (baseline.calls !== 0) throw new Error(`off-screen labels submitted ${String(baseline.calls)} draws`);
  const submittedFor = async (name: string, object: THREE.Object3D) => {
    object.frustumCulled = false;
    const kept = await proof.frame(true);
    const unculled = await proof.frame(false);
    object.frustumCulled = true;
    const restored = await proof.frame(true);
    if (kept.calls === 0) throw new Error(`${name}: an opted-out object submitted no draw`);
    if (restored.calls !== 0) throw new Error(`${name}: opting back in left ${String(restored.calls)} draws`);
    if (countChanged(kept.bytes, unculled.bytes) !== 0) throw new Error(`${name}: opting out changed pixels`);
    proof.cases.push({
      name: `${name} with frustumCulled = false, off screen`,
      litChannels: countLit(kept.bytes),
      unculledCalls: unculled.calls,
      culledCalls: kept.calls,
      culledDraws: kept.culled,
    });
    return kept.calls;
  };
  // A batched member keeps every draw it shares with the other members, which are drawn with it.
  const memberCalls = await submittedFor('batched member', labels.msdf);
  const standaloneCalls = await submittedFor('standalone text', labels.standalone);
  const groupCalls = await submittedFor('text group', labels.group);
  const [glyphs, decorations] = labels.slug.split();
  decorations?.dispose();
  proof.scene.add(glyphs);
  glyphs.position.x = 900;
  const glyphsCalls = await submittedFor('detached glyphs', glyphs);
  glyphs.dispose();
  place(labels, -80, 20);
  labels.standalone.position.x = -120;
  return { memberCalls, standaloneCalls, groupCalls, glyphsCalls };
}

type BoundedDraw = THREE.Mesh & { boundingSphere?: THREE.Sphere | null };

/** The bound every culled draw reports now, to be given back to it after a change. */
function captureBounds(proof: CullingProof): Map<THREE.Mesh, THREE.Sphere> {
  proof.scene.updateMatrixWorld(true);
  const bounds = new Map<THREE.Mesh, THREE.Sphere>();
  for (const draw of drawsOf(proof.scene) as BoundedDraw[]) {
    if (draw.frustumCulled && draw.boundingSphere != null) bounds.set(draw, draw.boundingSphere.clone());
  }
  return bounds;
}

/**
 * Proves the current state identical with culling on and off, then renders it with every draw that survived the
 * change reporting the bound captured before it. That is the fault a draw makes by keeping its measurement when
 * the change reached its records; where the change must have reached a draw in view, the pixel oracle has to see it.
 */
async function retainedBoundCase(
  proof: CullingProof,
  controls: StaleBoundControl[],
  name: string,
  before: ReadonlyMap<THREE.Mesh, THREE.Sphere>,
  required: boolean,
): Promise<void> {
  await proof.parity(name, 'visible');
  const reference = await proof.frame(false);
  const kept = drawsOf(proof.scene).filter((draw) => before.has(draw));
  for (const draw of kept) {
    Object.defineProperty(draw, 'boundingSphere', { configurable: true, value: before.get(draw) });
  }
  const stale = await proof.frame(true);
  for (const draw of kept) Reflect.deleteProperty(draw, 'boundingSphere');
  const staleChannels = countChanged(reference.bytes, stale.bytes);
  if (required && staleChannels === 0) {
    throw new Error(`${name}: bounds kept from before the change were not detected by the pixel oracle`);
  }
  controls.push({ name, staleChannels, required });
}

/**
 * Changes after which only some draws measure their records again. Rows of narrow labels sit left of the view; the
 * same number of wide glyphs brings a label's ink into it, so a draw that kept its bound across such an edit is
 * culled with its ink on screen. Record buffers are root-wide, so an edit that changes a glyph count moves the
 * records of every later draw, and a reparenting hands draws the runs of their neighbours with no record rewritten.
 */
async function retainedBoundCases(
  proof: CullingProof,
  labels: LabelScene,
  transformMode: 'indexed' | 'direct',
): Promise<StaleBoundControl[]> {
  const controls: StaleBoundControl[] = [];
  const { root, bitmapFont: font } = labels;
  place(labels, 600, 0);
  labels.standalone.position.x = 600;
  const narrow = (count = 24) => 'i'.repeat(count);
  const wide = (count = 24) => 'W'.repeat(count);
  const style = { color: '#ffffff', fontSize: 16 } as const;
  const rows: TextGroup[] = [];
  const members: Text<typeof bitmap>[] = [];
  for (let row = 0; row < 3; row += 1) {
    const group = root.createTextGroup({ batching: 'group' });
    group.position.y = 40 - row * 36;
    for (let column = 0; column < 2; column += 1) {
      const label = root.createText({ font, text: narrow(), style });
      label.position.set(-380 - column * 60, 0, 0);
      group.add(label);
      members.push(label);
    }
    proof.scene.add(group);
    rows.push(group);
  }
  const visible = root.createText({ font, text: 'In view', style });
  visible.position.set(40, -30, 0);
  proof.scene.add(visible);
  const check = (name: string, before: ReadonlyMap<THREE.Mesh, THREE.Sphere>, required = true) =>
    retainedBoundCase(proof, controls, name, before, required);
  const reset = async () => {
    for (const label of members) label.text = narrow();
    await proof.parity('retained bounds: rows narrow and off-screen');
  };
  await reset();

  let before = captureBounds(proof);
  members[2]!.text = wide();
  await check('same-count edit widens a middle label into view', before);

  await reset();
  before = captureBounds(proof);
  members[0]!.text = narrow(40);
  members[4]!.text = wide();
  await check('a longer first label moves later records while one of them is widened', before);

  members[4]!.text = narrow();
  await proof.parity('retained bounds: the moved rows are off-screen again');
  before = captureBounds(proof);
  members[5]!.text = wide();
  await check('a label whose records were moved is then widened', before);

  await reset();
  before = captureBounds(proof);
  members[0]!.text = narrow(8);
  members[1]!.text = narrow(40);
  members[3]!.text = wide();
  await check('length changes that cancel before a label widened in the same publication', before);

  // An edit off screen, then a move with no publication: the bound that moves must be the edited one.
  await reset();
  before = captureBounds(proof);
  members[4]!.text = wide(40);
  members[4]!.position.x = 900;
  await proof.parity('retained bounds: a label edited off-screen');
  members[4]!.position.x = -700;
  await check('a label edited off-screen then enters the view', before);
  members[4]!.position.x = -380;

  // Mount and removal between draws: a row, a standalone label and a second row, created and so published in that
  // order. In indexed mode draws with one material are interchangeable, so when the label joins the row before it
  // that row's run lengthens over the label's records and each later draw takes the run after its own, with no
  // record rewritten. A direct draw belongs to one label, whose bound a move leaves right.
  await reset();
  const rebinds = transformMode === 'indexed';
  const host = root.createTextGroup({ batching: 'group' });
  const tail = root.createTextGroup({ batching: 'group' });
  const far = root.createText({ font, text: narrow(), style });
  const joining = root.createText({ font, text: 'Joining', style });
  const after = root.createText({ font, text: 'After', style });
  host.position.y = 60;
  far.position.x = -380;
  joining.position.set(-60, 24, 0);
  after.position.set(-60, -44, 0);
  host.add(far);
  tail.add(after);
  proof.scene.add(host, joining, tail);
  await proof.parity('retained bounds: a standalone label between two rows');
  before = captureBounds(proof);
  host.add(joining);
  joining.position.y -= host.position.y;
  await check('a label mounted into the row published before it', before, rebinds);
  before = captureBounds(proof);
  proof.scene.add(joining);
  joining.position.y += host.position.y;
  await check('a label removed from its row', before, false);
  before = captureBounds(proof);
  proof.scene.remove(host);
  await check('a row removed before its siblings', before, rebinds);
  before = captureBounds(proof);
  members[5]!.text = wide();
  await check('a label after the removed row is widened', before);
  for (const label of [far, joining, after]) label.dispose();
  tail.removeFromParent();

  // Reorder: the rows and a member change their order in the display list, then a reordered label is edited.
  await reset();
  members[2]!.text = wide();
  before = captureBounds(proof);
  proof.scene.remove(rows[1]!);
  proof.scene.add(rows[1]!);
  await check('a visible row reordered after its siblings', before, false);
  before = captureBounds(proof);
  rows[2]!.remove(members[4]!);
  rows[2]!.add(members[4]!);
  members[4]!.text = wide();
  await check('a member reordered within its row and widened', before);

  // An opted-out row keeps no measurement current; opting back in must bring back the bound of what it draws now.
  await reset();
  before = captureBounds(proof);
  rows[1]!.frustumCulled = false;
  members[3]!.text = wide(30);
  await proof.parity('retained bounds: a row edited while opted out');
  rows[1]!.frustumCulled = true;
  await check('the row opts back in after its edit', before);

  for (const label of [...members, visible]) label.dispose();
  for (const group of rows) group.removeFromParent();
  place(labels, -80, 20);
  labels.standalone.position.x = -120;
  return controls;
}

/** A bound that excludes visible glyphs must fail the pixel oracle. */
async function negativeControl(proof: CullingProof, labels: LabelScene): Promise<boolean> {
  place(labels, -80, 20);
  const reference = await proof.frame(false);
  const wrong = new THREE.Sphere(new THREE.Vector3(10_000, 0, 0), 1);
  const draws = drawsOf(proof.scene).filter((draw) => draw.frustumCulled);
  for (const draw of draws) Object.defineProperty(draw, 'boundingSphere', { configurable: true, value: wrong });
  const broken = await proof.frame(true);
  for (const draw of draws) Reflect.deleteProperty(draw, 'boundingSphere');
  const detected = countChanged(reference.bytes, broken.bytes) !== 0;
  if (!detected) throw new Error('a wrong bound was not detected by the pixel oracle');
  return detected;
}

/** Many labels in rows of ten, a tenth of them on screen: static, moving and editing frames, culling on and off. */
async function measure(
  proof: CullingProof,
  labels: LabelScene,
  count: number,
  samples: number,
): Promise<TimingWorkload[]> {
  const { rows, timed } = timingRows(proof.scene, labels, count);
  await proof.frame(true);
  await proof.frame(false);
  const workloads: TimingWorkload[] = [];
  const updates = {
    static: () => undefined,
    moving: (sample: number) => {
      for (const row of rows) row.position.y += sample % 2 === 0 ? 0.25 : -0.25;
    },
    editing: (sample: number) => {
      timed[(sample * 37) % timed.length]!.text = `Edited ${String(sample)}`;
    },
  } as const;
  for (const [name, update] of Object.entries(updates)) {
    const recorded: TimingSample[] = [];
    for (let sample = 0; sample < samples; sample += 1) {
      for (const enabled of sample % 2 === 0 ? [false, true] : [true, false]) {
        update(sample);
        recorded.push(await timedFrame(proof, enabled));
      }
    }
    workloads.push({ name, labels: count, onScreenLabels: Math.ceil(rows.length / 10) * 10, samples: recorded });
  }
  for (const label of timed) label.dispose();
  for (const row of rows) row.removeFromParent();
  return workloads;
}

function timingRows(scene: THREE.Scene, labels: LabelScene, count: number) {
  const rows: THREE.Object3D[] = [];
  const timed: Text<typeof bitmap>[] = [];
  for (let index = 0; index < count; index += 10) {
    const row = labels.root.createTextGroup({ batching: 'group' });
    const rowIndex = index / 10;
    row.position.set(rowIndex % 10 === 0 ? -120 : 400 + (rowIndex % 7) * 300, (rowIndex % 8) * 14 - 56, 0);
    rows.push(row);
    scene.add(row);
    for (let column = 0; column < 10 && index + column < count; column += 1) {
      const label = labels.root.createText({
        font: labels.bitmapFont,
        text: `Label ${String(index + column)}`,
        style: { fontSize: 12 },
      });
      label.position.x = column * 24;
      row.add(label);
      timed.push(label);
    }
  }
  return { rows, timed };
}

async function timedFrame(proof: CullingProof, enabled: boolean): Promise<TimingSample> {
  const { renderer, scene, camera, target } = proof;
  proof.culling = enabled;
  const started = performance.now();
  scene.updateMatrixWorld();
  const published = performance.now();
  renderer.setRenderTarget(target);
  renderer.info.reset();
  renderer.render(scene, camera);
  const rendered = performance.now();
  const calls = renderer.info.render.drawCalls;
  const gpuMs = (await renderer.resolveTimestampsAsync(THREE.TimestampQuery.RENDER)) ?? null;
  return { culling: enabled, publishMs: published - started, renderMs: rendered - published, gpuMs, calls };
}

async function fixture(
  url: string,
  artifacts: readonly {
    readonly fontFixture: string;
    readonly compressed: { readonly bytes: number; readonly sha256: string };
    readonly uncompressed: { readonly bytes: number; readonly sha256: string };
  }[],
  label: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const manifest = artifacts.find((artifact) => artifact.fontFixture === 'inter');
  if (manifest === undefined) throw new Error(`${label} Inter fixture manifest is missing`);
  return fetchAuthenticatedGzipAsset(url, manifest, `${label} font fixture`);
}

function drawsOf(scene: THREE.Scene): THREE.Mesh[] {
  const draws: THREE.Mesh[] = [];
  scene.traverse((object) => {
    if (object instanceof THREE.Mesh && object.userData.pmndrsGlyphPrimitiveKind !== undefined) draws.push(object);
  });
  return draws;
}
