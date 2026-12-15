import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';

import { bitmap, glyph, msdf, slug } from '@pmndrs/glyph';
import { defineTextMaterial, defineThreeConfig } from '@pmndrs/glyph/three';
import * as THREE from 'three/webgpu';
import { vec3 } from 'three/tsl';

import { loadFont } from '../../dist/loader.js';

const bitmapFontUrl = new URL('../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb', import.meta.url);
const slugFontUrl = new URL('../../../../benches/fixtures/rendering/inter-slug.font.glb.gz', import.meta.url);
const multiTechniqueFontUrl = new URL('../../../../apps/r3f-hello-world/assets/inter-latin.font.glb', import.meta.url);
let nextHandle = 1;

async function cullingHandle(t, transformMode) {
  await glyph.init();
  const handle = glyph.handle(
    `three:frustum-culling:${String(nextHandle++)}`,
    defineThreeConfig({ transformMode, capacity: { size: 4_096, policy: 'grow' } }),
  );
  t.after(() => handle.dispose());
  return handle;
}

/** A 200 x 100 view of the z = 0 plane, centred on the origin. */
function viewCamera() {
  const camera = new THREE.OrthographicCamera(-100, 100, 50, -50, 0.1, 10);
  camera.position.z = 1;
  camera.updateMatrixWorld();
  return camera;
}

/** The meshes Three's renderer would submit: what `Renderer._projectObject` keeps for a visible tree. */
function submittedDraws(scene, camera) {
  scene.updateMatrixWorld(true);
  camera.updateMatrixWorld();
  const frustum = new THREE.Frustum().setFromProjectionMatrix(
    new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
    camera.coordinateSystem,
  );
  const submitted = [];
  const visit = (object) => {
    if (!object.visible) return;
    if (object.isMesh && (!object.frustumCulled || frustum.intersectsObject(object))) submitted.push(object);
    for (const child of object.children) visit(child);
  };
  visit(scene);
  return submitted;
}

function glyphDraws(scene) {
  const draws = [];
  scene.traverse((object) => {
    if (object.isMesh && object.userData.pmndrsGlyphPrimitiveKind !== undefined) draws.push(object);
  });
  return draws;
}

/** Every corner of each label's world ink box lies inside the world bound of some submitted draw. */
function assertInkSubmitted(submitted, labels, stage) {
  const spheres = submitted.map((draw) => draw.boundingSphere.clone().applyMatrix4(draw.matrixWorld));
  const corner = new THREE.Vector3();
  for (const label of labels) {
    const ink = label.computeBoundingBox();
    assert.ok(!ink.isEmpty(), `${stage}: the label has ink`);
    for (let index = 0; index < 4; index += 1) {
      corner
        .set(index & 1 ? ink.max.x : ink.min.x, index & 2 ? ink.max.y : ink.min.y, 0)
        .applyMatrix4(label.matrixWorld);
      assert.ok(
        spheres.some((sphere) => sphere.distanceToPoint(corner) <= 1e-4),
        `${stage}: ink corner ${String(index)} of "${label.text}" is outside every submitted draw bound`,
      );
    }
  }
}

