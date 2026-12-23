import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Constraints, glyph, GlyphFontError, ParagraphLayout, TextStyle, bitmap } from '@pmndrs/glyph';
import { loadFont } from '../../dist/loader.js';
import { boundTextFont } from '../../dist/three/text.js';
import { FontFaceHandleStore } from '../../dist/font-face.js';
import { defineTextMaterial, ThreeConfig } from '@pmndrs/glyph/three';
import * as THREE from 'three/webgpu';
import {
  fontUrl,
  instrumentedGlyph,
  createThreeTestHandle,
  observeThreeRootPreparation,
  assertPublicSemanticLayoutEqual,
  rootDraws,
} from '../support/three-cases.mjs';

test('a failed root recipe preserves its error and can be retried before creating a planner', async (t) => {
  const failure = new Error('deliberate root recipe failure');
  let reject = true;
  const three = await createThreeTestHandle(t, {
    ...ThreeConfig,
    root: {
      create(context) {
        if (context.name === 'recipe-failure' && reject) throw failure;
        return ThreeConfig.root.create(context);
      },
    },
  });
  assert.throws(
    () => three('recipe-failure'),
    (error) => error === failure,
  );
  reject = false;
  const root = three('recipe-failure');
  assert.equal(root, three('recipe-failure'), 'retry interns the successfully constructed root');
  root.dispose();
  root.dispose();
});

