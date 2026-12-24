import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { glyph, txt, bitmap } from '@pmndrs/glyph';
import { loadFont } from '../../dist/loader.js';
import { defineTextMaterial, defineThreeConfig, span as textSpan } from '@pmndrs/glyph/three';
import { threeSystemBuffers } from '../../dist/three/codec.js';
import * as THREE from 'three/webgpu';
import { assertCommitted, endRender } from '../support/three-render.mjs';
import {
  fontUrl,
  glyphAttribute,
  createThreeTestHandle,
  createThreeFontDomain,
  dataUrl,
  rootDraws,
} from '../support/three-cases.mjs';
import { loadInterBitmap } from '../support/inter-bitmap-font.mjs';

test('a root restores its draw object when the host clears and reattaches the authored tree', async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await loadInterBitmap(t);
  const scene = new THREE.Scene();
  const ancestor = new THREE.Group();
  const texts = ['A', 'B', 'C'].map((text) => three.createText({ font, text }));
  const sentinel = three.createText({ font, text: 'D' });
  const glyphCount = () => rootDraws(scene).reduce((count, draw) => count + draw.geometry.instanceCount, 0);
  ancestor.add(...texts);
  scene.add(ancestor, sentinel);
  try {
    scene.updateMatrixWorld(true);
    assert.equal(glyphCount(), 4);

    scene.remove(ancestor);
    scene.updateMatrixWorld(true);
    assert.equal(glyphCount(), 1, 'ancestor removal retires every consecutive entry, retaining the sibling');
    assert.equal(texts[0].measure().glyphCount, 1, 'detached text remains synchronously measurable');
    glyph.shape();
    assert.equal(glyphCount(), 1, 'a detached query does not restore removed scene membership');

    scene.add(ancestor);
    scene.updateMatrixWorld(true);
    assert.equal(glyphCount(), 4, 'reattachment restores all retired entries');

    scene.clear();
    assert.equal(scene.getObjectByName('@pmndrs/glyph:anonymous'), undefined);
    scene.add(ancestor, sentinel);
    scene.updateMatrixWorld(true);
    assert.ok(
      scene.getObjectByName('@pmndrs/glyph:anonymous'),
      'the stable scene identity must not hide a detached draw object',
    );
    assert.equal(glyphCount(), 4);
  } finally {
    for (const text of [...texts, sentinel]) text.dispose();
  }
});

test('a scene of text is disposed while it is walked, and is left with what the application put there', async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await loadInterBitmap(t);
  for (const lastFirst of [false, true]) {
    const scene = new THREE.Scene();
    const mesh = new THREE.Mesh();
    const group = three.createTextGroup({ font });
    const grouped = three.createText({ font, text: 'B' });
    group.add(grouped);
    const authored = [three.createText({ font, text: 'A' }), group, mesh];
    scene.add(...(lastFirst ? authored.toReversed() : authored));
    scene.updateMatrixWorld(true);
    assert.ok(scene.getObjectByName('@pmndrs/glyph:anonymous'));
    const visited = [];
    scene.traverse((object) => {
      visited.push(object);
      object.dispose?.();
    });
    for (const object of [...authored, grouped]) assert.ok(visited.includes(object));
    await Promise.resolve();
    const left = scene.children.map((child) => authored.indexOf(child));
    assert.deepEqual(left.toSorted(), [0, 1, 2]);
  }
});

test('a scene made right after another is disposed draws in its first frame', async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await loadInterBitmap(t);
  for (let round = 0; round < 3; round += 1) {
    const scene = new THREE.Scene();
    const text = three.createText({ font, text: 'A' });
    scene.add(text);
    scene.updateMatrixWorld(true);
    assert.equal(rootDraws(scene).length, 1, `round ${round}`);
    scene.traverse((object) => object.dispose?.());
  }
});

