import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { bitmap, glyph } from '@pmndrs/glyph';
import { ThreeConfig } from '@pmndrs/glyph/three';
import * as THREE from 'three/webgpu';
import { loadFont } from '../../dist/loader.js';

const fontUrl = new URL('../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb', import.meta.url);
let nextHandle = 1;

async function createRoot(t) {
  await glyph.init();
  const handle = glyph.handle(`three:host-dirty:${String(nextHandle++)}`, ThreeConfig);
  t.after(() => handle.dispose());
  const font = await loadFont({ baked: { bytes: await readFile(fontUrl) } }, bitmap({ strikes: [16] }));
  return { handle, font };
}

function createLabels(handle, font, count) {
  return Array.from({ length: count }, (_, index) => {
    const label = handle.createText({ font, text: `label ${String(index)}` });
    label.position.set(index * 10, 0, 0);
    return label;
  });
}

/** Counts reads of one own data property without changing the value Three observes. */
function countReads(object, key) {
  let value = object[key];
  const counter = { reads: 0 };
  Object.defineProperty(object, key, {
    configurable: true,
    enumerable: true,
    get() {
      counter.reads += 1;
      return value;
    },
    set(next) {
      value = next;
    },
  });
  return counter;
}

test('a setter on a bound Text publishes without restating untouched members', async (t) => {
  const { handle, font } = await createRoot(t);
  const scene = new THREE.Scene();
  const group = handle.createTextGroup();
  const labels = createLabels(handle, font, 12);
  group.add(...labels);
  scene.add(group);
  t.after(() => labels.forEach((label) => label.dispose()));
  scene.updateMatrixWorld();
  scene.updateMatrixWorld();

  const materialReads = countReads(group, 'material');
  labels[3].text = 'changed';
  scene.updateMatrixWorld();
  assert.equal(labels[3].commitState().status, 'committed');
  assert.ok(
    materialReads.reads <= 2,
    `only the edited Text resolves its presentation (group.material read ${materialReads.reads} times)`,
  );

  group.batching = 'group';
  scene.updateMatrixWorld();
  assert.ok(materialReads.reads >= labels.length, 'a presentation change restates every member');
});

test('recreated labels in the same scene avoid a second walk above the scene', async (t) => {
  const { handle, font } = await createRoot(t);
  const outer = new THREE.Group();
  const scene = new THREE.Scene();
  const group = handle.createTextGroup();
  const oldLabels = createLabels(handle, font, 24);
  outer.add(scene);
  scene.add(group);
  group.add(...oldLabels);
  scene.updateMatrixWorld();

  group.remove(...oldLabels);
  for (const label of oldLabels) label.dispose();
  const labels = createLabels(handle, font, oldLabels.length);
  group.add(...labels);
  t.after(() => labels.forEach((label) => label.dispose()));

  // The first new label may rebind an empty root. Count the rest of the visits once it is bound.
  const [first, ...remaining] = labels;
  first.updateMatrixWorld();
  const parent = countReads(outer, 'parent');
  for (const label of remaining) label.updateMatrixWorld();
  assert.equal(parent.reads, 0, 'a label visit stops at its already-bound scene');

  scene.updateMatrixWorld();
  assert.ok(labels.every((label) => label.commitState().status === 'committed'));
});
