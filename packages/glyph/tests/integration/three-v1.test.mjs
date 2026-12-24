import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { bitmap, slug } from '@pmndrs/glyph';
import { loadFont } from '../../dist/loader.js';
import { defineThreeConfig } from '@pmndrs/glyph/three';
import * as THREE from 'three/webgpu';
import { threeSystemBuffers } from '../../dist/three/codec.js';
import {
  fontUrl,
  interSlugFontUrl,
  glyphAttribute,
  createThreeTestHandle,
  rootDraws,
} from '../support/three-cases.mjs';

/**
 * What each draw of a root states to Three and what its material reads for each record: the mesh's own flags, and
 * the records whose text casts. An indexed draw reads its texts' flags from the transform table, where they take the
 * fourth component of the first column of each transform's matrix; a direct draw places one text, whose flags its mesh
 * states. Receiving is the mesh's alone.
 */
function shadowStates(scene) {
  return rootDraws(scene).map((draw) => {
    const start = draw.userData.pmndrsGlyphRunStart;
    const count = draw.geometry.instanceCount;
    const table = draw.geometry.getAttribute('_pmndrsGlyphTransforms');
    const indices = draw.geometry.getAttribute(glyphAttribute(threeSystemBuffers.transformIndex.id));
    let casting = 0;
    for (let record = start; record < start + count; record += 1) {
      casting += table === undefined ? Number(draw.castShadow) : table.getW(indices.getX(record) * 4) & 1;
    }
    return { cast: draw.castShadow, receive: draw.receiveShadow, records: count, casting };
  });
}

test('shadow flags never decide a draw: interleaved casters and receivers keep the draws of a scene without shadows', async (t) => {
  const three = await createThreeTestHandle(t);
  const fonts = await Promise.all([
    loadFont({ baked: { bytes: await readFile(fontUrl) } }, bitmap({ strikes: [16] })),
    loadFont({ baked: { bytes: await readFile(interSlugFontUrl) } }, slug),
  ]);
  const scene = new THREE.Scene();
  // Two formats in alternating pairs, each text two glyphs: every draw holds ten texts and twenty records.
  const labels = Array.from({ length: 20 }, (_, index) =>
    three.createText({ font: fonts[index % 4 < 2 ? 0 : 1], text: 'Ab' }),
  );
  // Half the texts enter after the first publication, so the root's publication object is traversed before them.
  scene.add(...labels.slice(0, 10));
  scene.updateMatrixWorld(true);
  scene.add(...labels.slice(10));
  t.after(() => {
    for (const label of labels) label.dispose();
    for (const font of fonts) font.dispose();
  });
  const plain = { cast: false, receive: false, records: 20, casting: 0 };
  const state = (set) => {
    for (const [index, label] of labels.entries()) {
      label.castShadow = set.cast?.(index) ?? false;
      label.receiveShadow = set.receive?.(index) ?? false;
    }
    scene.updateMatrixWorld(true);
    return shadowStates(scene);
  };

  assert.deepEqual(state({}), [plain, plain], 'text neither casts nor receives by default: one draw per format');
  const draws = rootDraws(scene);
  assert.equal(
    draws.every((draw) => draw.material.maskShadowNode?.isNode === true),
    true,
    'every default material masks its shadow by ink, so a caster never writes whole quads',
  );

  for (let round = 0; round < 3; round += 1) {
    const everyOther = { ...plain, cast: true, casting: 10 };
    assert.deepEqual(
      state({ cast: (index) => index % 2 === 1 }),
      [everyOther, everyOther],
      'every other text casting leaves each format one draw, which casts for those ten records alone',
    );
    assert.deepEqual(
      state({ cast: (index) => index === 0 }),
      [{ ...plain, cast: true, casting: 2 }, plain],
      'one caster among many reaches the shadow pass through its own draw and no other',
    );
    assert.deepEqual(
      state({ cast: () => true }),
      [
        { ...plain, cast: true, casting: 20 },
        { ...plain, cast: true, casting: 20 },
      ],
      'every text casting',
    );
    const receives = { ...plain, receive: true };
    assert.deepEqual(
      state({ receive: (index) => index % 2 === 0 }),
      [receives, receives],
      'every other text receiving leaves each format one draw, which receives as a whole',
    );
    assert.deepEqual(
      state({ receive: (index) => index === 19 }),
      [plain, receives],
      'one receiver among many compiles shadow sampling into its own draw and no other',
    );
    assert.deepEqual(
      state({ cast: (index) => index % 2 === 1, receive: (index) => index % 4 < 2 }),
      [
        { cast: true, receive: true, records: 20, casting: 10 },
        { ...plain, cast: true, casting: 10 },
      ],
      'the two flags are independent: all four combinations share the draws',
    );
    assert.deepEqual(state({}), [plain, plain], 'clearing every flag returns the draws to neither');
    assert.deepEqual(rootDraws(scene), draws, 'no flag change replaced, added or removed a draw');
  }
});

test('direct transform draws and split copies carry the shadow flags of their one Text', async (t) => {
  const three = await createThreeTestHandle(t, defineThreeConfig({ transformMode: 'direct' }));
  const font = await loadFont({ baked: { bytes: await readFile(fontUrl) } }, bitmap({ strikes: [16] }));
  const scene = new THREE.Scene();
  const labels = ['A', 'BC', 'DEF'].map((text) => three.createText({ font, text }));
  scene.add(...labels);
  let copies = [];
  t.after(() => {
    for (const copy of copies) copy?.dispose();
    for (const label of labels) label.dispose();
    font.dispose();
  });
  const flags = () => {
    scene.updateMatrixWorld(true);
    return rootDraws(scene).map(
      (draw) => `${String(draw.geometry.instanceCount)}:${Number(draw.castShadow)}${Number(draw.receiveShadow)}`,
    );
  };

  assert.deepEqual(flags(), ['1:00', '2:00', '3:00'], 'each Text is its own draw, which neither casts nor receives');
  labels[1].castShadow = true;
  labels[2].receiveShadow = true;
  assert.deepEqual(flags(), ['1:00', '2:10', '3:01'], 'each draw states its own Text');
  copies = labels[1].split();
  const copiedDraws = copies[0].children.filter((child) => child.isMesh);
  assert.ok(copiedDraws.length > 0);
  assert.equal(
    copiedDraws.every((draw) => draw.castShadow && !draw.receiveShadow),
    true,
    'a split copy keeps the flags its Text had when split',
  );
  labels[1].castShadow = false;
  labels[2].receiveShadow = false;
  assert.deepEqual(flags(), ['1:00', '2:00', '3:00'], 'clearing the flags clears the draws');
  assert.equal(
    copiedDraws.every((draw) => draw.castShadow),
    true,
    'the copy no longer follows its Text',
  );
});
