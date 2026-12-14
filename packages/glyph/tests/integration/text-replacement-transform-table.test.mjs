import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { Container3D, Mesh3D } from '@pixi/3d';
import { bitmap, glyph, msdf } from '@pmndrs/glyph';
import { definePixi3DConfig } from '@pmndrs/glyph/pixi3d';
import { defineThreeConfig, ThreeConfig } from '@pmndrs/glyph/three';
import * as THREE from 'three/webgpu';
import { loadFont } from '../../dist/loader.js';
import { threeSystemBuffers } from '../../dist/three/codec.js';
import { recordingHost } from '../support/typegpu-recording-host.mjs';

// A renderer learns which object each transform identity names only from a display list. Replacing a Text with
// an equal one leaves every draw record as it was, so these cases fail whenever that publication omits the list.

const bitmapFontUrl = new URL('../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb', import.meta.url);
const msdfFontUrl = new URL('../../../../apps/r3f-hello-world/assets/inter-latin.font.glb', import.meta.url);
const transformIndexAttribute = `_pmndrsGlyph_${threeSystemBuffers.transformIndex.id}`;
let nextHandle = 1;

async function createThreeScene(t, config = ThreeConfig) {
  await glyph.init();
  const handle = glyph.handle(`three:text-replacement:${String(nextHandle++)}`, config);
  t.after(() => handle.dispose());
  const font = await loadFont({ baked: { bytes: await readFile(bitmapFontUrl) } }, bitmap({ strikes: [16] }));
  t.after(() => font.dispose());
  const scene = new THREE.Scene();
  const texts = new Set();
  t.after(() => texts.forEach((text) => text.dispose()));
  const add = (text, x) => {
    const label = handle.createText({ font, text });
    label.position.x = x;
    scene.add(label);
    texts.add(label);
    return label;
  };
  const replace = (label, text, x) => {
    label.removeFromParent();
    label.dispose();
    return add(text, x);
  };
  return { scene, add, replace, frame: () => scene.updateMatrixWorld() };
}

/**
 * Counts the glyph instances drawn at each x translation, `"hidden"` for those not drawn. An indexed draw places each
 * instance by its transform row; a direct draw places all of its instances by its own matrix.
 */
function drawnGlyphs(scene) {
  const counts = {};
  const draws = scene.getObjectByName('@pmndrs/glyph:anonymous')?.children.filter((child) => child.isMesh) ?? [];
  for (const draw of draws) {
    const table = draw.geometry.getAttribute('_pmndrsGlyphTransforms');
    const indices = draw.geometry.getAttribute(transformIndexAttribute);
    assert.equal(table === undefined, indices === undefined, 'a draw is indexed or direct, never half of each');
    if (table === undefined) {
      const key = draw.visible ? String(draw.matrix.elements[12]) : 'hidden';
      counts[key] = (counts[key] ?? 0) + draw.geometry.instanceCount;
      continue;
    }
    for (let instance = 0; instance < draw.geometry.instanceCount; instance += 1) {
      const row = indices.array[instance] * 16;
      const key = draw.visible && table.array[row + 15] !== 0 ? String(table.array[row + 12]) : 'hidden';
      counts[key] = (counts[key] ?? 0) + 1;
    }
  }
  return counts;
}

/** A Three config that records what each publication did to the display list. */
function recordDisplayLists(phases) {
  return {
    ...ThreeConfig,
    renderer(context) {
      const renderer = ThreeConfig.renderer(context);
      const decode = renderer.decode.bind(renderer);
      renderer.decode = (frame) => {
        phases.push(frame.displayList.kind);
        return decode(frame);
      };
      return renderer;
    },
  };
}

test('Three: an equal Text that replaces a disposed one within a frame draws, moves and hides', async (t) => {
  const { scene, add, replace, frame } = await createThreeScene(t);
  add('QD', 100);
  const first = add('BO8', 7);
  frame();
  assert.deepEqual(drawnGlyphs(scene), { 100: 2, 7: 3 });

  const second = replace(first, 'BO8', 7);
  frame();
  assert.deepEqual(drawnGlyphs(scene), { 100: 2, 7: 3 }, 'the replacement draws where it stands');

  second.position.x = 27;
  frame();
  assert.deepEqual(drawnGlyphs(scene), { 100: 2, 27: 3 }, 'the replacement moves its glyphs');

  second.visible = false;
  frame();
  assert.deepEqual(drawnGlyphs(scene), { 100: 2, hidden: 3 }, 'the replacement hides its glyphs');

  second.visible = true;
  first.position.x = 500;
  first.updateMatrixWorld(true);
  frame();
  assert.deepEqual(drawnGlyphs(scene), { 100: 2, 27: 3 }, 'the disposed Text no longer drives any glyph');
});

