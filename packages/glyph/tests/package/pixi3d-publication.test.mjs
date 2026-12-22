// PixiJS 3D text is published without the caller's `glyph.shape()`: by the next render of a PixiJS renderer, through
// the system this entry registers with PixiJS, and otherwise at the end of the task that changed it.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { Mesh3D } from '@pixi/3d';
import { bitmap, glyph } from '@pmndrs/glyph';
import { definePixi3DConfig, Pixi3DTextMaterial } from '@pmndrs/glyph/pixi3d';
import { WebGLRenderer } from 'pixi.js';

const fontFixture = new URL('../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb', import.meta.url);
const shaperWasm = new URL('../../dist/text-shaper.wasm', import.meta.url);

const meshes = (text) => text.children.filter((child) => child instanceof Mesh3D);
/** Resolves after every microtask queued before it, which is where a task's end-of-task publication runs. */
const endOfTask = () => Promise.resolve();

/**
 * A renderer holding the system this entry registered with PixiJS for its backend. `renderer.init()` adds every
 * registered system and needs a graphics context, which node has not; this adds the one through the same call. The
 * publication system reads the renderer's resolution, which PixiJS keeps on its view system; node cannot create that
 * system's canvas, so a view of resolution 1 stands in for it.
 */
function rendererOf(Renderer) {
  const renderer = new Renderer();
  const registered = renderer.config.systems.find(({ name }) => name === 'glyphText');
  assert.ok(registered !== undefined, `${renderer.name} renderers are given the Glyph publication system`);
  renderer._addSystem(registered.value, registered.name);
  renderer.view = { resolution: 1 };
  return renderer;
}

async function scene(t, name) {
  await glyph.init({ wasm: await readFile(shaperWasm) });
  const handle = glyph.handle(name, definePixi3DConfig());
  const font = glyph.fontFace(new Blob([await readFile(fontFixture)], { type: 'model/gltf-binary' }), {
    format: bitmap({ strikes: [16] }),
  });
  await font.load();
  t.after(() => {
    handle.dispose();
    font.dispose();
  });
  return { handle, font };
}

test('a failure of an automatic publication is reported uncaught, once, and later text still publishes', async (t) => {
  const { handle, font } = await scene(t, 'pixi3d:publication:failure');
  const reported = [];
  globalThis.reportError = (error) => void reported.push(error);
  t.after(() => {
    delete globalThis.reportError;
  });
  let reject = true;
  const material = new Pixi3DTextMaterial({
    create: ({ createDefaultMaterial }) => {
      if (reject) throw new Error('intentional material rejection');
      return createDefaultMaterial();
    },
  });
  const renderer = rendererOf(WebGLRenderer);
  const text = handle.createText({ font, text: 'Ag', material });
  assert.doesNotThrow(() => renderer.runners.prerender.emit(), 'a render is not ended by a text it cannot draw');
  assert.equal(reported.length, 1);
  assert.match(reported[0].message, /intentional material rejection/);
  renderer.runners.prerender.emit();
  await endOfTask();
  assert.equal(reported.length, 1, 'a standing failure is reported once');

  reject = false;
  text.text = 'Wy';
  renderer.runners.prerender.emit();
  assert.equal(meshes(text).length > 0, true, 'new input is a new chance');
  assert.equal(reported.length, 1);
  text.dispose();
});

test("a snapped text's materials snap on the grid of the renderer about to render", async (t) => {
  const { handle, font } = await scene(t, 'pixi3d:publication:pixel-ratio');
  const renderer = rendererOf(WebGLRenderer);
  const text = handle.createText({ font, text: 'Ag', pixelSnapping: true });
  const plain = handle.createText({ font, text: 'Ag' });
  t.after(() => {
    text.dispose();
    plain.dispose();
    renderer.view.resolution = 1;
    renderer.runners.prerender.emit();
  });
  const ratios = (target) => meshes(target).map((mesh) => mesh.material.data.glyphPixelRatio);
  renderer.view.resolution = 2;
  renderer.runners.prerender.emit();
  assert.deepEqual(ratios(text), [2]);
  assert.deepEqual(ratios(plain), [undefined], 'an unsnapped material has no pixel ratio');
  renderer.view.resolution = 1.5;
  renderer.runners.prerender.emit();
  assert.deepEqual(ratios(text), [1.5]);
});