test('Three Text and TextGroup late-bind, synchronize, reparent, and dispose through the scene graph', async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await loadInterBitmap(t);
  const emptyScene = new THREE.Scene();
  const initiallyEmpty = three.createText({ font, text: '' });
  emptyScene.add(initiallyEmpty);
  emptyScene.updateMatrixWorld(true);
  assertCommitted(initiallyEmpty, 'an empty paragraph must publish without a no-op text mutation');
  initiallyEmpty.text = 'A';
  emptyScene.updateMatrixWorld(true);
  assertCommitted(initiallyEmpty, 'an initially empty paragraph must accept its first text edit');
  assert.equal(initiallyEmpty.measure().glyphCount, 1);
  initiallyEmpty.dispose();

  const red = textSpan({ color: '#ff0000' });
  const green = textSpan({ color: '#00ff00' });
  const editedSpans = three.createText({ font, text: txt`${red`AB`}${green`CD`}` });
  // Text and structural span fragments are authored together. `set` receives a new document and
  // still derives the narrow engine edit from the two flattened strings.
  editedSpans.set({
    text: txt`${red`AXB`}Y${green`CD`}`,
  });
  assert.equal(editedSpans.text, 'AXBYCD');
  editedSpans.set({
    text: txt`${red`A`}${green`CD`}`,
  });
  assert.equal(editedSpans.text, 'ACD');
  // Stating a plain string replaces the structural document rather than retaining hidden ranges.
  editedSpans.text = 'ACD!';
  assert.equal(editedSpans.text, 'ACD!');
  editedSpans.dispose();

  const scene = new THREE.Scene();
  const group = three.createTextGroup({ renderOrder: 12 });
  const container = new THREE.Object3D();
  const label = three.createText({ font, text: 'First frame' });
  container.add(label);
  group.add(container);
  scene.add(group);

  assert.equal(label.bound, true, 'construction binds desired state to its required handle root');
  assert.equal(rootDraws(scene).length, 0, 'construction and add must not publish or realize draws eagerly');
  scene.updateMatrixWorld();
  assert.equal(label.bound, true);
  assert.equal(label.textGroup, group);
  assert.equal(group.textCount, 1);
  assertCommitted(group);
  const firstDraws = rootDraws(scene);
  assert.ok(firstDraws.length > 0);
  assert.equal(firstDraws[0].geometry.instanceCount, 10, 'the GPU plan omits the non-rendering space glyph');
  assert.equal(firstDraws[0].renderOrder, 12);
  const measurement = label.measure();
  assert.ok(measurement, 'layout measurement must be available from the current Rust preparation');
  assert.equal(measurement.width, measurement.contentWidth);
  assert.equal(measurement.height, measurement.contentHeight);
  assert.ok(measurement.firstBaseline > 0);
  assert.equal(measurement.firstBaseline, measurement.lastBaseline);
  assert.equal(measurement.overflowed, false);
  assert.equal(measurement.glyphCount, 11, 'layout summary retains the non-rendering space glyph');
  assert.equal(measurement.lineCount, 1);
  assert.equal(measurement.missingGlyphCount, 0);
  assert.equal(label.measure(), measurement, 'an unchanged committed layout must reuse its queried measurement');
  const inspection = label.glyphs();
  assert.ok(inspection, 'per-glyph layout must be copied from the current Rust preparation');
  assert.equal(inspection.glyphIds.length, measurement.glyphCount);
  assert.equal(inspection.glyphStableIds.length, inspection.glyphIds.length);
  assert.equal(inspection.lineGlyphCounts.length, measurement.lineCount);
  const expectedFirstX = inspection.x[0];
  inspection.x.fill(-12345);
  const repeatedInspection = label.glyphs();
  assert.notEqual(repeatedInspection, inspection, 'each inspection owns the mutable columns it exposes');
  assert.equal(repeatedInspection.x[0], expectedFirstX, 'caller mutation cannot corrupt the retained inspection');
  assert.equal(rootDraws(scene)[0], firstDraws[0]);

  const displayedGlyphs = label.measureGlyphs();
  assert.equal(displayedGlyphs?.length, measurement.glyphCount);
  assert.ok(displayedGlyphs?.every((entry) => entry.drawnOrigin.equals(entry.shapedOrigin)));
  assert.ok(displayedGlyphs?.[0].localAdvanceBounds.getSize(new THREE.Vector3()).x > 0);
  const [shown] = displayedGlyphs;
  const { localInkBounds: ink, localAdvanceBounds: advance } = shown;
  assert.deepEqual(shown.anchorPoint({ x: 'min', y: 'max' }, 'advance').toArray(), [advance.min.x, advance.max.y, 0]);
  assert.deepEqual(shown.anchorPoint({ x: 'min', y: 'min' }).toArray(), [ink.min.x, ink.min.y, 0]);
  assert.deepEqual(shown.anchorPoint({ x: 'max', y: 'center' }).toArray(), [ink.max.x, (ink.min.y + ink.max.y) / 2, 0]);
  const rightAnchored = three.createText({
    font,
    text: label.text,
    style: label.style,
    constraints: { ...label.constraints, anchor: { x: 'right' } },
  });
  const [moved] = rightAnchored.measureGlyphs();
  const shift = -rightAnchored.measure().width;
  assert.equal(moved.shapedOrigin.x, shown.shapedOrigin.x + shift, 'the anchor moves each measured origin');
  assert.ok(Math.abs(moved.localInkBounds.min.x - ink.min.x - shift) < 1e-4, 'and its measured bounds with it');
  rightAnchored.dispose();

  group.renderOrder = 20;
  scene.updateMatrixWorld(true);
  assert.equal(firstDraws[0].renderOrder, 20, 'scene traversal must update grouped draw proxies');

  group.renderOrder = 21;
  group.updateMatrixWorld(true);
  assert.equal(firstDraws[0].renderOrder, 21, 'direct group traversal must update existing draw proxies');

  label.renderOrder = 7;
  scene.updateMatrixWorld();
  assert.equal(rootDraws(scene)[0].renderOrder, 21);
  assert.equal(firstDraws[0].geometry.instanceCount, 10, 'render-order-only updates must preserve the Rust plan');

  label.text = 'Only the final desired value';
  label.text = 'Updated';
  scene.updateMatrixWorld();
  assert.ok(rootDraws(scene).length > 0);
  assert.equal(rootDraws(scene)[0], firstDraws[0]);
  assert.equal(
    firstDraws[0].geometry.instanceCount,
    7,
    'compatible revisions must retain draws and resize live counts',
  );
  assert.notEqual(label.measure(), measurement, 'a semantic update must invalidate the measurement cache');
  assert.notEqual(label.glyphs(), inspection, 'a semantic update must invalidate the inspection cache');

  scene.add(label);
  scene.updateMatrixWorld();
  assert.equal(label.textGroup, undefined);
  assert.equal(label.bound, true, 'a directly attached Text must own an implicit batch');
  assert.equal(group.textCount, 0);

  group.add(label);
  scene.updateMatrixWorld();
  group.dispose();
  assert.equal(group.disposed, true);
  assert.equal(label.disposed, false);
  assert.equal(label.bound, true, 'TextGroup disposal cannot tear down its root-owned publication');
  assert.equal(label.textGroup, group, 'scene hierarchy remains authoritative until the host reparents the Text');

  scene.add(label);
  scene.updateMatrixWorld();
  assert.equal(label.bound, true, 'text retained by a disposed group can bind elsewhere');

  // Typography tier: first-line indent shifts the pen and the measured width;
  // paragraph spacing shifts the first baseline and carries in the block extent.
  const plainShort = three.createText({ font, text: 'Whisper' });
  const indented = three.createText({ font, text: 'Whisper', layout: { firstLineIndent: 30 } });
  const spaced = three.createText({ font, text: 'Whisper', layout: { spaceBefore: 8, spaceAfter: 6 } });
  for (const paragraph of [plainShort, indented, spaced]) scene.add(paragraph);
  scene.updateMatrixWorld();
  const plainMeasure = plainShort.measure();
  const indentedMeasure = indented.measure();
  const spacedMeasure = spaced.measure();
  assert.equal(plainMeasure.lineCount, 1);
  assert.equal(indentedMeasure.lineCount, 1);
  assert.equal(indentedMeasure.contentWidth, plainMeasure.contentWidth + 30);
  assert.equal(indented.glyphs().x[0], plainShort.glyphs().x[0] + 30);
  assert.equal(spacedMeasure.firstBaseline, plainMeasure.firstBaseline + 8);
  assert.equal(spacedMeasure.contentHeight, plainMeasure.contentHeight + 8 + 6);
  for (const paragraph of [plainShort, indented, spaced]) {
    paragraph.removeFromParent();
    paragraph.dispose();
  }

  // An unbounded justified last line fills the box; bounded word and letter growth may leave it short.
  const justifyLayout = (justify, lastLine) => ({
    align: 'justify',
    ...(justify === undefined ? {} : { justify }),
    lastLine,
  });
  const justifyConstraints = { width: { mode: 'exact', size: 300 } };
  const natural = three.createText({
    font,
    text: 'pack my box',
    constraints: justifyConstraints,
    layout: justifyLayout(undefined, 'auto'),
  });
  const filled = three.createText({
    font,
    text: 'pack my box',
    constraints: justifyConstraints,
    layout: justifyLayout(undefined, 'justify'),
  });
  const capped = three.createText({
    font,
    text: 'pack my box',
    constraints: justifyConstraints,
    layout: justifyLayout({ maxWordSpaceRatio: 1, letterSpaceExpansion: 0.5 }, 'justify'),
  });
  for (const paragraph of [natural, filled, capped]) scene.add(paragraph);
  scene.updateMatrixWorld();
  const naturalMeasure = natural.measure();
  const filledMeasure = filled.measure();
  const cappedMeasure = capped.measure();
  assert.equal(naturalMeasure.lineCount, 1);
  assert.ok(naturalMeasure.contentWidth < 300, 'auto last line keeps its natural advance');
  assert.equal(filledMeasure.contentWidth, 300, 'justified last line fills the exact box');
  const cappedGaps = cappedMeasure.glyphCount - 1;
  assert.equal(
    cappedMeasure.contentWidth,
    naturalMeasure.contentWidth + cappedGaps * 0.5,
    'capped word spaces spill into bounded letter gaps',
  );
  for (const paragraph of [natural, filled, capped]) {
    paragraph.removeFromParent();
    paragraph.dispose();
  }

  // Ordered columns do not balance: reducing the height must move the paragraph tail into the second region.
  const columnText = 'the quick brown fox jumps over the lazy dog and keeps running until the column turns';
  const columnMeasureWidth = (420 - 20) / 2;
  const reference = three.createText({
    font,
    text: columnText,
    constraints: { width: { mode: 'exact', size: columnMeasureWidth } },
  });
  scene.add(reference);
  scene.updateMatrixWorld();
  const referenceMeasure = reference.measure();
  assert.ok(referenceMeasure.lineCount >= 4, 'the fixture text must wrap well past two lines at the column measure');
  const columnHeight = Math.ceil(referenceMeasure.contentHeight * 0.6);
  const twoColumns = three.createText({
    font,
    text: columnText,
    constraints: { width: { mode: 'exact', size: 420 }, height: { mode: 'exact', size: columnHeight } },
    layout: { columns: { count: 2, gap: 20 } },
  });
  scene.add(twoColumns);
  scene.updateMatrixWorld();
  const doubleMeasure = twoColumns.measure();
  assert.equal(doubleMeasure.overflowed, false, 'two columns at 60% height must hold the whole text');
  assert.ok(
    doubleMeasure.contentHeight <= columnHeight,
    'the columned block extent must stay inside the column height',
  );
  const columnStarts = twoColumns.glyphs().x;
  const secondColumnStart = columnMeasureWidth + 20;
  assert.ok(
    Array.from(columnStarts).some((x) => x >= secondColumnStart),
    'glyphs must flow into the second column',
  );
  assert.throws(
    () => three.createText({ font, text: columnText, layout: { columns: { count: 2 } } }),
    /columns/,
    'columns without an exact width must be rejected',
  );
  assert.throws(
    () =>
      three.createText({
        font,
        text: columnText,
        constraints: { width: { mode: 'exact', size: 420 } },
        layout: { columns: { count: 2 } },
      }),
    /columns/,
    'columns without a bounded height must be rejected',
  );
  for (const paragraph of [reference, twoColumns]) {
    paragraph.removeFromParent();
    paragraph.dispose();
  }

  label.removeFromParent();
  label.dispose();
});

