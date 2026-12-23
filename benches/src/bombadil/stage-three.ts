import { glyph } from '@pmndrs/glyph';
import { defineThreeConfig } from '@pmndrs/glyph/three';
import * as THREE from 'three/webgpu';

import type { Backend } from './contract';
import { attempt, isFlat, publish, type GlyphText, type StageRenderer } from './stage';

/**
 * `shapes` calls `glyph.shape()` before each render, as the README's quick start does. Without it the render publishes
 * by itself, which Glyph also supports.
 */
export async function createThreeRenderer(
  canvas: HTMLCanvasElement,
  backend: Backend,
  shapes: boolean,
): Promise<StageRenderer> {
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: false, forceWebGL: backend === 'webgl2' });
  renderer.setPixelRatio(1);
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  await renderer.init();
  const target = new THREE.RenderTarget(16, 16, {
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    depthBuffer: false,
  });
  target.texture.colorSpace = THREE.NoColorSpace;
  renderer.setRenderTarget(target);
  renderer.setClearColor(0x000000, 1);
  const camera = new THREE.OrthographicCamera(0, 1, 0, -1, 0.1, 10);
  camera.position.z = 1;
  let [width, height] = [16, 16];

  return {
    get width() {
      return width;
    },
    get height() {
      return height;
    },
    resize(nextWidth, nextHeight) {
      [width, height] = [nextWidth, nextHeight];
      renderer.setSize(width, height, false);
      target.setSize(width, height);
      camera.right = width;
      camera.bottom = -height;
      camera.updateProjectionMatrix();
    },
    createStage(name) {
      const handle = glyph.handle(name, defineThreeConfig());
      const scene = new THREE.Scene();
      let texts = 0;
      const own = new Set<{ dispose(): void }>();
      return {
        add(properties, x, y) {
          const root = isFlat() ? glyph.handle(`${name} text ${String((texts += 1))}`, defineThreeConfig()) : handle;
          if (root !== handle) own.add(root);
          const text = root.createText(properties);
          text.position.set(x, -y, 0);
          // Each root numbers its draws from the renderOrder of its text, so roots that overlap need ranges of their own.
          if (root !== handle) text.renderOrder = texts * 1000;
          scene.add(text);
          return {
            object: text as GlyphText,
            update: (update) => text.set(update),
            place: (left, top) => void text.position.set(left, -top, 0),
            onLayout: (callback) => void (text.onLayout = callback),
            dispose() {
              text.removeFromParent();
              text.dispose();
              if (own.delete(root)) root.dispose();
            },
          };
        },
        draw(scrollY) {
          const errors: unknown[] = [];
          camera.position.y = -scrollY;
          if (shapes) publish(errors);
          attempt(errors, () => renderer.render(scene, camera));
          return errors;
        },
        dispose() {
          for (const root of own) root.dispose();
          own.clear();
          handle.dispose();
        },
      };
    },
    async read() {
      const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height);
      const bytes = new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength);
      return backend === 'webgl2' ? topRowFirst(bytes, width * 4) : bytes;
    },
  };
}

function topRowFirst(bytes: Uint8Array, row: number): Uint8Array {
  const flipped = new Uint8Array(bytes.length);
  for (let from = 0; from < bytes.length; from += row)
    flipped.set(bytes.subarray(from, from + row), bytes.length - row - from);
  return flipped;
}