for (const transformMode of ['indexed', 'direct']) {
  test(`${transformMode} draws outside the frustum are culled after moves, edits, hiding and removal`, async (t) => {
    const three = await cullingHandle(t, transformMode);
    const font = await loadFont({ baked: { bytes: await readFile(bitmapFontUrl) } }, bitmap({ strikes: [16] }));
    t.after(() => font.dispose());
    const scene = new THREE.Scene();
    const camera = viewCamera();
    const group = three.createTextGroup({ batching: 'group' });
    const near = three.createText({ font, text: 'Hello', style: { fontSize: 16 } });
    const far = three.createText({ font, text: 'World', style: { fontSize: 16 } });
    near.position.set(-20, 0, 0);
    far.position.set(400, 0, 0);
    group.add(near, far);
    scene.add(group);

    let submitted = submittedDraws(scene, camera);
    assert.ok(glyphDraws(scene).length > 0, 'the labels publish draws');
    assert.ok(
      glyphDraws(scene).every((draw) => draw.frustumCulled),
      'every default-material draw is frustum culled',
    );
    assertInkSubmitted(submitted, [near], 'one on-screen label');
    if (transformMode === 'direct') {
      assert.equal(submitted.length, 1, 'only the on-screen label draw is submitted');
    }

    // A batched draw is culled as one unit, so both members leave on the same side.
    near.position.x = 600;
    assert.equal(submittedDraws(scene, camera).length, 0, 'moving the last on-screen label off culls its draw');

    near.position.x = 90;
    submitted = submittedDraws(scene, camera);
    assertInkSubmitted(submitted, [near], 'a label crossing the right edge');

    near.position.x = -400;
    far.position.x = -400 - 120;
    far.text = `${'World '.repeat(59)}World`;
    submitted = submittedDraws(scene, camera);
    assertInkSubmitted(submitted, [far], 'an off-screen label edited until it spans the view');

    far.text = 'World';
    assert.equal(submittedDraws(scene, camera).length, 0, 'shortening it again culls it');

    near.position.x = -20;
    assertInkSubmitted(submittedDraws(scene, camera), [near], 'the label returns');
    near.visible = false;
    assert.equal(submittedDraws(scene, camera).length, 0, 'a hidden label contributes no bound');
    near.visible = true;
    assertInkSubmitted(submittedDraws(scene, camera), [near], 'the label is shown again');

    near.dispose();
    assert.equal(submittedDraws(scene, camera).length, 0, 'removing the on-screen member culls the off-screen rest');
    far.dispose();
    group.dispose();
  });

  test(`${transformMode} batched bounds follow ancestor transforms and every camera`, async (t) => {
    const three = await cullingHandle(t, transformMode);
    const font = await loadFont({ baked: { bytes: await readFile(bitmapFontUrl) } }, bitmap({ strikes: [16] }));
    t.after(() => font.dispose());
    const scene = new THREE.Scene();
    const parent = new THREE.Group();
    const group = three.createTextGroup({ batching: 'group' });
    const labels = Array.from({ length: 8 }, (_, index) => {
      const label = three.createText({ font, text: `Label ${String(index)}`, style: { fontSize: 16 } });
      label.position.set(index * 70 - 280, index % 2 === 0 ? 20 : -20, 0);
      label.rotation.z = index * 0.2;
      group.add(label);
      return label;
    });
    parent.add(group);
    scene.add(parent);
    parent.rotation.z = 0.3;
    parent.scale.set(1.5, 0.75, 1);
    const front = viewCamera();
    const onScreen = (camera) =>
      labels.filter((label) => {
        const ink = label.computeBoundingBox().clone().applyMatrix4(label.matrixWorld);
        const view = new THREE.Box3(
          new THREE.Vector3(camera.position.x - 100, camera.position.y - 50, -1),
          new THREE.Vector3(camera.position.x + 100, camera.position.y + 50, 1),
        );
        return ink.intersectsBox(view);
      });
    for (const offset of [0, 150, -150, 1_000]) {
      front.position.x = offset;
      front.updateMatrixWorld();
      const submitted = submittedDraws(scene, front);
      scene.updateMatrixWorld(true);
      const expected = onScreen(front);
      assertInkSubmitted(submitted, expected, `camera at x=${String(offset)}`);
      if (expected.length === 0) assert.equal(submitted.length, 0, 'a camera that sees no label submits no draw');
    }
    // A second pass with another camera, as a shadow or reflection pass would, reads the same retained bound.
    const side = new THREE.PerspectiveCamera(60, 2, 0.1, 2_000);
    side.position.set(0, 0, 400);
    side.lookAt(0, 0, 0);
    const [draw] = glyphDraws(scene);
    const clone = draw.clone();
    assert.ok(clone.frustumCulled, 'a cloned draw stays culled');
    assert.ok(clone.boundingSphere.equals(draw.boundingSphere), 'and reads the bound of the records it shares');
    const wide = submittedDraws(scene, side);
    assert.equal(wide.length, glyphDraws(scene).length, 'a camera that sees every label submits every draw');
    side.position.set(5_000, 0, 400);
    side.lookAt(5_000, 0, 0);
    assert.equal(submittedDraws(scene, side).length, 0, 'a camera looking elsewhere submits none');
  });
}

