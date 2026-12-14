// PixiJS 3D text is published without the caller's `glyph.shape()`: by the next render of a PixiJS renderer, through
// the system this entry registers with PixiJS, and otherwise at the end of the task that changed it.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { Mesh3D } from '@pixi/3d';
import { bitmap, glyph } from '@pmndrs/glyph';
import { definePixi3DConfig, Pixi3DTextMaterial } from '@pmndrs/glyph/pixi3d';
import { WebGLRenderer, WebGPURenderer } from 'pixi.js';

const fontFixture = new URL('../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb', import.meta.url);
const shaperWasm = new URL('../../dist/text-shaper.wasm', import.meta.url);

const meshes = (text) => text.children.filter((child) => child instanceof Mesh3D);
/** Resolves after every microtask queued before it, which is where a task's end-of-task publication runs. */
const endOfTask = () => Promise.resolve();

/**
 * A renderer holding the system this entry registered with PixiJS for its backend. `renderer.init()` adds every
 * registered system and needs a graphics context, which node has not; this adds the one through the same call.
 */
function rendererOf(Renderer) {
  const renderer = new Renderer();
  const registered = renderer.config.systems.find(({ name }) => name === 'glyphText');
  assert.ok(registered !== undefined, `${renderer.name} renderers are given the Glyph publication system`);
  renderer._addSystem(registered.value, registered.name);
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

test('a text is published by the end of the task that created, changed or disposed it', async (t) => {
  const { handle, font } = await scene(t, 'pixi3d:publication:task');
  const text = handle.createText({ font, text: 'Ag' });
  assert.equal(meshes(text).length, 0, 'creation does not enter the engine');
  await endOfTask();
  const [first] = meshes(text);
  assert.ok(first !== undefined, 'the text draws without glyph.shape()');

  text.text = 'Wy';
  assert.equal(meshes(text)[0], first, 'a setter records its value');
  await endOfTask();
  assert.notEqual(meshes(text)[0], first, 'the edit is published');

  text.dispose();
  await endOfTask();
  assert.equal(meshes(text).length, 0, 'a disposed text releases its draws');
});

test('a PixiJS renderer publishes dirty text at the start of its render, and does nothing for clean text', async (t) => {
  const { handle, font } = await scene(t, 'pixi3d:publication:render');
  const renderer = rendererOf(WebGLRenderer);
  const second = rendererOf(WebGPURenderer);
  const shape = t.mock.method(glyph, 'shape');
  const text = handle.createText({ font, text: 'Ag' });
  renderer.runners.prerender.emit();
  assert.equal(meshes(text).length > 0, true, 'the render that follows a change draws it');
  assert.equal(shape.mock.callCount(), 1);

  renderer.runners.prerender.emit();
  second.runners.prerender.emit();
  await endOfTask();
  assert.equal(shape.mock.callCount(), 1, 'a render with no dirty text, of any renderer, does not shape');

  const [first] = meshes(text);
  text.text = 'Wy';
  second.runners.prerender.emit();
  assert.notEqual(meshes(text)[0], first, 'any renderer publishes every root');
  assert.equal(shape.mock.callCount(), 2);
  await endOfTask();
  assert.equal(shape.mock.callCount(), 2, 'the end of the task finds the render already published');
  text.dispose();
});

test('an explicit glyph.shape() stays valid beside automatic publication', async (t) => {
  const { handle, font } = await scene(t, 'pixi3d:publication:explicit');
  const text = handle.createText({ font, text: 'Ag' });
  glyph.shape();
  const [first] = meshes(text);
  assert.ok(first !== undefined);
  await endOfTask();
  assert.equal(meshes(text)[0], first, 'the automatic publication finds nothing left to do');
  text.dispose();
});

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
