import { Container3D, FlatMaterial, View3D } from '@pixi/3d';
import { glyph } from '@pmndrs/glyph';
import { definePixi3DConfig, Pixi3DTextMaterial } from '@pmndrs/glyph/pixi3d';
import { Application } from 'pixi.js';

import type { Backend } from './contract';
import { exemptHostPool, exemptHostUploads } from './instrument';
import { attempt, publish, type GlyphText, type StageRenderer } from './stage';

export async function createPixi3DRenderer(canvas: HTMLCanvasElement, backend: Backend): Promise<StageRenderer> {
  const preference = backend === 'webgl2' ? 'webgl' : 'webgpu';
  const app = new Application();
  let [width, height] = [16, 16];
  await app.init({
    canvas,
    width,
    height,
    preference,
    antialias: false,
    resolution: 1,
    autoStart: false,
    background: 0x000000,
    preserveDrawingBuffer: true,
  });
  if (app.renderer.name !== preference) throw new Error(`PixiJS chose ${app.renderer.name}, not ${preference}`);
  const view = new View3D({ width, height, background: 0x000000, toneMapping: 'none' });
  app.stage.addChild(view);
  const unlit = new Pixi3DTextMaterial({
    create: ({ bits }) => new FlatMaterial({ alphaMode: 'blend', doubleSided: true, fog: false, extraBits: bits }),
  });
  // PixiJS 3D writes its camera, its globals and the lists of its own culling again in every frame.
  exemptHostUploads(({ usage, label }) => (usage & GPUBufferUsage.UNIFORM) !== 0 || label.startsWith('survivor'));
  // Its geometry atlas opens another page for a larger scene and reuses it from then on.
  exemptHostPool(({ label }) => label.startsWith('GeometryAtlas'));
  const pages = new Set<Container3D>();

  return {
    get width() {
      return width;
    },
    get height() {
      return height;
    },
    resize(nextWidth, nextHeight) {
      [width, height] = [nextWidth, nextHeight];
      app.renderer.resize(width, height);
      view.setSize(width, height);
    },
    createStage(name) {
      const handle = glyph.handle(name, definePixi3DConfig());
      const page = new Container3D();
      pages.add(page);
      view.root.addChild(page);
      return {
        add(properties, x, y) {
          const text = handle.createText({ ...properties, material: unlit });
          text.position.set(x, -y, 0);
          page.addChild(text);
          return {
            object: text as unknown as GlyphText,
            update: (update) => text.update(update),
            place: (left, top) => void text.position.set(left, -top, 0),
            dispose() {
              text.removeFromParent();
              text.dispose();
            },
          };
        },
        draw(scrollY) {
          const errors: unknown[] = [];
          for (const other of pages) other.visible = other === page;
          view.camera.useOrthographic(width / 2, 0.1, 10);
          view.camera.position.set(width / 2, -height / 2 - scrollY, 1);
          // Published here rather than by the render, so a failure reaches the page instead of the window.
          publish(errors);
          attempt(errors, () => app.render());
          return errors;
        },
        dispose() {
          handle.dispose();
          pages.delete(page);
          page.destroy({ children: true });
        },
      };
    },
    async read() {
      const surface = new OffscreenCanvas(width, height);
      const context = surface.getContext('2d', { colorSpace: 'srgb', willReadFrequently: true })!;
      context.drawImage(app.canvas, 0, 0);
      return new Uint8Array(context.getImageData(0, 0, width, height).data.buffer);
    },
  };
}
