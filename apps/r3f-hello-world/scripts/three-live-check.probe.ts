export {};

const { inspectThreeExample } = await import('/src/three-example.ts');

// Three greetings of ten Latin glyphs and an icon, each in two draws, and the button labels' fourteen glyphs in one:
// the same plan as the R3F twin. A greeting that is not visible keeps its glyphs planned.
const EXPECTED = { draws: 7, records: 47 } as const;

for (const [format, centerOffset] of [
  ['msdf', 0],
  ['bitmap', -128],
  ['slug', 128],
] as const) {
  const state = await waitFor(inspectThreeExample, 'imperative Three example did not finish mounting');
  const canvas = state.renderer.domElement;
  if (!canvas.isConnected) throw new Error('imperative Three canvas is detached');
  const bounds = canvas.getBoundingClientRect();
  for (const type of ['pointerdown', 'pointerup'] as const) {
    canvas.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        clientX: bounds.left + bounds.width / 2 + centerOffset,
        clientY: bounds.top + 48,
        pointerId: 1,
        pointerType: 'mouse',
      }),
    );
  }
  let last = '';
  await waitFor(
    () => {
      const now = inspectThreeExample();
      if (now === undefined) return undefined;
      const counts = drawCounts(now.scene.children.find((child) => child.name.startsWith('@pmndrs/glyph:')));
      const visible = Object.entries(now.texts).flatMap(([name, text]) => (text.visible ? [name] : []));
      const { status } = now.texts[format].commitState();
      last = `format=${now.format} visible=${visible.join()} commit=${status} ${JSON.stringify(counts)}`;
      const settled =
        now.format === format &&
        visible.join() === format &&
        status === 'committed' &&
        counts.draws === EXPECTED.draws &&
        counts.records === EXPECTED.records;
      return settled ? true : undefined;
    },
    () => `imperative Three example did not settle ${format} (${last})`,
  );
}

console.log('three-hello-world-live-ok');

async function waitFor<Value>(read: () => Value | undefined, message: string | (() => string)): Promise<Value> {
  for (let frame = 0; frame < 600; frame += 1) {
    const value = read();
    if (value !== undefined) return value;
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
  throw new Error(typeof message === 'string' ? message : message());
}

function drawCounts(root: import('three/webgpu').Object3D | undefined): { draws: number; records: number } {
  let draws = 0;
  let records = 0;
  root?.traverse((object) => {
    if (object.userData.pmndrsGlyphRunStart === undefined || !('geometry' in object)) return;
    const geometry = object.geometry;
    if (typeof geometry !== 'object' || geometry === null || !('instanceCount' in geometry)) return;
    if (typeof geometry.instanceCount !== 'number') return;
    draws += 1;
    records += geometry.instanceCount;
  });
  return { draws, records };
}