test('nested TextGroup nodes inherit presentation without creating nested publication boundaries', async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await loadInterBitmap(t);
  const inheritedMaterial = defineTextMaterial((context) => {
    const material = context.createDefaultMaterial();
    material.name = 'outer-inherited';
    return material;
  });
  const scene = new THREE.Scene();
  const outer = three.createTextGroup({ material: inheritedMaterial, pixelSnapping: true, renderOrder: 31 });
  const inner = three.createTextGroup();
  const label = three.createText({ font, text: 'Nested hierarchy' });
  inner.add(label);
  outer.add(inner);
  scene.add(outer);
  scene.updateMatrixWorld(true);

  try {
    const draws = rootDraws(scene);
    assert.equal(draws.length, 1, 'compatible nested descendants remain in the root-wide batch stream');
    assert.equal(draws[0].material.name, 'outer-inherited');
    assert.equal(draws[0].renderOrder, 31);
    assert.equal(label.textGroup, inner, 'Text exposes its nearest hierarchy parent');
    assert.equal(inner.children.includes(label), true);
    assert.equal(outer.children.includes(inner), true);
    assert.equal(
      inner.children.some((child) => child.isMesh),
      false,
    );
    assert.equal(
      outer.children.some((child) => child.isMesh),
      false,
    );
    assert.equal(
      scene.children.filter((child) => child.name.startsWith('@pmndrs/glyph:')).length,
      1,
      'nested groups do not create draw roots',
    );
  } finally {
    label.dispose();
    inner.dispose();
    outer.dispose();
  }
});