test('MSDF effects and Slug fringes are inside the bound of a draw crossing the view edge', async (t) => {
  const three = await cullingHandle(t, 'indexed');
  const [msdfFont] = await loadFont({ baked: { bytes: await readFile(multiTechniqueFontUrl) } }, [msdf]);
  const slugFont = await loadFont({ baked: { bytes: gunzipSync(await readFile(slugFontUrl)) } }, slug);
  t.after(() => {
    msdfFont.dispose();
    slugFont.dispose();
  });
  const scene = new THREE.Scene();
  const camera = viewCamera();
  const effects = three.createText({
    font: msdfFont,
    text: 'Shadowed',
    style: { fontSize: 24, outline: { color: '#ff0000', width: 3 }, shadow: { color: '#0000ff', offset: [6, 6] } },
  });
  const fringe = three.createText({ font: slugFont, text: 'Fringe', style: { fontSize: 24 } });
  scene.add(effects, fringe);
  for (const x of [90, -150, 400]) {
    effects.position.set(x, 20, 0);
    fringe.position.set(x, -20, 0);
    const submitted = submittedDraws(scene, camera);
    const visible = [effects, fringe].filter((label) => {
      const ink = label.computeBoundingBox().clone().applyMatrix4(label.matrixWorld);
      return ink.max.x > -100 && ink.min.x < 100;
    });
    assertInkSubmitted(submitted, visible, `labels at x=${String(x)}`);
    if (visible.length === 0) assert.equal(submitted.length, 0, 'labels far off-screen submit no draw');
  }
  const [msdfDraw] = glyphDraws(scene).filter((draw) => draw.material.isNodeMaterial);
  assert.ok(msdfDraw.frustumCulled, 'built-in MSDF and Slug draws are culled');
  effects.dispose();
  fringe.dispose();
});

