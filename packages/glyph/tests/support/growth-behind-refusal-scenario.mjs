// One process, one memory cap: a batch in which the engine refuses one text of a root for want of memory, while the
// text behind it, which is then prepared alone, grows that memory or traps. Printed as one JSON line.
import { capWasmMemory, growShaperMemory, lastCallArguments, trapCallsWhen } from './wasm-crossings.mjs';

import { readFile } from 'node:fs/promises';

import { bitmap, glyph } from '@pmndrs/glyph';
import { defineThreeConfig } from '@pmndrs/glyph/three';
import * as THREE from 'three/webgpu';
import { loadFont } from '../../dist/loader.js';

const maxPages = 500;
const [, , memory] = process.argv;
const wasm = await readFile(new URL('../../dist/text-shaper.wasm', import.meta.url));
await glyph.init({ wasm: capWasmMemory(wasm, maxPages) });
const file = new URL('../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb', import.meta.url);
const font = await loadFont({ baked: { bytes: await readFile(file) } }, bitmap({ strikes: [16] }));
const config = defineThreeConfig({ maxTextUnits: 1 << 24 });
const sentence = 'The quick brown fox jumps over the lazy dog. ';
const scene = new THREE.Scene();
let roots = 0;
const addRoot = (...texts) => {
  const handle = glyph.handle(`three:growth:${String(roots++)}`, config);
  const added = texts.map((text) => handle.createText({ font, text }));
  scene.add(...added);
  scene.updateMatrixWorld(true);
  return added;
};
// The batch of these many roots lies behind a long text, further out than the memory of a fresh engine reaches.
addRoot(sentence.repeat(64));
const [one, other] = addRoot('before', 'before');
const elsewhere = Array.from({ length: 12 }, () => addRoot('before')[0]);

// A root prepares its texts in the order of their ids.
const [idOfOne, idOfOther] = [one, other].map((text) => {
  text.measure();
  return lastCallArguments('engine_measure_paragraph')[3] >>> 0;
});
const [refused, behind] = idOfOne < idOfOther ? [one, other] : [other, one];
refused.text = sentence.repeat(1 << 13);
for (const text of [behind, ...elsewhere]) text.text = 'edited';

let calls = 0;
trapCallsWhen((name) => {
  if (name !== 'engine_measure_paragraph') return undefined;
  calls += 1;
  if (calls > 1 || memory === 'keeps its size') return undefined;
  if (memory === 'grows') growShaperMemory();
  return memory === 'is lost';
});
const statusOf = (...texts) => [...new Set(texts.map((text) => text.commitState().status))].join();
const status = () => ({ refused: statusOf(refused), behind: statusOf(behind), elsewhere: statusOf(...elsewhere) });
let thrown = [];
try {
  glyph.shape();
} catch (error) {
  thrown = [...new Set((error.errors ?? [error]).map(({ name, message }) => `${name}: ${message}`))];
}
const drawn = status();
scene.updateMatrixWorld(true);
console.log(JSON.stringify({ isPreparedAlone: calls > 0, thrown, drawn, next: status() }));
