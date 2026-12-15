// Deferred, never-stale preparation through the public Three API: what a setter, a read, an explicit
// prepare and a frame each do, and that all three routes to a prepared layout agree with a cold one.
import { lastCallArguments } from '../support/wasm-crossings.mjs';

import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap, glyph } from '@pmndrs/glyph';
import { ThreeConfig } from '@pmndrs/glyph/three';
import * as THREE from 'three/webgpu';
import { createFontCache, timeout } from '../support/text-mutation-lanes.mjs';

const fonts = createFontCache({ inter: { file: 'inter-bitmap-16.font.glb', raster: bitmap({ strikes: [16] }) } });
let nextHandle = 1;

test.after(() => fonts.dispose());

async function createScene(t) {
  const font = await fonts.load('inter');
  const handle = glyph.handle(`three:deferred-preparation:${String(nextHandle++)}`, ThreeConfig);
  t.after(() => handle.dispose());
  const scene = new THREE.Scene();
  const add = (properties) => {
    const text = handle.createText({ font, ...properties });
    scene.add(text);
    return text;
  };
  return { font, handle, scene, add, frame: () => scene.updateMatrixWorld(true) };
}

/** Everything a layout decides, as plain data. */
function layoutOf(text) {
  const glyphs = text.glyphs();
  const measurement = text.measure();
  return {
    width: measurement.width,
    height: measurement.height,
    lineCount: measurement.lineCount,
    glyphCount: measurement.glyphCount,
    glyphIds: [...glyphs.glyphIds],
    x: [...glyphs.x],
    y: [...glyphs.y],
    clusters: [...glyphs.clusters],
  };
}

test('one keystroke sends an edit-sized request, in both directions', { timeout }, async (t) => {
  const { add, frame } = await createScene(t);
  const long = 'The quick brown fox jumps over the lazy dog. '.repeat(110);
  const text = add({ text: long, constraints: { width: { mode: 'exact', size: 400 } } });
  frame();
  text.measure();
  const requestLength = () => lastCallArguments('engine_measure_paragraph')[2];
  const middle = long.length >> 1;

  text.text = `${long.slice(0, middle)}x${long.slice(middle)}`;
  text.measure();
  const insertBytes = requestLength();
  text.text = long;
  text.measure();
  const restoreBytes = requestLength();
  assert.ok(
    insertBytes < 512,
    `an insert of one unit sent ${String(insertBytes)} bytes for ${String(long.length)} units`,
  );
  assert.ok(restoreBytes < 512, `a delete of one unit sent ${String(restoreBytes)} bytes`);

  const cold = add({ text: long, constraints: { width: { mode: 'exact', size: 400 } } });
  assert.deepEqual(layoutOf(text), layoutOf(cold), 'an edit and its inverse leave the cold layout');
});

test('an edit next to a surrogate pair never splits it', { timeout }, async (t) => {
  const { add } = await createScene(t);
  const text = add({ text: 'a\u{1F600}b' });
  text.measure();
  for (const next of ['a\u{1F601}b', 'a\u{1F600}\u{1F600}b', 'ab', 'a\u{1F600}b']) {
    text.text = next;
    const cold = add({ text: next });
    assert.deepEqual(layoutOf(text), layoutOf(cold), JSON.stringify(next));
  }
});