test('one initialized Glyph runtime creates independent named Three handles over immutable root fonts', async () => {
  const firstInit = glyph.init();
  const secondInit = glyph.init();
  assert.equal(firstInit, secondInit, 'concurrent initialization shares one operation');
  try {
    await firstInit;
  } finally {
    instrumentedGlyph.restoreInstantiate();
  }
  assert.equal(glyph.init(), firstInit, 'successful initialization keeps one settled promise forever');

  const font = await loadFont({ baked: { bytes: await readFile(fontUrl) } }, bitmap({ strikes: [16] }));
  const first = glyph.handle('three:integration:first', ThreeConfig);
  assert.equal(first.handle, first, 'the handle is its anonymous root owner');
  assert.equal(
    first.name,
    undefined,
    'the handle fronts the anonymous root rather than exposing its integration label',
  );
  let wrappedEncodeCalls = 0;
  let wrappedResolveCalls = 0;
  let wrappedRendererFactories = 0;
  let wrappedPrepareCalls = 0;
  let wrappedTransformSyncCalls = 0;
  const second = glyph.handle('three:integration:second', {
    ...ThreeConfig,
    encode(context) {
      wrappedEncodeCalls += 1;
      return ThreeConfig.encode(context);
    },
    resolve(context) {
      wrappedResolveCalls += 1;
      return ThreeConfig.resolve(context);
    },
    renderer(context) {
      wrappedRendererFactories += 1;
      const renderer = ThreeConfig.renderer(context);
      return {
        decode(frame) {
          wrappedPrepareCalls += 1;
          assert.equal(frame.delivery, 'borrowed-command-buffer');
          assert.ok(frame.displayList.kind === 'unchanged' || frame.displayList.kind === 'replace');
          return renderer.decode(frame);
        },
        syncTransforms(updates) {
          wrappedTransformSyncCalls += 1;
          renderer.syncTransforms(updates);
        },
        dispose: () => renderer.dispose(),
      };
    },
  });
  const scene = new THREE.Scene();
  const secondScene = new THREE.Scene();
  const secondSceneRoot = first('secondary-scene');
  assert.equal(first('secondary-scene'), secondSceneRoot, 'one handle interns named roots by label');
  assert.equal(secondSceneRoot.handle, first, 'a terminal named root identifies its owning handle without nesting');
  const label = first.createText({ font, text: 'Handle owned', style: { fontSize: 16 } });
  assert.equal('createText' in first, true, 'the callable handle reflects its anonymous-root surface');
  assert.equal('handle' in first, true);
  assert.equal('createText' in first('hud'), true, 'named roots reflect the same adapter extension surface');
  assert.equal('renderObject' in first, false, 'renderer publication objects stay behind the Three config schema');
  assert.equal('scene' in secondSceneRoot, false, 'Scene discovery stays behind the Three root host');
  assert.equal('services' in secondSceneRoot, false, 'core root services do not leak through public roots');
  assert.equal('renderer' in secondSceneRoot, false, 'the configured renderer does not leak through public roots');
  assert.equal('acquireFont' in secondSceneRoot, false, 'internal Font acquisition does not leak through public roots');
  const secondSceneLabel = secondSceneRoot.createText({
    font,
    text: 'Same handle, other scene',
    style: { fontSize: 16 },
  });
  const group = second.createTextGroup();
  const grouped = second.createText({ font, text: 'Independent', style: { fontSize: 16 } });
  const disposed = second.createText({ font, text: 'Disposed', style: { fontSize: 16 } });
  disposed.dispose();
  group.add(grouped);
  scene.add(label, group);
  secondScene.add(secondSceneLabel);

  try {
    scene.updateMatrixWorld(true);
    secondScene.updateMatrixWorld(true);
    assert.equal(wrappedEncodeCalls, 1, 'a spread config participates in its handle construction');
    assert.equal(wrappedRendererFactories, 1, 'one config renderer is created for the TextGroup boundary');
    assert.ok(wrappedResolveCalls > 0, 'the selected resolver binds acquired portable resources');
    assert.ok(wrappedPrepareCalls > 0, 'the selected renderer prepares the bound command buffer');
    assert.ok(wrappedTransformSyncCalls > 0, 'transform synchronization uses the renderer side path');
    const semanticCounts = {
      resolve: wrappedResolveCalls,
      prepare: wrappedPrepareCalls,
      transforms: wrappedTransformSyncCalls,
    };
    grouped.position.x += 1;
    scene.updateMatrixWorld(true);
    assert.equal(wrappedResolveCalls, semanticCounts.resolve, 'transform-only shape does not resolve');
    assert.equal(wrappedPrepareCalls, semanticCounts.prepare, 'transform-only shape does not prepare semantic state');
    assert.ok(wrappedTransformSyncCalls > semanticCounts.transforms, 'transform-only shape synchronizes the renderer');
    const firstDrawRoot = scene.getObjectByName('@pmndrs/glyph:anonymous');
    assert.ok(firstDrawRoot, 'the handle fronts one anonymous root that late-binds to the Text Scene');
    const secondDrawRoot = secondScene.getObjectByName('@pmndrs/glyph:secondary-scene');
    assert.ok(secondDrawRoot, 'a named root gives the same handle an independent publication stream in another Scene');
    assert.ok(
      firstDrawRoot.children.some((child) => child.isMesh),
      'root batches realize as renderer-owned meshes',
    );
    assert.ok(
      secondDrawRoot.children.some((child) => child.isMesh),
      'the second root owns its own renderer meshes',
    );
    assert.throws(() => group.add(label), /different Glyph roots/);
    assert.throws(() => group.add(disposed), /disposed Text cannot be attached/);
    scene.updateMatrixWorld(true);
    assert.equal(group.textCount, 1, 'rejected Text attachments leave the valid hierarchy unchanged');
    assert.ok(rootDraws(scene).length > 0, 'the valid hierarchy still renders through ordinary scene traversal');
    assert.throws(() => glyph.handle('three:integration:first', ThreeConfig), /already exists/);
  } finally {
    disposed.dispose();
    label.dispose();
    secondSceneLabel.dispose();
    grouped.dispose();
    group.dispose();
    first.dispose();
    second.dispose();
    font.dispose();
  }

  const reused = glyph.handle('three:integration:first', ThreeConfig);
  reused.dispose();
});

test('a configured renderer receives a command-buffer view only for its synchronous decode', async (t) => {
  let captured;
  const three = await createThreeTestHandle(t, {
    ...ThreeConfig,
    renderer() {
      return {
        decode(view) {
          captured = view;
          return { result: undefined, commit: () => undefined, discard: () => undefined };
        },
        syncTransforms: () => undefined,
        dispose: () => undefined,
      };
    },
  });
  const font = await loadFont({ baked: { bytes: await readFile(fontUrl) } }, bitmap({ strikes: [16] }));
  const scene = new THREE.Scene();
  const label = three.createText({ font, text: 'Borrowed command buffer' });
  scene.add(label);

  try {
    glyph.shape();
    assert.equal(captured.delivery, 'borrowed-command-buffer');
    assert.equal(captured.displayList.kind, 'replace');
    assert.ok(captured.displayList.value.children.length > 0);
    assert.throws(
      () => captured.displayList.value.children.at(0),
      /borrowed text render plan has expired/u,
      'renderer code cannot lazily read a command after decode returns',
    );
  } finally {
    label.dispose();
    font.dispose();
  }
});