test('Three: a publication delivers the display list exactly when the transform table changed', async (t) => {
  const phases = [];
  const { scene, add, replace, frame } = await createThreeScene(t, recordDisplayLists(phases));
  const bystander = add('QD', 100);
  const first = add('BO8', 7);
  frame();
  assert.deepEqual(phases, ['replace']);

  // Control: an equal replacement changes no draw record, which is why the display list has to be asked for.
  const second = replace(first, 'BO8', 7);
  frame();
  assert.deepEqual(phases, ['replace', 'replace'], 'an equal replacement still delivers its transform table');

  second.position.x = 27;
  bystander.visible = false;
  frame();
  frame();
  assert.deepEqual(phases, ['replace', 'replace'], 'object changes and idle frames publish nothing');
  assert.deepEqual(drawnGlyphs(scene), { hidden: 2, 27: 3 });
});

test('Three: a Text replaced by one with different content draws the new content', async (t) => {
  const { scene, add, replace, frame } = await createThreeScene(t);
  add('QD', 100);
  const first = add('BO8', 7);
  frame();

  const second = replace(first, 'BOTTLE', 9);
  frame();
  assert.deepEqual(drawnGlyphs(scene), { 100: 2, 9: 6 });

  second.position.x = 29;
  frame();
  assert.deepEqual(drawnGlyphs(scene), { 100: 2, 29: 6 });
});

test('Three: several Texts replaced at once each follow their own replacement', async (t) => {
  const { scene, add, replace, frame } = await createThreeScene(t);
  add('QD', 100);
  const originals = [add('BO8', 10), add('BO8', 20), add('XY', 30), add('BO8', 40)];
  frame();
  assert.deepEqual(drawnGlyphs(scene), { 100: 2, 10: 3, 20: 3, 30: 2, 40: 3 });

  // Replaced in another order than they were created, and one of them by different content.
  const fourth = replace(originals[3], 'BO8', 40);
  const second = replace(originals[1], 'BO8', 20);
  const first = replace(originals[0], 'BO8', 10);
  const third = replace(originals[2], 'XYZ', 30);
  frame();
  assert.deepEqual(drawnGlyphs(scene), { 100: 2, 10: 3, 20: 3, 30: 3, 40: 3 });

  first.position.x = 11;
  second.visible = false;
  third.position.x = 31;
  fourth.position.x = 41;
  frame();
  assert.deepEqual(drawnGlyphs(scene), { 100: 2, 11: 3, hidden: 3, 31: 3, 41: 3 });

  // A second generation in the following frame reuses the identities the first one released.
  const again = replace(first, 'BO8', 12);
  frame();
  again.position.x = 13;
  frame();
  assert.deepEqual(drawnGlyphs(scene), { 100: 2, 13: 3, hidden: 3, 31: 3, 41: 3 });
});

test('Three: a Text disposed without a replacement stops drawing and leaves the others live', async (t) => {
  const { scene, add, frame } = await createThreeScene(t);
  const bystander = add('QD', 100);
  const first = add('BO8', 7);
  const twin = add('BO8', 50);
  frame();
  assert.deepEqual(drawnGlyphs(scene), { 100: 2, 7: 3, 50: 3 });

  first.removeFromParent();
  first.dispose();
  frame();
  assert.deepEqual(drawnGlyphs(scene), { 100: 2, 50: 3 });

  bystander.position.x = 101;
  twin.position.x = 51;
  frame();
  assert.deepEqual(drawnGlyphs(scene), { 101: 2, 51: 3 });

  // The identity the disposed Text released is taken by an equal Text a frame later.
  const late = add('BO8', 7);
  frame();
  late.position.x = 8;
  frame();
  assert.deepEqual(drawnGlyphs(scene), { 101: 2, 51: 3, 8: 3 });
});

