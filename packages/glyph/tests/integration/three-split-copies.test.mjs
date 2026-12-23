import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { txt, bitmap } from '@pmndrs/glyph';
import { loadFont } from '../../dist/loader.js';
import { GlyphHandleState } from '../../dist/internal/handle-state.js';
import { defineTextMaterial, localToWorldMatrix, span as textSpan, worldToLocalMatrix } from '@pmndrs/glyph/three';
import * as THREE from 'three/webgpu';
import { bitmapSchema } from '../../dist/raster/bitmap.js';
import { decorationSchema, threeSystemBuffers } from '../../dist/three/codec.js';
import {
  fontUrl,
  glyphAttribute,
  createThreeTestHandle,
  dataUrl,
  rootDraws,
  storageReleaseRenderer,
  sharedStorageOf,
} from '../support/three-cases.mjs';

test('detached matrix helpers round-trip aliased and independent targets with a hoisted inverse', () => {
  const rootWorld = new THREE.Matrix4().compose(
    new THREE.Vector3(4, -3, 2),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(0.2, -0.4, 0.1)),
    new THREE.Vector3(1.5, 0.75, 2),
  );
  const rootWorldInverse = rootWorld.clone().invert();
  const local = new THREE.Matrix4().compose(
    new THREE.Vector3(-2, 5, 1),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.1, 0.3, 0.6)),
    new THREE.Vector3(0.5, 1.25, 0.8),
  );
  const world = localToWorldMatrix(rootWorld, local, new THREE.Matrix4());
  const independent = worldToLocalMatrix(rootWorldInverse, world, new THREE.Matrix4());
  const aliased = world.clone();
  worldToLocalMatrix(rootWorldInverse, aliased, aliased);
  for (let lane = 0; lane < 16; lane += 1) {
    assert.ok(Math.abs(independent.elements[lane] - local.elements[lane]) < 1e-6);
    assert.ok(Math.abs(aliased.elements[lane] - local.elements[lane]) < 1e-6);
  }
});