test('one Three root binds one Scene and exposes its semantic name to material factories', async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await loadFont({ baked: { bytes: await readFile(fontUrl) } }, bitmap({ strikes: [16] }));
  const root = three('semantic-hud');
  const first = root.createText({ font, text: 'first scene' });
  const second = root.createText({ font, text: 'second scene' });
  const firstScene = new THREE.Scene();
  const secondScene = new THREE.Scene();
  const materialRoots = [];
  root.material = defineTextMaterial((context) => {
    materialRoots.push(context.root);
    return context.createDefaultMaterial();
  });
  firstScene.add(first);
  secondScene.add(second);

  try {
    assert.throws(
      () => glyph.shape(),
      /spans more than one Scene; select a different handle root for each Scene/,
      'a root cannot ambiguously publish into two host scenes',
    );
    firstScene.add(second);
    firstScene.updateMatrixWorld(true);
    const renderObject = firstScene.getObjectByName('@pmndrs/glyph:semantic-hud');
    assert.ok(renderObject);
    assert.equal(renderObject.parent, firstScene, 'the publication object is attached directly to the Scene');
    assert.equal(first.parent, firstScene, 'Text stays a sibling of its publication object');
    assert.equal(second.parent, firstScene, 'every Text stays a sibling of the shared publication object');
    assert.equal(
      renderObject.children.some((child) => child.isMesh),
      true,
      'generated meshes remain children of the publication object',
    );
    assert.equal(materialRoots.length > 0, true);
    assert.equal(materialRoots[0].name, 'semantic-hud', 'the semantic root name is not derived from Scene.uuid');
    assert.equal(materialRoots[0].scene, firstScene);
    assert.equal(materialRoots[0].renderObject, renderObject);
  } finally {
    first.dispose();
    second.dispose();
    root.dispose();
    font.dispose();
  }
});

test('Three Text creation gates before font selection and FontFace lease acquisition on a staged root', async (t) => {
  let onLaterRootPrepare;
  const three = await createThreeTestHandle(
    t,
    observeThreeRootPreparation((name) => {
      if (name === 'staged-create-b') onLaterRootPrepare?.();
    }),
  );
  const coldThree = await createThreeTestHandle(t);
  const fontBytes = await readFile(fontUrl);
  const font = await loadFont({ baked: { bytes: fontBytes } }, bitmap({ strikes: [16] }));
  const face = glyph.fontFace(new Blob([fontBytes], { type: 'model/gltf-binary' }), {
    family: 'StagedCreationFace',
    format: bitmap({ strikes: [16] }),
  });
  await face.load();
  t.after(() => {
    face.dispose();
    font.dispose();
  });
  const acquire = FontFaceHandleStore.prototype.acquire;
  let acquisitions = 0;
  FontFaceHandleStore.prototype.acquire = function (...args) {
    acquisitions += 1;
    return acquire.apply(this, args);
  };
  t.after(() => {
    FontFaceHandleStore.prototype.acquire = acquire;
  });
  const rootA = three('staged-create-a');
  const rootB = three('staged-create-b');
  const coldRoot = coldThree('staged-create-a');
  const scene = new THREE.Scene();
  const coldScene = new THREE.Scene();
  const anchor = rootA.createText({ font, text: 'creation anchor' });
  const trigger = rootB.createText({ font, text: 'later creation root' });
  const coldAnchor = coldRoot.createText({ font, text: 'creation anchor' });
  scene.add(anchor, trigger);
  coldScene.add(coldAnchor);
  scene.updateMatrixWorld(true);
  coldScene.updateMatrixWorld(true);
  const rendererSnapshot = (targetScene) =>
    rootDraws(targetScene, 'staged-create-a').map((draw) => ({
      instanceCount: draw.geometry.instanceCount,
      renderOrder: draw.renderOrder,
    }));
  const assertCold = (context) => {
    scene.updateMatrixWorld(true);
    coldScene.updateMatrixWorld(true);
    assert.deepEqual(rendererSnapshot(scene), rendererSnapshot(coldScene), `${context} renderer output`);
    assertPublicSemanticLayoutEqual(anchor, coldAnchor, `${context} anchor layout`);
  };
  let created;
  let coldCreated;

  try {
    anchor.text = 'creation anchor missing-face frame';
    coldAnchor.text = 'creation anchor missing-face frame';
    trigger.text = 'missing-face trigger';
    const acquisitionsBeforeMissing = acquisitions;
    let missingError;
    onLaterRootPrepare = () => {
      try {
        rootA.createText({ font: 'MissingStagedCreationFace', text: 'must not be created' });
      } catch (error) {
        missingError = error;
      }
    };
    glyph.shape();
    assert.match(String(missingError), /renderer publication is staged/u);
    assert.equal(acquisitions, acquisitionsBeforeMissing, 'staged precedence performs no FontFace acquisition');
    onLaterRootPrepare = undefined;
    assert.throws(
      () => rootA.createText({ font: 'MissingStagedCreationFace', text: 'ordinary missing face' }),
      (error) => error instanceof GlyphFontError && error.reason === 'FONT_FACE_NOT_FOUND',
      'after settlement the same wrapper reaches its ordinary font-selection error',
    );
    assertCold('missing FontFace staged rejection');

    anchor.text = 'creation anchor loaded-face frame';
    coldAnchor.text = 'creation anchor loaded-face frame';
    trigger.text = 'loaded-face trigger';
    const acquisitionsBeforeLoaded = acquisitions;
    let loadedError;
    onLaterRootPrepare = () => {
      try {
        rootA.createText({ font: face, text: 'must not acquire a staged lease' });
      } catch (error) {
        loadedError = error;
      }
    };
    glyph.shape();
    assert.match(String(loadedError), /renderer publication is staged/u);
    assert.equal(
      acquisitions,
      acquisitionsBeforeLoaded,
      'rejected loaded-face creation acquires and releases no lease',
    );
    onLaterRootPrepare = undefined;
    assertCold('loaded FontFace staged rejection');

    created = rootA.createText({ font: face, text: 'created after settlement' });
    coldCreated = coldRoot.createText({ font: face, text: 'created after settlement' });
    assert.equal(
      acquisitions,
      acquisitionsBeforeLoaded + 2,
      'successful warm and cold creation each acquire one lease',
    );
    const createdFont = boundTextFont(created);
    const coldCreatedFont = boundTextFont(coldCreated);
    scene.add(created);
    coldScene.add(coldCreated);
    glyph.shape();
    assertCold('loaded FontFace creation retry');
    assertPublicSemanticLayoutEqual(created, coldCreated, 'loaded FontFace created layout');
    created.dispose();
    coldCreated.dispose();
    assert.equal(createdFont.disposed, true, 'successful retry releases its acquired lease on disposal');
    assert.equal(coldCreatedFont.disposed, true, 'cold oracle releases its acquired lease on disposal');
    created = undefined;
    coldCreated = undefined;
  } finally {
    onLaterRootPrepare = undefined;
    created?.dispose();
    coldCreated?.dispose();
    anchor.dispose();
    trigger.dispose();
    coldAnchor.dispose();
  }
});

