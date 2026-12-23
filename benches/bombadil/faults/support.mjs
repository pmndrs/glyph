// What the reduced fault tests share: fonts, a Three scene without a GPU, and the glyphs a frame would draw.
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';

import { glyph } from '@pmndrs/glyph';
import { ThreeConfig } from '@pmndrs/glyph/three';
import * as THREE from 'three/webgpu';

export async function face(file, format) {
  // A branch may keep a font gzipped or not.
  const read = (name) => readFile(new URL(`../../fixtures/rendering/${name}`, import.meta.url));
  const bytes = await read(file).catch(() => read(file.endsWith('.gz') ? file.slice(0, -3) : `${file}.gz`));
  await glyph.init();
  const loaded = glyph.fontFace(new Blob([bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes]), {
    format,
  });
  await loaded.load();
  return loaded;
}

let scenes = 0;

export function createScene() {
  const handle = glyph.handle(`fault ${String((scenes += 1))}`, ThreeConfig);
  const scene = new THREE.Scene();
  return {
    add(properties) {
      const text = handle.createText(properties);
      scene.add(text);
      return text;
    },
    /** What `renderer.render()` does to a scene. */
    render() {
      scene.updateMatrixWorld();
      scene.onBeforeRender();
      scene.onAfterRender();
    },
    drawnGlyphs() {
      let glyphs = 0;
      scene.traverseVisible((object) => object.isMesh && (glyphs += object.geometry.instanceCount));
      return glyphs;
    },
    dispose: () => handle.dispose(),
  };
}