test('cached Three presentation still rejects nonfinite child and draw order', async (t) => {
  for (const grouped of [false, true]) {
    await t.test(grouped ? 'grouped child rank' : 'standalone draw order', async (caseContext) => {
      const three = await createThreeTestHandle(caseContext);
      const font = await loadFont({ baked: { bytes: await readFile(fontUrl) } }, bitmap({ strikes: [16] }));
      const scene = new THREE.Scene();
      const label = three.createText({ font, text: 'Cached presentation' });
      const group = grouped ? three.createTextGroup() : undefined;
      if (group === undefined) scene.add(label);
      else {
        group.add(label);
        scene.add(group);
      }
      try {
        scene.updateMatrixWorld(true);
        const [acceptedDraw] = rootDraws(scene);
        assert.ok(acceptedDraw);
        scene.updateMatrixWorld(true);
        assert.equal(rootDraws(scene)[0], acceptedDraw, 'unchanged presentation retains its accepted draw');

        label.renderOrder = Number.POSITIVE_INFINITY;
        scene.updateMatrixWorld(true);
        assert.throws(() => endRender(scene), /renderOrder must be finite/u);
        assert.equal(rootDraws(scene)[0], acceptedDraw, 'invalid presentation preserves the accepted draw');

        label.renderOrder = 0;
        label.text = 'Recovered presentation';
        scene.updateMatrixWorld(true);
        assertCommitted(label, 'a valid authored update recovers the same retained label');
        assert.equal(rootDraws(scene)[0], acceptedDraw);
      } finally {
        label.dispose();
        group?.dispose();
        font.dispose();
      }
    });
  }
});