test('Three direct transforms: an equal Text that replaces a disposed one draws, moves and hides', async (t) => {
  const { scene, add, replace, frame } = await createThreeScene(t, defineThreeConfig({ transformMode: 'direct' }));
  add('QD', 100);
  const first = add('BO8', 7);
  frame();
  assert.deepEqual(drawnGlyphs(scene), { 100: 2, 7: 3 });
  assert.ok(
    scene
      .getObjectByName('@pmndrs/glyph:anonymous')
      .children.every((draw) => !draw.geometry.hasAttribute('_pmndrsGlyphTransforms')),
    'direct mode draws through no transform table',
  );

  const second = replace(first, 'BO8', 7);
  frame();
  assert.deepEqual(drawnGlyphs(scene), { 100: 2, 7: 3 }, 'the replacement draws where it stands');

  second.position.x = 27;
  frame();
  assert.deepEqual(drawnGlyphs(scene), { 100: 2, 27: 3 }, 'the replacement moves its glyphs');

  second.visible = false;
  frame();
  assert.deepEqual(drawnGlyphs(scene), { 100: 2, hidden: 3 }, 'the replacement hides its glyphs');

  second.visible = true;
  first.position.x = 500;
  first.updateMatrixWorld(true);
  frame();
  assert.deepEqual(drawnGlyphs(scene), { 100: 2, 27: 3 }, 'the disposed Text no longer drives any glyph');
});

test('TypeGPU: an equal Text that replaces a disposed one within a frame draws at its own position', async () => {
  await glyph.init();
  const host = recordingHost();
  const handle = glyph.handle(`typegpu:text-replacement:${String(nextHandle++)}`, host.config);
  const font = glyph.fontFace(new Blob([await readFile(msdfFontUrl)]), { format: msdf });
  await font.load();
  const drawnPositions = () => {
    host.recorded.length = 0;
    glyph.shape();
    handle.draw({}, { width: 640, height: 240 });
    return host.recorded.map((draw) => draw.position);
  };
  try {
    handle.createText({ font, text: 'QD', position: [100, 0] });
    const first = handle.createText({ font, text: 'BO8', position: [7, 40] });
    assert.deepEqual(drawnPositions(), [
      [100, 0],
      [7, 40],
    ]);

    first.dispose();
    const second = handle.createText({ font, text: 'BO8', position: [9, 80] });
    assert.deepEqual(
      drawnPositions(),
      [
        [100, 0],
        [9, 80],
      ],
      'the replacement draws where it stands',
    );

    second.update({ position: [29, 80] });
    assert.deepEqual(
      drawnPositions(),
      [
        [100, 0],
        [29, 80],
      ],
      'the replacement moves its glyphs',
    );
  } finally {
    handle.dispose();
    font.dispose();
  }
});

test('Pixi3D: an equal Text that replaces a disposed one within a frame owns its meshes', async () => {
  await glyph.init();
  const handle = glyph.handle(`pixi3d:text-replacement:${String(nextHandle++)}`, definePixi3DConfig());
  const font = glyph.fontFace(new Blob([await readFile(bitmapFontUrl)], { type: 'model/gltf-binary' }), {
    format: bitmap({ strikes: [16] }),
  });
  await font.load();
  const parent = new Container3D();
  const meshes = (text) => text.children.filter((child) => child instanceof Mesh3D);
  try {
    const bystander = handle.createText({ font, text: 'QD', style: { fontSize: 32 } });
    const first = handle.createText({ font, text: 'BO8', style: { fontSize: 32 } });
    parent.addChild(bystander, first);
    glyph.shape();
    const bystanderMeshes = meshes(bystander);
    assert.ok(bystanderMeshes.length > 0 && meshes(first).length > 0);

    parent.removeChild(first);
    first.dispose();
    const second = handle.createText({ font, text: 'BO8', style: { fontSize: 32 } });
    parent.addChild(second);
    glyph.shape();
    assert.ok(meshes(second).length > 0, 'the replacement holds the meshes that draw it');
    assert.deepEqual(meshes(bystander), bystanderMeshes, 'an unrelated Text keeps its accepted meshes');
  } finally {
    if (!parent.destroyed) parent.destroy({ children: true });
    font.dispose();
    handle.dispose();
  }
});