test('TextGroup ancestry cannot smuggle a Text across Glyph roots', async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await loadFont({ baked: { bytes: await readFile(fontUrl) } }, bitmap({ strikes: [16] }));
  const world = three('world');
  const hud = three('hud');
  const worldGroup = world.createTextGroup();
  const bridge = new THREE.Group();
  const hudText = hud.createText({ font, text: 'wrong root' });
  const scene = new THREE.Scene();
  worldGroup.add(bridge);
  bridge.add(hudText);
  scene.add(worldGroup);
  try {
    assert.throws(() => glyph.shape(), /different Glyph roots/);
  } finally {
    hudText.dispose();
    worldGroup.dispose();
    font.dispose();
  }
});

test('text property registries validate and freeze reusable rules', () => {
  for (const [registry, rules] of [
    [TextStyle, { body: { fontSize: 16 } }],
    [ParagraphLayout, { centered: { align: 'center', dropCap: { lines: 3, marginInline: 4 } } }],
    [Constraints, { card: { width: { mode: 'at-most', size: 320 } } }],
  ]) {
    const created = registry.create(rules);
    assert.ok(Object.isFrozen(created));
    assert.ok(Object.isFrozen(Object.values(created)[0]));
  }
  assert.throws(() => Constraints.create({ broken: { width: { mode: 'exact', size: Number.NaN } } }), /size/);
  assert.throws(() => ParagraphLayout.create({ broken: { dropCap: { lines: 0 } } }), /dropCap lines/);
  assert.throws(
    () => ParagraphLayout.create({ broken: { dropCap: { lines: 2, marginInline: -1 } } }),
    /dropCap marginInline/,
  );
  ParagraphLayout.create({
    contoured: {
      dropCap: {
        lines: 3,
        contour: [
          [0, 0],
          [1, 0],
          [0, 1],
        ],
      },
    },
  });
  assert.throws(
    () =>
      ParagraphLayout.create({
        broken: {
          dropCap: {
            lines: 2,
            contour: [
              [0, 0],
              [1.1, 0],
              [0, 1],
            ],
          },
        },
      }),
    /within \[0, 1\]/,
  );
});