test('TextGroup drops disposed descendants and reuses their committed transform identities', async (t) => {
  const three = await createThreeTestHandle(t);
  const fontDomain = createThreeFontDomain();
  const font = await fontDomain.loadFont({ baked: dataUrl(await readFile(fontUrl)) }, bitmap({ strikes: [16] }));
  const scene = new THREE.Scene();
  const group = three.createTextGroup();
  const survivor = three.createText({ font, text: 'A' });
  group.add(survivor);
  scene.add(group);
  scene.updateMatrixWorld();

  let retainedTransformBytes;
  for (let index = 0; index < 12; index += 1) {
    const transient = three.createText({ font, text: 'B' });
    group.add(transient);
    scene.updateMatrixWorld();
    const draw = rootDraws(scene)[0];
    assert.ok(draw);
    const transformBytes = draw.geometry.getAttribute('_pmndrsGlyphTransforms').array.byteLength;
    retainedTransformBytes ??= transformBytes;
    assert.equal(transformBytes, retainedTransformBytes, 'committed removals must make transform identities reusable');

    transient.dispose();
    assert.doesNotThrow(
      () => scene.updateMatrixWorld(),
      'a disposed child may remain attached until its host removes it',
    );
    assertCommitted(group);
    assert.equal(group.textCount, 1);
    transient.removeFromParent();
  }

  const draw = rootDraws(scene)[0];
  assert.equal(draw.geometry.instanceCount, 1);
  group.dispose();
  survivor.dispose();
  font.dispose();
  fontDomain.dispose();
});

