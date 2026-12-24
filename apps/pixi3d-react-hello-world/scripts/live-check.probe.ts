import { Mesh3D } from '@pixi/3d';
import { helloWorld } from '/src/inspect.ts';

/** Bounds each wait in time: headless frames run faster than a display's. */
const deadline = performance.now() + 60_000;
const { app, view, text } = await mounted();
const backend = new URLSearchParams(location.search).get('backend') === 'webgl' ? 'webgl' : 'webgpu';
if (app.renderer.name !== backend) throw new Error(`PixiJS chose ${app.renderer.name}, not ${backend}`);

// Frames are drawn here, one per check. The stopped ticker holds the pose set here.
app.ticker.stop();
view.camera.position.set(0, 0.6, 5);
view.camera.lookAt({ x: 0, y: 0, z: 0 });

const message = document.querySelector<HTMLInputElement>('#message')!;
const raster = document.querySelector<HTMLSelectElement>('#raster')!;
const surface = new OffscreenCanvas(app.canvas.width, app.canvas.height);
const context = surface.getContext('2d', { colorSpace: 'srgb', willReadFrequently: true })!;

/** Renders one frame and copies it in the same task, before the browser presents it. */
function frame(): Uint8ClampedArray {
  app.render();
  context.clearRect(0, 0, surface.width, surface.height);
  context.drawImage(app.canvas, 0, 0);
  return context.getImageData(0, 0, surface.width, surface.height).data;
}

interface Bounds {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}
/** The text's ink box projected to canvas pixels, padded for antialiasing. */
function inkBounds(pad = 4): Bounds {
  const box = text.computeBoundingBox();
  const xs: number[] = [];
  const ys: number[] = [];
  for (const x of [box.min.x, box.max.x])
    for (const y of [box.min.y, box.max.y]) {
      const point = view.worldToScreen(text.toGlobal({ x, y, z: 0 }));
      if (point === null) throw new Error('The text is behind the camera');
      xs.push(point.x * app.renderer.resolution);
      ys.push(point.y * app.renderer.resolution);
    }
  return {
    left: Math.max(0, Math.floor(Math.min(...xs)) - pad),
    top: Math.max(0, Math.floor(Math.min(...ys)) - pad),
    right: Math.min(surface.width, Math.ceil(Math.max(...xs)) + pad),
    bottom: Math.min(surface.height, Math.ceil(Math.max(...ys)) + pad),
  };
}

/** Pixels whose colour moved by more than a rounding step, inside and outside a box. */
function differing(a: Uint8ClampedArray, b: Uint8ClampedArray, bounds: Bounds) {
  let inside = 0;
  let outside = 0;
  for (let y = 0; y < surface.height; y++)
    for (let x = 0; x < surface.width; x++) {
      const at = (y * surface.width + x) * 4;
      const delta = Math.abs(a[at]! - b[at]!) + Math.abs(a[at + 1]! - b[at + 1]!) + Math.abs(a[at + 2]! - b[at + 2]!);
      if (delta <= 6) continue;
      if (x >= bounds.left && x < bounds.right && y >= bounds.top && y < bounds.bottom) inside++;
      else outside++;
    }
  return { inside, outside };
}

/** The mesh draws the text owns once its last change is published. */
function draws(): number {
  let count = 0;
  text.traverse((node) => {
    if (node instanceof Mesh3D) count++;
  });
  return count;
}

/** The scene's objects, once React has mounted the text: its font has loaded by then. */
async function mounted() {
  while (performance.now() < deadline) {
    const scene = { ...helloWorld };
    if (scene.app !== null && scene.view !== null && scene.text !== null)
      return { app: scene.app, view: scene.view, text: scene.text };
    await nextFrame();
  }
  throw new Error('The scene never mounted its text');
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

/** Sets both controls through React's change events, then waits for the commit that shows them on the same text. */
async function show(format: string, content: string): Promise<void> {
  change(message, HTMLInputElement.prototype, 'input', content);
  change(raster, HTMLSelectElement.prototype, 'change', format);
  while (performance.now() < deadline) {
    if (helloWorld.text !== null && helloWorld.text !== text) throw new Error('An edit replaced the retained text');
    // The holder takes the raster as its label; it is hidden while the text waits for another font.
    if (text.parent?.label === format && text.parent.visible && text.text === content) {
      // A format declared with options, as Bitmap's strikes are, wraps its raster.
      const declared = text.font.format;
      const drawn = 'raster' in declared ? declared.raster.id : declared.id;
      if (drawn !== `pmndrs.${format}`) throw new Error(`The text draws ${drawn}, not ${format}`);
      return;
    }
    await nextFrame();
  }
  throw new Error(`The text never showed ${format} ${JSON.stringify(content)}`);
}

/** React tracks a control's value on the element, so the prototype's setter makes the event read as a person's. */
function change(control: HTMLElement, prototype: object, event: string, value: string): void {
  Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(control, value);
  control.dispatchEvent(new Event(event, { bubbles: true }));
}

/** Draws the text, then the scene without it, and requires the text to have changed only the pixels of its box. */
function verifyDrawn(label: string, expectedGlyphs: number): Uint8ClampedArray {
  const glyphCount = text.measure().glyphCount;
  if (glyphCount !== expectedGlyphs)
    throw new Error(`${label}: ${String(glyphCount)} glyphs, not ${String(expectedGlyphs)}`);
  if (text.glyphs().glyphIds.length !== expectedGlyphs) throw new Error(`${label}: glyph inspection disagrees`);
  const shown = frame();
  const drawCount = draws();
  if (drawCount !== 1) throw new Error(`${label}: ${String(drawCount)} draws, not one`);
  const bounds = inkBounds();
  text.visible = false;
  const background = frame();
  text.visible = true;
  const { inside, outside } = differing(shown, background, bounds);
  const area = (bounds.right - bounds.left) * (bounds.bottom - bounds.top);
  if (inside < area * 0.05) throw new Error(`${label}: only ${String(inside)} of ${String(area)} pixels drawn`);
  if (outside !== 0) throw new Error(`${label}: ${String(outside)} pixels changed outside the text's box`);
  report.push({ label, glyphCount, draws: drawCount, inkPixels: inside, boxPixels: area });
  return shown;
}

const report: { label: string; glyphCount: number; draws: number; inkPixels: number; boxPixels: number }[] = [];
const greeting = 'Hello, PixiJS React';
const edited = 'Edited in React';
for (const format of ['bitmap', 'msdf', 'slug']) {
  await show(format, greeting);
  const before = verifyDrawn(`${format} greeting`, greeting.length);
  await show(format, edited);
  const after = verifyDrawn(`${format} edit`, edited.length);
  if (differing(before, after, inkBounds()).inside === 0) throw new Error(`${format}: editing changed no pixels`);
}
console.log(`pixi3d-react-hello-world-live-ok ${backend}`, JSON.stringify(report));
export {};