test('Text.split imports a planner-assisted copy with exact world alignment and full matrices', async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await loadFont({ baked: dataUrl(await readFile(fontUrl)) }, bitmap({ strikes: [16] }));
  const scene = new THREE.Scene();
  const sourceParent = new THREE.Group();
  sourceParent.position.set(-4, 2, 3);
  sourceParent.rotation.set(0.15, -0.3, 0.25);
  sourceParent.scale.set(1.2, 0.8, 1.1);
  scene.add(sourceParent);
  const label = three.createText({ font, text: 'Glyphs move', style: { fontSize: 16 } });
  label.position.set(7, -3, 2);
  sourceParent.add(label);
  scene.updateMatrixWorld(true);
  const traversedSourceMatrix = label.matrix.clone();
  label.position.x += 2;
  assert.ok(
    label.matrix.equals(traversedSourceMatrix),
    'the fixture must leave the source local matrix stale before split',
  );

  let detached;
  try {
    [detached] = label.split();
    assert.deepEqual(
      detached.matrix.elements,
      label.matrix.elements,
      'the detached root must compose and copy the current source-local transform without ancestor traversal',
    );
    assert.equal(detached.position.x, 9, 'the copy must include local TRS changes made after the last traversal');
    sourceParent.add(detached);
    label.visible = false;

    assert.ok(detached.count > 0);
    const entries = Array.from({ length: detached.count }, (_, index) => detached.glyphAt(index));
    assert.ok(
      detached.children.some((child) => child.isMesh),
      'the copied checkpoint must realize Three draws',
    );
    const firstMeasurement = detached.measurements[0];
    assert.equal(firstMeasurement.geometry.kind, 'metric-quad');
    assert.equal(firstMeasurement.geometry.coordinates, 'glyph-local');
    const anchorBeforeSourceMove = firstMeasurement.anchorPoint({ x: 'center', y: 'center' });
    label.position.x += 100;
    scene.updateMatrixWorld(true);
    assert.ok(
      firstMeasurement.anchorPoint({ x: 'center', y: 'center' }).equals(anchorBeforeSourceMove),
      'detached measurement anchors remain in the copied glyph root local space',
    );
    label.position.x -= 100;
    scene.updateMatrixWorld(true);
    for (const [vertexIndex, position] of firstMeasurement.geometry.positions.entries()) {
      assert.ok(
        position
          .clone()
          .applyMatrix4(firstMeasurement.originalMatrix)
          .distanceTo(firstMeasurement.localQuad[vertexIndex]) < 1e-6,
        `metric geometry vertex ${vertexIndex} must compose with the original glyph matrix exactly once`,
      );
    }
    // A first-frame physics write can happen after attachment but before the renderer's first
    // scene traversal. Directly assigned Glyphs matrices must already produce current world space.
    for (let index = 0; index < detached.count; index += 1) {
      const matrix = new THREE.Matrix4();
      detached.getWorldMatrixAt(index, matrix);
      const position = new THREE.Vector3().setFromMatrixPosition(matrix);
      const expectedMatrix = detached.matrixWorld.clone().multiply(detached.measurements[index].originalMatrix);
      const expected = new THREE.Vector3().setFromMatrixPosition(expectedMatrix);
      assert.ok(position.distanceTo(expected) < 1e-5, `glyph ${index} must begin at its source world origin`);
      for (let lane = 0; lane < 16; lane += 1) {
        assert.ok(
          Math.abs(matrix.elements[lane] - expectedMatrix.elements[lane]) < 1e-5,
          `glyph ${index} world matrix lane ${lane} must match its retained original transform`,
        );
      }
    }
    scene.updateMatrixWorld(true);

    const draw = detached.children.find((child) => child.isMesh);
    const sourceDraw = rootDraws(scene).find(
      (child) => child.isMesh && child.userData.pmndrsGlyphPrimitiveKind === 'glyph',
    );
    assert.ok(sourceDraw);
    const sourceStableIds = sourceDraw.geometry.getAttribute(glyphAttribute(threeSystemBuffers.stableGlyphId.id));
    const detachedStableIds = draw.geometry.getAttribute(glyphAttribute(threeSystemBuffers.stableGlyphId.id));
    const sourceOrigins = sourceDraw.geometry.getAttribute(glyphAttribute(bitmapSchema.buffers.origin.id));
    const detachedOrigins = draw.geometry.getAttribute(glyphAttribute(bitmapSchema.buffers.origin.id));
    const sourceSizes = sourceDraw.geometry.getAttribute(glyphAttribute(bitmapSchema.buffers.size.id));
    const detachedSizes = draw.geometry.getAttribute(glyphAttribute(bitmapSchema.buffers.size.id));
    assert.ok(sourceStableIds && detachedStableIds && sourceOrigins && detachedOrigins && sourceSizes && detachedSizes);
    const detachedTransformIndices = draw.geometry.getAttribute(glyphAttribute(threeSystemBuffers.transformIndex.id));
    const detachedTransformTable = draw.geometry.getAttribute('_pmndrsGlyphTransforms');
    assert.ok(detachedTransformIndices && detachedTransformTable);
    const firstRecord = draw.userData.pmndrsGlyphRunStart;
    const detachedTransformIndex = detachedTransformIndices.getX(firstRecord);
    const detachedRelativeTransform = detachedTransformTable.array.subarray(
      detachedTransformIndex * 16,
      detachedTransformIndex * 16 + 16,
    );
    const identity = new THREE.Matrix4();
    assert.deepEqual(
      [...detachedRelativeTransform],
      identity.elements,
      'the detached root transform must realize as exact identity without an inverse round trip',
    );
    assert.ok(detached.count < label.glyphs().glyphCount, 'count excludes semantic-only spaces');
    assert.deepEqual(
      entries.map((entry) => entry.index),
      entries.map((_, index) => index),
      'indices are dense over drawable glyphs',
    );
    assert.ok(
      detached.measurements.every(({ localInkBounds }) => localInkBounds.max.x > localInkBounds.min.x),
      'every detached entry in this fixture has visible ink',
    );
    assert.ok(entries.every((entry) => !('sourceIndex' in entry)));
    let comparedRecords = 0;
    for (let detachedRecord = 0; detachedRecord < detachedStableIds.count; detachedRecord += 1) {
      const stableId = detachedStableIds.getX(detachedRecord);
      if (stableId === 0) continue;
      let sourceRecord = -1;
      for (let candidate = 0; candidate < sourceStableIds.count; candidate += 1) {
        if (sourceStableIds.getX(candidate) === stableId) {
          sourceRecord = candidate;
          break;
        }
      }
      assert.notEqual(sourceRecord, -1, `copied stable glyph ${stableId} must exist in the source plan`);
      assert.deepEqual(
        [
          detachedOrigins.getX(detachedRecord),
          detachedOrigins.getY(detachedRecord),
          detachedSizes.getX(detachedRecord),
          detachedSizes.getY(detachedRecord),
        ],
        [
          sourceOrigins.getX(sourceRecord),
          sourceOrigins.getY(sourceRecord),
          sourceSizes.getX(sourceRecord),
          sourceSizes.getY(sourceRecord),
        ],
        `copied stable glyph ${stableId} must preserve its drawable geometry across semantic-only records`,
      );
      comparedRecords += 1;
    }
    assert.equal(comparedRecords, detached.count, 'every detached glyph owns one record');
    assert.notEqual(draw.material, sourceDraw.material, 'the detached branch owns independent material state');
    const sourceOpacity = sourceDraw.material.opacity;
    detached.materials[0].opacity = 0.35;
    assert.equal(sourceDraw.material.opacity, sourceOpacity, 'detached material edits cannot mutate the live Text');
    const detachedInstanceCount = draw.geometry.instanceCount;
    const detachedStableIdsBeforeSourceEdit = Array.from(detachedStableIds.array);
    const detachedOriginsBeforeSourceEdit = Array.from(detachedOrigins.array);
    label.text = 'the source keeps shaping';
    scene.updateMatrixWorld(true);
    assert.equal(
      detached.children.find((child) => child.isMesh),
      draw,
      'source publications cannot replace a detached draw',
    );
    assert.equal(draw.geometry.instanceCount, detachedInstanceCount);
    assert.deepEqual(Array.from(detachedStableIds.array), detachedStableIdsBeforeSourceEdit);
    assert.deepEqual(Array.from(detachedOrigins.array), detachedOriginsBeforeSourceEdit);
    const transforms = draw.geometry.getAttribute('_pmndrsGlyphInstanceTransforms');
    assert.ok(transforms.count / 4 >= comparedRecords, 'storage covers the copied plan physical record capacity');
    const rewriteEveryGlyph = () => {
      for (let index = 0; index < detached.count; index += 1) {
        const local = new THREE.Matrix4();
        detached.getMatrixAt(index, local);
        detached.setMatrixAt(index, local);
      }
    };
    const version = transforms.version;
    rewriteEveryGlyph();
    assert.ok(transforms.version > version, 'glyph writes must advance the storage version');
    assert.equal(transforms.updateRanges.length, 1, 'per-glyph writes should coalesce into one upload range');
    const pbo = { needsUpdate: false };
    transforms.pbo = pbo;
    const textureVersion = transforms.version;
    rewriteEveryGlyph();
    assert.ok(transforms.version > textureVersion, 'texture-backed glyph writes must advance the storage version');
    assert.equal(pbo.needsUpdate, true, 'the WebGL2 PBO mirror must be dirtied with the canonical storage');
    assert.equal(transforms.updateRanges.length, 0, 'the WebGL2 texture path never reads ranges, so none are kept');
    delete transforms.pbo;

    const world = new THREE.Matrix4().compose(
      new THREE.Vector3(11, 4, -5),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(0.2, -0.4, 0.7)),
      new THREE.Vector3(1.25, 0.75, 1.5),
    );
    detached.setWorldMatrixAt(0, world);
    const roundTrip = new THREE.Matrix4();
    detached.getWorldMatrixAt(0, roundTrip);
    for (let lane = 0; lane < 16; lane += 1) {
      assert.ok(Math.abs(roundTrip.elements[lane] - world.elements[lane]) < 1e-5);
    }
    const rootX = detached.position.x;
    detached.position.x += 3;
    scene.updateMatrixWorld(true);
    assert.equal(detached.matrix.elements[12], rootX + 3, 'ordinary Three TRS edits must update the detached root');
    detached.dispose();
    assert.throws(() => detached.getMatrixAt(0, new THREE.Matrix4()), /disposed/u);
    assert.throws(() => detached.setMatrixAt(0, new THREE.Matrix4()), /disposed/u);
    detached = undefined;
  } finally {
    detached?.dispose();
    label.dispose();
    font.dispose();
  }
});