test('indexed draws allocate and recycle transform records within each root', async (t) => {
  const three = await createThreeTestHandle(t, defineThreeConfig({ transformMode: 'indexed' }));
  const font = await loadFont({ baked: { bytes: await readFile(fontUrl) } }, bitmap({ strikes: [16] }));
  const scene = new THREE.Scene();
  const labels = [];
  t.after(() => {
    for (const label of labels) label.dispose();
    font.dispose();
  });
  const add = (root, x) => {
    const label = root.createText({ font, text: 'A' });
    label.position.x = x;
    labels.push(label);
    scene.add(label);
    return label;
  };
  const records = (name) => {
    const [draw] = rootDraws(scene, name);
    const indices = draw.geometry.getAttribute(glyphAttribute(threeSystemBuffers.transformIndex.id));
    const table = draw.geometry.getAttribute('_pmndrsGlyphTransforms');
    return Array.from({ length: draw.geometry.instanceCount }, (_, i) => {
      const index = indices.getX(draw.userData.pmndrsGlyphRunStart + i);
      return [index, table.array[index * 16 + 12]];
    });
  };

  const panel = three('panel');
  const first = add(panel, 2);
  add(three('hud'), 5);
  add(panel, 7);
  scene.updateMatrixWorld(true);
  assert.deepEqual(records('hud'), [[1, 5]]);
  assert.deepEqual(records('panel'), [
    [1, 2],
    [2, 7],
  ]);

  first.dispose();
  scene.updateMatrixWorld(true);
  assert.deepEqual(records('panel'), [[2, 7]]);
  add(panel, 9);
  scene.updateMatrixWorld(true);
  assert.deepEqual(records('panel'), [
    [2, 7],
    [1, 9],
  ]);
  assert.deepEqual(records('hud'), [[1, 5]]);
});