for (const transformMode of ['indexed', 'direct']) {
  test(`${transformMode} caller materials are culled by their declared padding or opt out`, async (t) => {
    const three = await cullingHandle(t, transformMode);
    const font = await loadFont({ baked: { bytes: await readFile(bitmapFontUrl) } }, bitmap({ strikes: [16] }));
    t.after(() => font.dispose());
    const scene = new THREE.Scene();
    const camera = viewCamera();
    const shift = (options) =>
      defineTextMaterial((context) => {
        const material = context.createDefaultMaterial();
        material.positionNode = context.position.add(vec3(-900, 0, 0));
        return material;
      }, options);
    const label = three.createText({ font, text: 'Displaced', style: { fontSize: 16 }, material: shift() });
    label.position.x = 900;
    scene.add(label);
    const undeclared = submittedDraws(scene, camera);
    assert.ok(glyphDraws(scene).length > 0);
    assert.ok(
      glyphDraws(scene).every((draw) => draw.frustumCulled),
      'a caller material is culled by default',
    );
    assert.equal(undeclared.length, 0, 'an undeclared displacement is culled with its source');

    label.material = shift({ boundsPadding: 900 });
    assert.equal(
      submittedDraws(scene, camera).length,
      glyphDraws(scene).length,
      'a declared padding keeps the displaced label submitted',
    );
    label.position.x = 900 + 3_000;
    assert.equal(submittedDraws(scene, camera).length, 0, 'and still culls it once the padded bound (a sphere) leaves');

    label.material = shift({ frustumCulled: false });
    const neverCulled = submittedDraws(scene, camera);
    assert.ok(
      glyphDraws(scene).every((draw) => !draw.frustumCulled),
      'a material declared frustumCulled: false is never culled',
    );
    assert.equal(neverCulled.length, glyphDraws(scene).length);

    label.material = undefined;
    assert.equal(submittedDraws(scene, camera).length, 0, 'restoring the default material culls it again');
    assert.throws(() => defineTextMaterial(() => undefined, { boundsPadding: -1 }), RangeError);
    assert.throws(() => defineTextMaterial(() => undefined, { boundsPadding: Infinity }), RangeError);
    assert.throws(() => defineTextMaterial(() => undefined, { frustumCulled: 0 }), TypeError);
    label.dispose();
  });

  test(`${transformMode} a Text, Glyphs or TextGroup with frustumCulled = false is drawn off-screen`, async (t) => {
    const three = await cullingHandle(t, transformMode);
    const font = await loadFont({ baked: { bytes: await readFile(bitmapFontUrl) } }, bitmap({ strikes: [16] }));
    t.after(() => font.dispose());
    const scene = new THREE.Scene();
    const camera = viewCamera();
    const group = three.createTextGroup({ batching: 'group' });
    const member = three.createText({ font, text: 'Member', style: { fontSize: 16 } });
    const other = three.createText({ font, text: 'Other', style: { fontSize: 16 } });
    member.position.x = 600;
    other.position.x = 700;
    group.add(member, other);
    scene.add(group);
    assert.equal(submittedDraws(scene, camera).length, 0, 'both members are culled off-screen');

    member.frustumCulled = false;
    const kept = submittedDraws(scene, camera);
    assert.ok(kept.length > 0, 'an opted-out member is submitted from off-screen');
    if (transformMode === 'indexed') {
      assert.equal(kept.length, glyphDraws(scene).length, 'and keeps its whole batch drawn');
    }
    member.frustumCulled = true;
    assert.equal(submittedDraws(scene, camera).length, 0, 'opting back in culls it again');
    // Records that change while opted out must leave a current bound for when it opts back in.
    member.position.x = -4_000;
    member.frustumCulled = false;
    member.text = `${'Member '.repeat(80)}Member`;
    submittedDraws(scene, camera);
    member.frustumCulled = true;
    assertInkSubmitted(submittedDraws(scene, camera), [member], 'a member edited into view while opted out');
    member.text = 'Member';
    member.position.x = 600;
    assert.equal(submittedDraws(scene, camera).length, 0);

    group.frustumCulled = false;
    assert.equal(submittedDraws(scene, camera).length, glyphDraws(scene).length, 'an opted-out group keeps all');
    group.frustumCulled = true;
    assert.equal(submittedDraws(scene, camera).length, 0);

    const loose = three.createText({ font, text: 'Loose', style: { fontSize: 16 } });
    loose.position.x = 800;
    scene.add(loose);
    group.frustumCulled = false;
    loose.removeFromParent();
    group.add(loose);
    scene.updateMatrixWorld(true);
    assert.equal(submittedDraws(scene, camera).length, glyphDraws(scene).length, 'a Text moved into it opts out');

    group.frustumCulled = true;
    scene.updateMatrixWorld(true);
    const [glyphs] = member.split();
    scene.add(glyphs);
    glyphs.position.x = 1_000;
    member.visible = false;
    const glyphDrawsOf = () => glyphDraws(glyphs);
    assert.ok(glyphDrawsOf().length > 0, 'the detached copy publishes draws');
    assert.equal(submittedDraws(scene, camera).length, 0, 'the detached copy is culled');
    glyphs.frustumCulled = false;
    const submitted = submittedDraws(scene, camera);
    assert.ok(
      glyphDrawsOf().every((draw) => submitted.includes(draw)),
      'an opted-out Glyphs is drawn',
    );
    glyphs.dispose();
    loose.dispose();
    member.dispose();
    other.dispose();
    group.dispose();
  });
}