test('Text.split returns a paragraph-scoped independent decoration plan when one exists', async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await loadFont({ baked: dataUrl(await readFile(fontUrl)) }, bitmap({ strikes: [16] }));
  const scene = new THREE.Scene();
  const label = three.createText({
    font,
    text: 'decorated text',
    style: { decoration: { underline: true, color: '#38bdf8' }, fontSize: 16 },
  });
  scene.add(label);

  let decorations;
  let detached;
  let plain;
  let plainGlyphs;
  try {
    [detached, decorations] = label.split();
    assert.ok(decorations, 'the prepared paragraph includes independently copied decorations');
    assert.equal(label.commitState().status, 'pending');
    assert.equal(rootDraws(scene).length, 0, 'the source is not published by split');
    scene.add(decorations);
    scene.updateMatrixWorld();
    const copiedDraws = decorations.children.filter((child) => child.isMesh);
    assert.ok(copiedDraws.length > 0);
    assert.ok(copiedDraws.every((draw) => draw.userData.pmndrsGlyphPrimitiveKind === 'decoration'));
    const sourceDraw = rootDraws(scene).find(
      (child) => child.isMesh && child.userData.pmndrsGlyphPrimitiveKind === 'decoration',
    );
    assert.ok(sourceDraw);
    assert.equal(copiedDraws.length, 1);
    assert.equal(copiedDraws[0].geometry.instanceCount, sourceDraw.geometry.instanceCount);
    for (const buffer of [decorationSchema.buffers.rect, decorationSchema.buffers.packed]) {
      const source = sourceDraw.geometry.getAttribute(glyphAttribute(buffer.id));
      const copied = copiedDraws[0].geometry.getAttribute(glyphAttribute(buffer.id));
      assert.ok(source && copied);
      const sourceStart = sourceDraw.userData.pmndrsGlyphRunStart * source.itemSize;
      const copiedStart = copiedDraws[0].userData.pmndrsGlyphRunStart * copied.itemSize;
      const scalarCount = sourceDraw.geometry.instanceCount * source.itemSize;
      assert.deepEqual(
        Array.from(copied.array.subarray(copiedStart, copiedStart + scalarCount)),
        Array.from(source.array.subarray(sourceStart, sourceStart + scalarCount)),
        `the copied decoration ${buffer === decorationSchema.buffers.rect ? 'rectangle' : 'paint'} data must be exact`,
      );
    }
    assert.notEqual(copiedDraws[0].material, sourceDraw.material);
    const copiedMaterial = decorations.materials[0];
    const sourceOpacity = sourceDraw.material.opacity;
    copiedMaterial.opacity = 0.2;
    assert.equal(sourceDraw.material.opacity, sourceOpacity);

    const copiedCount = copiedDraws[0].geometry.instanceCount;
    label.text = 'the live paragraph changed';
    scene.updateMatrixWorld();
    assert.equal(
      copiedDraws[0].geometry.instanceCount,
      copiedCount,
      'source edits cannot reshape the copied decorations',
    );
    const holder = new THREE.Group();
    holder.add(decorations, detached);
    holder.traverse((object) => object.dispose?.());
    decorations.dispose();
    assert.deepEqual(holder.children, [decorations, detached], 'disposing leaves both where they are');
    assert.deepEqual([decorations.children, detached.children], [[], []], 'with nothing left to draw');
    assert.throws(() => decorations.materials, /disposed/u);
    decorations = undefined;
    detached.dispose();
    detached = undefined;

    plain = three.createText({ font, text: 'plain text', style: { fontSize: 16 } });
    scene.add(plain);
    scene.updateMatrixWorld(true);
    const plainParts = plain.split();
    assert.equal(plainParts.length, 2);
    assert.ok(Object.isFrozen(plainParts));
    [plainGlyphs] = plainParts;
    assert.equal(plainParts[1], undefined, 'the tuple uses undefined instead of an empty decoration object');
  } finally {
    plainGlyphs?.dispose();
    plain?.dispose();
    decorations?.dispose();
    detached?.dispose();
    label.dispose();
    font.dispose();
  }
});

