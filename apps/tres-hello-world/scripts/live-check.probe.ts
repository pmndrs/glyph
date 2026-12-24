export {};

const { helloWorld } = await import('/src/inspect.ts');
const { Text, TextGroup } = await import('@pmndrs/glyph/three');

// The greeting draws ten Latin glyphs plus one icon from a second font, and the label group adds fourteen Slug
// glyphs. TextGroup's default `auto` batching owns a separate draw boundary, including for a Slug greeting.
for (const [format, centerOffset] of [
  ['msdf', 0],
  ['bitmap', -128],
  ['slug', 128],
] as const) {
  await waitFor(() => helloWorld.scene?.getObjectByName('format-labels'), 'the format buttons never mounted');
  const canvas = document.querySelector('canvas')!;
  const bounds = canvas.getBoundingClientRect();
  for (const [Constructor, type] of [
    [PointerEvent, 'pointermove'],
    [PointerEvent, 'pointerdown'],
    [PointerEvent, 'pointerup'],
    [MouseEvent, 'click'],
  ] as const) {
    canvas.dispatchEvent(
      new Constructor(type, {
        bubbles: true,
        clientX: bounds.left + bounds.width / 2 + centerOffset,
        clientY: bounds.top + 48,
        ...(Constructor === PointerEvent && { pointerId: 1, pointerType: 'mouse' }),
      }),
    );
  }
  const counts = await waitForFormat(format);
  const ink = drawnPixels(format);
  console.log(
    `${format}: ${String(counts.records)} records in ${String(counts.draws)} draws, ${ink.join(',')} pixels on ${backend()}`,
  );
}

// The backdrop is plain Three geometry without glyph run metadata, so it never counts toward the draws above.
await waitFor(() => helloWorld.scene?.getObjectByName('backdrop'), 'the backdrop group never mounted');

console.log('tres-hello-world-live-ok');

/** How many pixels two frames differ in by more than a rounding step. */
function changed(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let count = 0;
  for (let at = 0; at < a.length; at += 4)
    if (Math.abs(a[at]! - b[at]!) + Math.abs(a[at + 1]! - b[at + 1]!) + Math.abs(a[at + 2]! - b[at + 2]!) > 6) count++;
  return count;
}

/**
 * The pixels each glyph draw puts on the canvas: one frame with it and one without, rendered and copied in one task so
 * nothing else in the scene moves between them.
 */
function drawnPixels(format: string): readonly number[] {
  const { scene, renderer } = helloWorld;
  const camera = scene?.getObjectByProperty('isPerspectiveCamera', true);
  if (scene === undefined || renderer === undefined || camera === undefined) throw new Error('No scene to draw');
  const source = renderer.domElement;
  const surface = new OffscreenCanvas(source.width, source.height);
  const context = surface.getContext('2d', { willReadFrequently: true })!;
  const frame = (): Uint8ClampedArray => {
    renderer.render(scene, camera as import('three/webgpu').Camera);
    context.clearRect(0, 0, surface.width, surface.height);
    context.drawImage(source, 0, 0);
    return context.getImageData(0, 0, surface.width, surface.height).data;
  };
  const draws: import('three/webgpu').Object3D[] = [];
  scene.traverse((object) => {
    if (object.userData.pmndrsGlyphRunStart !== undefined && object.visible) draws.push(object);
  });
  const shown = frame();
  if (changed(shown, frame()) !== 0) throw new Error(`${format}: two frames of one scene differ`);
  return draws.map((draw) => {
    draw.visible = false;
    const pixels = changed(shown, frame());
    draw.visible = true;
    if (pixels < 100) throw new Error(`${format}: a glyph draw put ${String(pixels)} pixels on the canvas`);
    return pixels;
  });
}

function backend(): string {
  const active = helloWorld.renderer!.backend as { isWebGPUBackend?: boolean };
  return active.isWebGPUBackend === true ? 'webgpu' : 'webgl2';
}

async function waitForFormat(format: string): Promise<{ readonly draws: number; readonly records: number }> {
  let last = '';
  for (let frame = 0; frame < 900; frame += 1) {
    const scene = helloWorld.scene;
    const hello = helloWorld.hello();
    const labels = scene?.getObjectByName('format-labels');
    const drawRoot = scene?.children.find((child) => child.name.startsWith('@pmndrs/glyph:'));
    const counts = drawCounts(drawRoot);
    const commit = hello?.commitState();
    const labelCommits =
      labels instanceof TextGroup &&
      labels.children.every((child) => child instanceof Text && child.commitState().status === 'committed');
    last =
      `format=${helloWorld.format()} scene=${String(scene !== undefined)} hello=${hello?.name ?? 'none'} ` +
      `commit=${JSON.stringify(commit)} drawRoot=${String(drawRoot !== undefined)} ` +
      `labels=${String(labels instanceof TextGroup)} labelCount=${String(labels instanceof TextGroup ? labels.textCount : 0)} ` +
      `labelCommits=${String(labelCommits)} draws=${String(counts.draws)} records=${String(counts.records)} ` +
      `partitions=${counts.partitions.join(',')}`;
    if (
      helloWorld.format() === format &&
      hello?.name === `font-${format}` &&
      commit?.status === 'committed' &&
      labels instanceof TextGroup &&
      labels.textCount === 3 &&
      labelCommits &&
      counts.draws === 3 &&
      counts.records === 25 &&
      counts.partitions.join(',') === '1,10,14'
    ) {
      return counts;
    }
    await nextFrame();
  }
  throw new Error(`Tres helloWorld did not settle the ${format} raster format (${last})`);
}

async function waitFor<Value>(read: () => Value | undefined, message: string): Promise<Value> {
  for (let frame = 0; frame < 600; frame += 1) {
    const value = read();
    if (value !== undefined) return value;
    await nextFrame();
  }
  throw new Error(message);
}

function drawCounts(root: import('three/webgpu').Object3D | undefined): {
  readonly draws: number;
  readonly records: number;
  readonly partitions: readonly number[];
} {
  let draws = 0;
  let records = 0;
  const partitions: number[] = [];
  root?.traverse((object) => {
    if (object.userData.pmndrsGlyphRunStart === undefined || !('geometry' in object)) return;
    const geometry = object.geometry;
    if (typeof geometry !== 'object' || geometry === null || !('instanceCount' in geometry)) return;
    const instanceCount = geometry.instanceCount;
    if (typeof instanceCount !== 'number') return;
    draws += 1;
    records += instanceCount;
    partitions.push(instanceCount);
  });
  return { draws, records, partitions: partitions.toSorted((left, right) => left - right) };
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}