for (const transformMode of ['indexed', 'direct']) {
  test(`${transformMode} a Glyphs follows a deeper ancestor into and out of an opted-out TextGroup`, async (t) => {
    const three = await cullingHandle(t, transformMode);
    const font = await loadFont({ baked: { bytes: await readFile(bitmapFontUrl) } }, bitmap({ strikes: [16] }));
    t.after(() => font.dispose());
    const scene = new THREE.Scene();
    const camera = viewCamera();
    const group = three.createTextGroup({ batching: 'group' });
    group.frustumCulled = false;
    scene.add(group);
    const label = three.createText({ font, text: 'Detached', style: { fontSize: 16 } });
    scene.add(label);
    scene.updateMatrixWorld(true);
    const [glyphs] = label.split();
    label.visible = false;
    // The Glyphs keeps its own parent throughout; only an ancestor two levels up moves.
    const outer = new THREE.Group();
    const inner = new THREE.Group();
    outer.add(inner);
    inner.add(glyphs);
    scene.add(outer);
    glyphs.position.x = 1_000;
    const drawsOfGlyphs = () => glyphDraws(glyphs);
    assert.ok(drawsOfGlyphs().length > 0, 'the detached copy publishes draws');
    assert.equal(submittedDraws(scene, camera).length, 0, 'the detached copy is culled off-screen');

    group.add(outer);
    let submitted = submittedDraws(scene, camera);
    assert.ok(
      drawsOfGlyphs().every((draw) => submitted.includes(draw)),
      'a Glyphs whose ancestor moved into an opted-out group is drawn',
    );
    scene.add(outer);
    assert.equal(submittedDraws(scene, camera).length, 0, 'and is culled again once that ancestor leaves it');
    group.add(outer);
    submitted = submittedDraws(scene, camera);
    assert.ok(drawsOfGlyphs().every((draw) => submitted.includes(draw)));
    glyphs.dispose();
    label.dispose();
    group.dispose();
  });
}

for (const transformMode of ['indexed', 'direct']) {
  test(`${transformMode} detached glyph bounds follow their instance matrices`, async (t) => {
    const three = await cullingHandle(t, transformMode);
    const font = await loadFont({ baked: { bytes: await readFile(bitmapFontUrl) } }, bitmap({ strikes: [16] }));
    t.after(() => font.dispose());
    const scene = new THREE.Scene();
    const camera = viewCamera();
    const label = three.createText({ font, text: 'Split', style: { fontSize: 16 } });
    scene.add(label);
    scene.updateMatrixWorld(true);
    const [glyphs] = label.split();
    label.visible = false;
    scene.add(glyphs);
    glyphs.position.x = 1_000;
    assert.equal(submittedDraws(scene, camera).length, 0, 'the detached copy moved off-screen is culled');
    const matrix = new THREE.Matrix4();
    glyphs.getMatrixAt(0, matrix);
    matrix.setPosition(new THREE.Vector3().setFromMatrixPosition(matrix).add(new THREE.Vector3(-1_000, 0, 0)));
    glyphs.setMatrixAt(0, matrix);
    const submitted = submittedDraws(scene, camera);
    assert.ok(submitted.length > 0, 'one glyph moved back into view submits its draw');
    const world = new THREE.Matrix4();
    glyphs.getWorldMatrixAt(0, world);
    const origin = new THREE.Vector3().setFromMatrixPosition(world);
    assert.ok(
      submitted.some((draw) => draw.boundingSphere.clone().applyMatrix4(draw.matrixWorld).containsPoint(origin)),
      'the moved glyph lies inside its draw bound',
    );
    glyphs.dispose();
    label.dispose();
  });
}

/** Whether a label is drawn and its ink reaches the 200 x 100 view of {@link viewCamera}. */
function inkReachesView(label) {
  for (let node = label; node !== null; node = node.parent) {
    if (!node.visible) return false;
    if (node.isScene) break;
    if (node.parent === null) return false;
  }
  const ink = label.computeBoundingBox();
  if (ink.isEmpty()) return false;
  const world = ink.clone().applyMatrix4(label.matrixWorld);
  return world.max.x >= -100 && world.min.x <= 100 && world.max.y >= -50 && world.min.y <= 50;
}

/**
 * The layout engine's ink box is the oracle: after a frame is published, every label whose ink reaches the view lies
 * inside the bound of a draw the renderer would submit. A bound kept from before a change that moved ink into view
 * fails it.
 */
function assertVisibleInkSubmitted(scene, camera, labels, stage) {
  const submitted = submittedDraws(scene, camera);
  assertInkSubmitted(submitted, labels.filter(inkReachesView), stage);
}