test('moving Text keeps indexed-transform upload ranges bounded while no host uploads them', async (t) => {
  const three = await createThreeTestHandle(t);
  const fontDomain = createThreeFontDomain();
  const font = await fontDomain.loadFont({ baked: dataUrl(await readFile(fontUrl)) }, bitmap({ strikes: [16] }));
  const root = three('transform-range-bound');
  const scene = new THREE.Scene();
  const group = root.createTextGroup();
  const labels = Array.from({ length: 8 }, (_, index) => root.createText({ font, text: String(index) }));
  group.add(...labels);
  scene.add(group);
  scene.updateMatrixWorld();

  const transforms = rootDraws(scene, 'transform-range-bound')[0].geometry.getAttribute('_pmndrsGlyphTransforms');
  const rows = transforms.array.length / 16;
  const moveEveryLabel = () => {
    for (const label of labels) label.position.x += 1;
    scene.updateMatrixWorld();
  };
  // A host clears update ranges only when it uploads the attribute. Nothing renders here, as when the draws are hidden.
  for (let frame = 0; frame < 4 * rows; frame += 1) moveEveryLabel();
  assert.ok(transforms.updateRanges.length > 0, 'moved transforms offer an upload range');
  assert.ok(
    transforms.updateRanges.length <= rows + labels.length,
    `pending ranges stay bounded by the table, received ${transforms.updateRanges.length} for ${rows} rows`,
  );

  // The WebGL2 fallback samples the table through this texture and never reads or clears update ranges.
  const texture = new THREE.DataTexture();
  transforms.pbo = texture;
  for (let frame = 0; frame < 4 * rows; frame += 1) moveEveryLabel();
  assert.ok(texture.version > 0, 'moved transforms dirty the WebGL2 texture');
  assert.equal(transforms.updateRanges.length, 0, 'a texture-backed table keeps no update ranges');
  const { version } = texture;
  scene.updateMatrixWorld();
  assert.equal(texture.version, version, 'an unchanged frame leaves the WebGL2 texture clean');

  root.dispose();
  for (const label of labels) label.dispose();
  group.dispose();
  font.dispose();
  fontDomain.dispose();
});

// Three caches a parent's child count before visiting its children, so a root that leaves its Scene mid-traversal must
// not shorten that list: the traversal would visit `undefined` or skip the objects after the root's.
for (const attached of [false, true]) {
  const variant = attached ? 'an attached root' : 'a discovered root';
  for (const [path, unbind] of [
    ['before the traversal', (context) => context.group.removeFromParent()],
    ['from an onLayout callback', (context) => context.duringLayout(() => context.group.removeFromParent())],
    [
      'by disposing the root from an onLayout callback',
      (context) => context.duringLayout(() => context.root.dispose()),
    ],
  ]) {
    test(`Three keeps the Scene traversal intact when ${variant} loses its last text ${path}`, async (t) => {
      const three = await createThreeTestHandle(t);
      const font = await loadFont({ baked: dataUrl(await readFile(fontUrl)) }, bitmap({ strikes: [16] }));
      t.after(() => font.dispose());
      const root = three('scene-unbind');
      const scene = new THREE.Scene();
      if (attached) root.attach(scene);
      const group = root.createTextGroup();
      const label = root.createText({ font, text: 'Leaving' });
      group.add(label);
      // Under a holder, a callback that runs before the holder is visited may remove the group: Three's own rule.
      const holder = new THREE.Object3D();
      holder.add(group);
      scene.add(holder);
      const trailing = new THREE.Object3D();
      scene.add(trailing);
      scene.updateMatrixWorld();
      assert.ok(rootDraws(scene, 'scene-unbind').length > 0, 'the root publishes before it leaves');
      const context = {
        group,
        root,
        duringLayout(run) {
          label.onLayout = () => {
            label.onLayout = undefined;
            run();
          };
          label.text = 'Leaving now';
        },
      };

      unbind(context);
      trailing.position.x = 7;
      scene.updateMatrixWorld();
      assert.equal(trailing.matrixWorld.elements[12], 7, 'objects after the root are still traversed');
      // Until that traversal returns to the event loop, objects left behind stay inert and draw nothing.
      scene.updateMatrixWorld();
      assert.deepEqual(rootDraws(scene, 'scene-unbind'), [], 'an unbound root publishes no draw');
      await Promise.resolve();
      // An attached root stays at the front of its Scene while empty; a discovered or disposed root leaves it.
      assert.equal(
        scene.children.filter((child) => child.name.startsWith('@pmndrs/glyph')).length,
        attached && !root.disposed ? 2 : 0,
        'the root leaves the Scene once the traversal that unbound it has returned',
      );
      scene.updateMatrixWorld();

      if (!root.disposed) {
        holder.add(group);
        scene.updateMatrixWorld();
        assert.ok(rootDraws(scene, 'scene-unbind').length > 0, 'the root publishes again when its text returns');
      }
      label.dispose();
      group.dispose();
      root.dispose();
    });
  }
}
