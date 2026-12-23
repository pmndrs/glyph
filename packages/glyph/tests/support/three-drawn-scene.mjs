// Fonts, a Three scene without a GPU, and the glyphs a frame would draw.
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';

import { glyph } from '@pmndrs/glyph';
import { ThreeConfig } from '@pmndrs/glyph/three';
import * as THREE from 'three/webgpu';

export async function face(file, format) {
  const bytes = await readFile(new URL(`../../../../benches/fixtures/rendering/${file}`, import.meta.url));
  await glyph.init();
  const loaded = glyph.fontFace(new Blob([file.endsWith('.gz') ? gunzipSync(bytes) : bytes]), { format });
  await loaded.load();
  return loaded;
}

let scenes = 0;

export function createScene() {
  const handle = glyph.handle(`three:drawn-scene:${String((scenes += 1))}`, ThreeConfig);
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
    meshes() {
      const meshes = [];
      scene.traverseVisible((object) => object.isMesh && meshes.push(object));
      return meshes;
    },
    drawnGlyphs() {
      return this.meshes().reduce((glyphs, mesh) => glyphs + mesh.geometry.instanceCount, 0);
    },
    dispose: () => handle.dispose(),
  };
}
