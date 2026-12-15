import { DirectionalLight, Material3D, Mesh3D, TorusKnotGeometry, View3D } from '@pixi/3d';
import { bitmap, glyph, msdf, slug } from '@pmndrs/glyph';
import { Pixi3DConfig } from '@pmndrs/glyph/pixi3d';
import { Application } from 'pixi.js';
import fontUrl from '../assets/inter-latin.font.glb?url';
import './style.css';

const canvas = document.querySelector('canvas')!;
const specimen = document.querySelector<HTMLElement>('.specimen')!;
const status = document.querySelector<HTMLElement>('#status')!;
const message = document.querySelector<HTMLInputElement>('#message')!;
const size = document.querySelector<HTMLInputElement>('#size')!;
const sizeValue = document.querySelector<HTMLOutputElement>('#size-value')!;
const color = document.querySelector<HTMLInputElement>('#color')!;
const raster = document.querySelector<HTMLSelectElement>('#raster')!;

/** `?backend=webgl` draws through WebGL2; the default is WebGPU. */
const backend = new URLSearchParams(location.search).get('backend') === 'webgl' ? 'webgl' : 'webgpu';
for (const link of document.querySelectorAll<HTMLAnchorElement>('[data-backend]'))
  link.toggleAttribute('aria-current', link.dataset.backend === backend);

const ctrl = new AbortController();
export const ready = start(ctrl.signal);
ready.catch((error: unknown) => {
  ctrl.abort();
  status.textContent = error instanceof Error ? error.message : String(error);
});
window.addEventListener('pagehide', () => ctrl.abort(), { once: true });

async function start(signal: AbortSignal) {
  const app = new Application();
  await app.init({
    canvas,
    resizeTo: specimen,
    resolution: window.devicePixelRatio,
    autoDensity: true,
    preference: backend,
    antialias: true,
    background: '#1b2040',
  });
  signal.addEventListener('abort', () => app.destroy());

  // A lit scene: a hemisphere fill, a sun, and a torus knot behind the text.
  const view = new View3D({
    autoResize: true,
    toneMapping: 'aces',
    environment: { skyColor: 0xbfc8ff, groundColor: 0x2a2440, intensity: 0.8 },
  });
  app.stage.addChild(view);
  const sun = new DirectionalLight({ color: 0xfff2dc, intensity: 3, position: { x: 2, y: 3, z: 4 } });
  sun.lookAt({ x: 0, y: 0, z: 0 });
  const knot = new Mesh3D({
    geometry: new TorusKnotGeometry({ radius: 1.1, tube: 0.32 }),
    material: new Material3D({ baseColor: 0x6574d4, roughness: 0.35, metallic: 0.1 }),
    position: { x: 0, y: 0, z: -2.6 },
  });
  view.root.addChild(sun, knot);

  const fonts = {
    bitmap: glyph.fontFace(fontUrl, { format: bitmap({ strikes: [32] }) }),
    msdf: glyph.fontFace(fontUrl, { format: msdf }),
    slug: glyph.fontFace(fontUrl, { format: slug }),
  };
  signal.addEventListener('abort', () => {
    for (const font of Object.values(fonts)) font.dispose();
  });
  function selectedFont() {
    switch (raster.value) {
      case 'bitmap':
        return fonts.bitmap;
      case 'slug':
        return fonts.slug;
      default:
        return fonts.msdf;
    }
  }

  await glyph.init();
  const handle = glyph.handle('hello:pixi3d', Pixi3DConfig);
  signal.addEventListener('abort', () => handle.dispose());
  await Promise.all(Object.values(fonts).map((font) => font.load()));

  // The text is a Container3D lit by the scene like any other node. Its anchor centres the paragraph on its origin.
  const text = handle.createText({
    font: selectedFont(),
    text: message.value,
    style: { fontSize: Number(size.value), color: color.value },
    layout: { align: 'center' },
    constraints: { anchor: { x: 'center', y: 'middle' }, width: { mode: 'at-most', size: 6 } },
  });
  view.root.addChild(text);

  function update(): void {
    sizeValue.value = Number(size.value).toFixed(2);
    text.update({
      font: selectedFont(),
      text: message.value,
      style: { fontSize: Number(size.value), color: color.value },
    });
    status.textContent = `${raster.value.toUpperCase()} · ${String(text.measure().glyphCount)} glyphs · ${app.renderer.name}`;
  }
  const form = document.querySelector('form')!;
  form.addEventListener('input', update, { signal });

  /** Poses the scene at a time in seconds: the camera sways around the text and the knot turns behind it. */
  function setTime(seconds: number): void {
    view.camera.position.set(Math.sin(seconds * 0.5) * 1.6, 0.6 + Math.sin(seconds * 0.35) * 0.5, 5);
    view.camera.lookAt({ x: 0, y: 0, z: 0 });
    knot.rotation.set(seconds * 0.2, seconds * 0.3, 0);
  }

  let seconds = 0;
  setTime(seconds);
  app.ticker.add((ticker) => {
    seconds += ticker.deltaMS / 1000;
    setTime(seconds);
  });
  update();

  return { app, view, text, fonts, setTime, update };
}
