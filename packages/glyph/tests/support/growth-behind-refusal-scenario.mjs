// One process, one memory cap: a frame in which the engine refuses one text of a root for want of memory, and the
// text behind it, which is then prepared alone, grows that memory. Printed as one JSON line.
import {
  capWasmMemory,
  growShaperMemory,
  lastCallArguments,
  shaperMemoryPages,
  trapCallsWhen,
} from './wasm-crossings.mjs';

import { readFile } from 'node:fs/promises';

import { bitmap, glyph } from '@pmndrs/glyph';
import { defineThreeConfig } from '@pmndrs/glyph/three';
import * as THREE from 'three/webgpu';
import { loadFont } from '../../dist/loader.js';

const maxPages = 500;
const grows = process.argv[2] === 'grows';
const wasm = await readFile(new URL('../../dist/text-shaper.wasm', import.meta.url));
await glyph.init({ wasm: capWasmMemory(wasm, maxPages) });
const file = new URL('../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb', import.meta.url);
const font = await loadFont({ baked: { bytes: await readFile(file) } }, bitmap({ strikes: [16] }));
const config = defineThreeConfig({ maxTextUnits: 1 << 24 });
const [first, second] = ['first', 'second'].map((name) => glyph.handle(`three:growth:${name}`, config));
const texts = [first, first, second].map((handle) => handle.createText({ font, text: 'before' }));
const scene = new THREE.Scene().add(...texts);
scene.updateMatrixWorld(true);

// A root prepares its texts in the order of their ids.
const [one, other, elsewhere] = texts;
const [idOfOne, idOfOther] = [one, other].map((text) => {
  text.measure();
  return lastCallArguments('engine_measure_paragraph')[3] >>> 0;
});
const [refused, behind] = idOfOne < idOfOther ? [one, other] : [other, one];
refused.text = 'The quick brown fox jumps over the lazy dog. '.repeat(1 << 14);
for (const text of [behind, elsewhere]) text.text = 'edited';

const pages = [];
trapCallsWhen((name) => {
  if (name !== 'engine_measure_paragraph') return undefined;
  if (grows && pages.length === 0) growShaperMemory();
  pages.push(shaperMemoryPages());
  return undefined;
});
scene.updateMatrixWorld(true);
const status = (text) => text.commitState().status;
console.log(JSON.stringify({ pages, refused: status(refused), behind: status(behind), elsewhere: status(elsewhere) }));