for (const transformMode of ['indexed', 'direct']) {
  test(`${transformMode} bounds kept across a publication miss nothing it changed`, async (t) => {
    const three = await cullingHandle(t, transformMode);
    const font = await loadFont({ baked: { bytes: await readFile(bitmapFontUrl) } }, bitmap({ strikes: [16] }));
    t.after(() => font.dispose());
    const scene = new THREE.Scene();
    const camera = viewCamera();
    const style = { fontSize: 16 };
    // Three rows published in order, each left of the view; narrow glyphs keep a label there and wide ones of the
    // same count bring its ink into view.
    const rows = [];
    const labels = [];
    for (let row = 0; row < 3; row += 1) {
      const group = three.createTextGroup({ batching: 'group' });
      group.position.y = 30 - row * 30;
      for (let column = 0; column < 2; column += 1) {
        const label = three.createText({ font, text: 'i'.repeat(24), style });
        label.position.set(-360 - column * 120, 0, 0);
        group.add(label);
        labels.push(label);
      }
      scene.add(group);
      rows.push(group);
    }
    const check = (stage) => assertVisibleInkSubmitted(scene, camera, labels, stage);
    assert.equal(submittedDraws(scene, camera).length, 0, 'every row starts off-screen');

    labels[2].text = 'W'.repeat(24);
    scene.updateMatrixWorld(true);
    assert.ok(inkReachesView(labels[2]), 'the wide glyphs reach the view');
    check('an edit that keeps the glyph count widens a middle label into view');
    labels[2].text = 'i'.repeat(24);
    assert.equal(submittedDraws(scene, camera).length, 0, 'and narrows it out again');

    // A longer first label moves the records of every later draw; they are still measured where they now are.
    labels[0].text = 'i'.repeat(40);
    check('a longer first label moves later records');
    labels[4].text = 'W'.repeat(24);
    check('a moved label is then edited into view');
    labels[4].text = 'i'.repeat(24);
    labels[0].text = 'i'.repeat(8);
    labels[5].text = 'W'.repeat(24);
    check('a shorter first label and a later label widened in one publication');
    labels[5].text = 'i'.repeat(24);

    // A deferred measurement must survive another shift, even when only an earlier label changes.
    rows[2].frustumCulled = false;
    labels[0].text = 'i'.repeat(16);
    labels[4].text = 'W'.repeat(24);
    submittedDraws(scene, camera);
    labels[0].text = 'i'.repeat(32);
    rows[2].frustumCulled = true;
    check('a shifted row edited while opted out becomes visible when culling resumes');
    labels[4].text = 'i'.repeat(24);
    labels[0].text = 'i'.repeat(8);
    assert.equal(submittedDraws(scene, camera).length, 0, 'the restored narrow row is culled again');

    // Two counts that cancel leave a later run at its old start and length with every record between rewritten.
    labels[0].text = 'i'.repeat(16);
    labels[1].text = 'i'.repeat(16);
    check('two length changes that cancel');
    labels[2].text = 'W'.repeat(24);
    labels[0].text = 'i'.repeat(20);
    labels[1].text = 'i'.repeat(12);
    check('cancelling length changes before a label widened in the same publication');
    labels[2].text = 'i'.repeat(24);

    // Mounts, removals and reorders between draws, each followed by an edit of a label they moved.
    const mounted = three.createText({ font, text: 'W'.repeat(30), style });
    mounted.position.set(-360, 0, 0);
    rows[0].add(mounted);
    labels.push(mounted);
    check('a label mounted into the first row reaches the view');
    labels[3].text = 'W'.repeat(24);
    check('a label after the mount is widened');
    mounted.removeFromParent();
    check('the mounted label is removed');
    labels[3].text = 'i'.repeat(24);
    labels[5].text = 'W'.repeat(24);
    check('a label after the removal is widened');
    rows[2].remove(labels[5]);
    rows[0].add(labels[5]);
    check('a visible label moves to another row');
    scene.remove(rows[1]);
    scene.add(rows[1]);
    labels[2].text = 'W'.repeat(24);
    check('a row reordered after its siblings is edited');
    rows[0].remove(labels[0]);
    rows[0].add(labels[0]);
    labels[0].text = 'W'.repeat(40);
    check('a member reordered within its row is edited');

    // Removing the first row publishes no record: the draws that remain take over other runs of unwritten bytes.
    for (const label of labels) label.text = 'i'.repeat(24);
    labels[2].text = 'W'.repeat(24);
    check('one middle label is wide before the first row leaves');
    scene.remove(rows[0]);
    check('the first row is removed and the rows after it stay drawn');
    scene.add(rows[0]);
    check('the first row is added back after its siblings');

    // A draw nobody tests misses a publication: a later one that writes elsewhere must not vouch for it. An underline
    // is read from its own records alone, with no placement entry to give the change away.
    for (const label of labels) label.text = 'i'.repeat(24);
    const underlined = { fontSize: 16, decoration: { underline: true } };
    const alone = three.createTextGroup({ batching: 'group' });
    const ruled = three.createText({ font, text: 'i'.repeat(4), style: underlined });
    ruled.position.x = -300;
    alone.add(ruled);
    scene.add(alone);
    labels[4].style = underlined;
    assert.equal(submittedDraws(scene, camera).length, 0, 'the underlined labels start off-screen');
    alone.visible = false;
    ruled.text = 'W'.repeat(40);
    submittedDraws(scene, camera);
    // The other underline's draw has caught up with the hidden edit; this one rewrites only its own rectangle.
    labels[4].text = 'M'.repeat(24);
    labels[4].position.x = -900;
    submittedDraws(scene, camera);
    alone.visible = true;
    const shown = submittedDraws(scene, camera);
    assertInkSubmitted(shown, [ruled], 'a row edited while hidden is shown after another publication');
    assert.ok(
      shown.some((draw) => draw.userData.pmndrsGlyphPrimitiveKind === 'decoration'),
      'the underline widened while hidden is drawn once shown',
    );
    labels[4].style = style;
    labels[4].position.x = -360;
    ruled.dispose();
    alone.dispose();

    // Alignment moves the glyphs of a line by its placement entry alone.
    for (const label of labels) label.text = 'i'.repeat(24);
    labels[3].constraints = { width: { mode: 'exact', size: 500 } };
    labels[3].position.x = -560;
    assert.equal(submittedDraws(scene, camera).length, 0, 'a start-aligned label in a wide box is off-screen');
    labels[3].layout = { align: 'end' };
    scene.updateMatrixWorld(true);
    assert.ok(inkReachesView(labels[3]), 'aligned to the end of its box the label reaches the view');
    check('a label moved by its alignment');
    labels[3].layout = { align: 'start' };
    assert.equal(submittedDraws(scene, camera).length, 0, 'and culled again at the start');
    labels[3].constraints = {};
    labels[3].position.x = -360;

    // An off-screen edit followed by a move into view: the bound measured after the edit is the one that moves.
    for (const label of labels) label.text = 'i'.repeat(24);
    assert.equal(submittedDraws(scene, camera).length, 0, 'every label is narrow and off-screen again');
    labels[4].text = 'W'.repeat(60);
    labels[4].position.x = 400;
    assert.equal(submittedDraws(scene, camera).length, 0, 'a label edited off-screen stays culled');
    labels[4].position.x = -700;
    check('and enters the view by its edited extent');

    for (const label of labels) label.dispose();
    for (const group of rows) group.dispose();
  });

  test(`${transformMode} a draw that takes over records nothing rewrote is measured again`, async (t) => {
    const three = await cullingHandle(t, transformMode);
    const font = await loadFont({ baked: { bytes: await readFile(bitmapFontUrl) } }, bitmap({ strikes: [16] }));
    t.after(() => font.dispose());
    const scene = new THREE.Scene();
    const camera = viewCamera();
    const style = { fontSize: 16 };
    const first = three.createTextGroup({ batching: 'group' });
    const second = three.createTextGroup({ batching: 'group' });
    const far = three.createText({ font, text: 'far', style });
    const joining = three.createText({ font, text: 'joining', style });
    const after = three.createText({ font, text: 'after', style });
    far.position.set(-600, 0, 0);
    joining.position.set(-40, 30, 0);
    after.position.set(-40, -20, 0);
    first.add(far);
    second.add(after);
    // Published in this order, so the standalone label's records sit between the two rows'.
    scene.add(first, joining, second);
    const labels = [far, joining, after];
    assertVisibleInkSubmitted(scene, camera, labels, 'a standalone label between two rows');
    // The first row's run lengthens over the label's records and each later draw takes the run after its own; the
    // publication rewrites none of them.
    first.add(joining);
    assertVisibleInkSubmitted(scene, camera, labels, 'the label joins the row published before it');
    scene.add(joining);
    assertVisibleInkSubmitted(scene, camera, labels, 'and leaves it');
    scene.remove(first);
    assertVisibleInkSubmitted(scene, camera, labels, 'the first row is removed');
    for (const label of labels) label.dispose();
    first.dispose();
    second.dispose();
  });

  test(`${transformMode} a seeded sequence of edits, mounts, moves and opt-outs never culls ink in view`, async (t) => {
    const three = await cullingHandle(t, transformMode);
    const font = await loadFont({ baked: { bytes: await readFile(bitmapFontUrl) } }, bitmap({ strikes: [16] }));
    t.after(() => font.dispose());
    const scene = new THREE.Scene();
    const camera = viewCamera();
    let state = 0x9e3779b9;
    const random = (bound) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return Math.floor((state / 0x1_0000_0000) * bound);
    };
    const text = (count) => (random(2) === 0 ? 'i' : 'W').repeat(count);
    const groups = Array.from({ length: 4 }, (_, index) => {
      const group = three.createTextGroup({ batching: 'group' });
      group.position.y = 36 - index * 24;
      scene.add(group);
      return group;
    });
    const parents = [...groups, scene];
    const labels = [];
    const mount = () => {
      const label = three.createText({ font, text: text(1 + random(30)), style: { fontSize: 16 } });
      label.position.set(-500 + random(500), random(8), 0);
      parents[random(parents.length)].add(label);
      labels.push(label);
    };
    for (let index = 0; index < 12; index += 1) mount();
    const sameCount = (label) => (label.text = text(label.text.length));
    const anyGroup = () => groups[random(groups.length)];
    const operations = [
      // An edit that keeps the glyph count writes only its own records, so it is drawn most often: every other
      // draw must keep its bound and this one must not.
      sameCount,
      sameCount,
      sameCount,
      sameCount,
      (label) => (label.text = text(1 + random(40))),
      (label) => (label.position.x = -500 + random(600)),
      (label) => (label.visible = !label.visible),
      (label) => (label.frustumCulled = !label.frustumCulled),
      (label) => (label.layout = { align: ['start', 'center', 'end'][random(3)] }),
      (label) => (label.constraints = random(2) === 0 ? {} : { width: { mode: 'exact', size: 100 + random(500) } }),
      (label) => {
        const parent = label.parent;
        label.removeFromParent();
        parent.add(label);
      },
      (label) => parents[random(parents.length)].add(label),
      () => (anyGroup().position.x = random(120) - 60),
      () => {
        const group = anyGroup();
        group.frustumCulled = !group.frustumCulled;
      },
      () => {
        const group = anyGroup();
        group.visible = !group.visible;
      },
      () => {
        const group = anyGroup();
        if (group.parent === null) scene.add(group);
        else scene.remove(group);
      },
      (label) => {
        if (labels.length <= 6) return;
        labels.splice(labels.indexOf(label), 1);
        label.dispose();
      },
      () => {
        if (labels.length < 20) mount();
      },
    ];
    let culled = 0;
    for (let step = 0; step < 1_500; step += 1) {
      // Up to three changes share one publication.
      const names = [];
      for (let change = random(3); change >= 0; change -= 1) {
        const operation = random(operations.length);
        operations[operation](labels[random(labels.length)]);
        names.push(operation);
      }
      const stage = `step ${String(step)} (operations ${names.join(', ')})`;
      assertVisibleInkSubmitted(scene, camera, labels, stage);
      culled += glyphDraws(scene).length - submittedDraws(scene, camera).length;
    }
    assert.ok(culled > 0, 'the sequence leaves draws off-screen for the frustum test to cull');
    for (const label of labels) label.dispose();
    for (const group of groups) group.dispose();
  });
}