test('Text.split preserves TextGroup paint order across detached roots', async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await loadFont({ baked: dataUrl(await readFile(fontUrl)) }, bitmap({ strikes: [16] }));
  const scene = new THREE.Scene();
  const layer = new THREE.Group();
  layer.renderOrder = 3;
  const group = three.createTextGroup({ renderOrder: 20 });
  const before = three.createText({ font, text: 'earlier sibling', style: { fontSize: 16, color: '#f97316' } });
  const label = three.createText({
    font,
    text: 'layered decorations',
    style: {
      decoration: { underline: true, overline: true, lineThrough: true, color: '#38bdf8' },
      fontSize: 16,
    },
  });
  group.add(before);
  group.add(label);
  layer.add(group);
  scene.add(layer);
  scene.updateMatrixWorld(true);

  let glyphs;
  let decorations;
  try {
    [glyphs, decorations] = label.split();
    assert.ok(decorations);
    group.add(glyphs, decorations);
    assert.equal(glyphs.isGroup, undefined, 'the detached root must not create a Three group-order bucket');
    assert.equal(decorations.isGroup, undefined, 'the decoration root must not create a Three group-order bucket');
    const glyphDraws = glyphs.children.filter((child) => child.isMesh);
    const under = decorations.children.filter((child) => child.isMesh && child.userData.pmndrsGlyphDepthKey === 0);
    const over = decorations.children.filter((child) => child.isMesh && child.userData.pmndrsGlyphDepthKey === 2);
    assert.ok(glyphDraws.length > 0 && under.length > 0 && over.length > 0);
    const labelStableIds = new Set(label.glyphs().glyphStableIds);
    const sourceGlyphOrders = rootDraws(scene)
      .filter((child) => child.isMesh && child.userData.pmndrsGlyphPrimitiveKind === 'glyph')
      .filter((draw) => {
        const stableIds = draw.geometry.getAttribute(glyphAttribute(threeSystemBuffers.stableGlyphId.id));
        if (stableIds === undefined) return false;
        const start = draw.userData.pmndrsGlyphRunStart;
        for (let index = 0; index < draw.geometry.instanceCount; index += 1) {
          if (labelStableIds.has(stableIds.getX(start + index))) return true;
        }
        return false;
      })
      .map((draw) => draw.renderOrder);
    assert.ok(sourceGlyphOrders.length > 0);
    assert.equal(
      Math.min(...glyphDraws.map((draw) => draw.renderOrder)),
      Math.min(...sourceGlyphOrders),
      'a later text must retain its actual live draw offset inside a shared TextGroup batch',
    );
    assert.ok(under.every((draw) => draw.renderOrder >= 20));
    assert.ok(
      Math.max(...under.map((draw) => draw.renderOrder)) < Math.min(...glyphDraws.map((draw) => draw.renderOrder)),
      'underline and overline draws must remain beneath copied glyph draws',
    );
    assert.ok(
      Math.max(...glyphDraws.map((draw) => draw.renderOrder)) < Math.min(...over.map((draw) => draw.renderOrder)),
      'line-through draws must remain above copied glyph draws',
    );
    const acceptedOrder = Math.min(...glyphDraws.map((draw) => draw.renderOrder));
    label.style = { ...label.style, fontSize: 24 };
    group.renderOrder = 30;
    const [pendingGlyphs, pendingDecorations] = label.split();
    try {
      const pendingOrder = Math.min(
        ...pendingGlyphs.children.filter((child) => child.isMesh).map((draw) => draw.renderOrder),
      );
      assert.equal(pendingOrder, acceptedOrder + 10, 'pending copies preserve shared draw offsets at the desired base');
      scene.updateMatrixWorld(true);
      const [publishedGlyphs, publishedDecorations] = label.split();
      try {
        assert.equal(
          Math.min(...publishedGlyphs.children.filter((child) => child.isMesh).map((draw) => draw.renderOrder)),
          pendingOrder,
        );
      } finally {
        publishedGlyphs.dispose();
        publishedDecorations?.dispose();
      }
    } finally {
      pendingGlyphs.dispose();
      pendingDecorations?.dispose();
    }
  } finally {
    decorations?.dispose();
    glyphs?.dispose();
    before.dispose();
    label.dispose();
    group.dispose();
    font.dispose();
  }
});

test('Text.split preserves per-span material routing with independently owned instances', async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await loadFont({ baked: dataUrl(await readFile(fontUrl)) }, bitmap({ strikes: [16] }));
  const namedMaterial = (name) =>
    defineTextMaterial((context) => {
      const material = context.createDefaultMaterial();
      material.name = name;
      return material;
    });
  const base = namedMaterial('detached-base');
  const accent = namedMaterial('detached-accent');
  const accented = textSpan(accent);
  const scene = new THREE.Scene();
  const retainOpaqueBinding = GlyphHandleState.prototype._retainOpaqueBinding;
  const materialAcquisitions = [];
  GlyphHandleState.prototype._retainOpaqueBinding = function (binding, kind) {
    if (kind === 'material') materialAcquisitions.push(binding);
    return retainOpaqueBinding.call(this, binding, kind);
  };
  let label;
  try {
    label = three.createText({
      font,
      text: txt`A${accented`B`}C${accented`D`}`,
      material: base,
    });
  } finally {
    GlyphHandleState.prototype._retainOpaqueBinding = retainOpaqueBinding;
  }
  assert.equal(materialAcquisitions.length, 4, 'both retained owners acquire once per distinct material input');
  scene.add(label);

  let detached;
  try {
    [detached] = label.split();
    assert.equal(label.commitState().status, 'pending');
    assert.equal(rootDraws(scene).length, 0);
    scene.add(detached);
    scene.updateMatrixWorld(true);
    const sourceNames = new Set(rootDraws(scene).map((draw) => draw.material.name));
    assert.deepEqual(sourceNames, new Set(['detached-base', 'detached-accent']));
    assert.deepEqual(
      new Set(detached.materials.map((material) => material.name)),
      new Set(['detached-base', 'detached-accent']),
      'the detached plan must resolve each copied material id rather than substituting the root material',
    );
    assert.equal(detached.materials.length, 2, 'repeated spans retain one detached material per distinct binding');
    for (const material of detached.materials) {
      assert.ok(
        !label.children.some((child) => child.isMesh && child.material === material),
        'each detached material must be a fresh owned instance',
      );
    }
  } finally {
    detached?.dispose();
    label.dispose();
    font.dispose();
  }
});

// Three r185/r186 `compileAsync` calls `Scene.onBeforeRender` with the renderer, draws nothing, and never calls
// `Scene.onAfterRender`.
// `compileAsync` alone holds an array in `_compilationPromises` while it runs.
function compileWith(renderer, scene) {
  scene.updateMatrixWorld();
  renderer._compilationPromises = [];
  scene.onBeforeRender(renderer, scene, new THREE.Camera(), null);
  renderer._compilationPromises = null;
}

test('a split copy compiled and never rendered releases its storage through the compiling renderer', async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await loadFont({ baked: dataUrl(await readFile(fontUrl)) }, bitmap({ strikes: [16] }));
  t.after(() => font.dispose());
  const scene = new THREE.Scene();
  const group = three.createTextGroup();
  const label = three.createText({ font, text: 'Compiled copy' });
  group.add(label);
  scene.add(group);
  scene.updateMatrixWorld();
  // The copy sits outside the root, below an ordinary Group, and is compiled before its first render.
  const [detached] = label.split();
  const holder = new THREE.Group();
  holder.add(detached);
  scene.add(holder);
  const { renderer, deleted } = storageReleaseRenderer(t);
  compileWith(renderer, scene);
  const detachedDraws = detached.children.filter((child) => child.isMesh);
  const storage = new Set(detachedDraws.flatMap((draw) => sharedStorageOf(draw)));
  const transforms = detachedDraws.map((draw) => draw.geometry.getAttribute('_pmndrsGlyphInstanceTransforms'));
  assert.ok(transforms.length > 0 && transforms.every((attribute) => storage.has(attribute)));

  detached.dispose();
  for (const attribute of transforms) {
    assert.ok(deleted.includes(attribute), "the copy's transform storage is released through the compiling renderer");
  }
  group.dispose();
  label.dispose();
  three.dispose();
  for (const attribute of storage) {
    assert.ok(deleted.includes(attribute), 'every storage attribute the compile could allocate is released');
  }
});
