import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { after } from 'node:test';

import {
  Constraints,
  createFontStack,
  glyph,
  GlyphFontError,
  ParagraphLayout,
  TextStyle,
  txt,
  bitmap,
  msdf,
  slug,
} from '@pmndrs/glyph';
import { loadFont } from '../../dist/loader.js';
import { boundTextFont } from '../../dist/three/text.js';
import { FontFaceHandleStore } from '../../dist/font-face.js';
import { GlyphHandleState } from '../../dist/internal/handle-state.js';
import {
  defineThreeConfig,
  defineTextMaterial,
  localToWorldMatrix,
  span as textSpan,
  ThreeConfig,
  worldToLocalMatrix,
} from '@pmndrs/glyph/three';
import * as THREE from 'three/webgpu';
import { bitmapSchema } from '../../dist/raster/bitmap.js';
import { msdfSchema } from '../../dist/raster/msdf.js';
import { slugSchema } from '../../dist/raster/slug.js';
import { decorationSchema, threeSystemBuffers } from '../../dist/three/codec.js';
import { textShaperAbi } from '../../dist/text-shaper-abi.js';
import { compileNodeMaterial } from '../support/node-material-shaders.mjs';
import { assertCommitted, endRender, renderScene } from '../support/three-render.mjs';

const fontUrl = new URL('../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb', import.meta.url);
const amiriFontUrl = new URL('../../../../benches/fixtures/rendering/amiri-bitmap-16.font.glb', import.meta.url);
const sourceSerifFontUrl = new URL(
  '../../../../benches/fixtures/rendering/source-serif-4-bitmap-16.font.glb',
  import.meta.url,
);
const iconSlugFontUrl = new URL(
  '../../../../benches/fixtures/rendering/font-awesome-free-6.7.2-slug.font.glb',
  import.meta.url,
);
const interSlugFontUrl = new URL('../../../../benches/fixtures/rendering/inter-slug.font.glb', import.meta.url);
const multiTechniqueFontUrl = new URL('../../../../apps/r3f-hello-world/assets/inter-latin.font.glb', import.meta.url);
const glyphAttribute = (bufferId) => `_pmndrsGlyph_${bufferId}`;
const instrumentedGlyph = instrumentNextGlyphEngine();
let nextThreeTestHandle = 1;
after(() => instrumentedGlyph.restoreInstantiate());

async function createThreeTestHandle(t, config = ThreeConfig) {
  await glyph.init();
  const handle = glyph.handle(`three:integration:case:${String(nextThreeTestHandle++)}`, config);
  t.after(() => handle.dispose());
  return handle;
}

function observeThreeRootPreparation(observe) {
  return {
    ...ThreeConfig,
    root: {
      create(context) {
        return ThreeConfig.root.create({
          ...context,
          create(extension, options) {
            const prepare = options.shape?.prepare;
            return context.create(extension, {
              ...options,
              shape: {
                ...options.shape,
                prepare() {
                  const prepared = prepare?.();
                  observe(context.name);
                  return prepared;
                },
              },
            });
          },
        });
      },
    },
  };
}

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

test('host topology authority refreshes metadata and rejects changed scope or storage', async (t) => {
  const frames = [];
  let spanCalls = 0;
  const three = await createThreeTestHandle(t, {
    ...ThreeConfig,
    schema: {
      ...ThreeConfig.schema,
      preservesHostTopology: true,
      instanceSpan(boundary, input) {
        spanCalls += 1;
        return ThreeConfig.schema.instanceSpan(boundary, input);
      },
    },
    renderer(context) {
      const renderer = ThreeConfig.renderer(context);
      const decode = renderer.decode.bind(renderer);
      renderer.decode = (frame) => {
        frames.push({ kind: frame.displayList.kind, retained: frame.displayList.retainedTopology });
        const before = spanCalls;
        const prepared = decode(frame);
        if (frame.displayList.retainedTopology === true) {
          assert.equal(spanCalls, before, 'retained renderer does not force lazy schema constructors');
          const span = frame.displayList.value.children.at(0).instances.at(0);
          assert.ok(Number.isFinite(span.value.input.inlineExtent), 'fresh metadata remains lazily readable');
          assert.ok(spanCalls > before, 'explicit metadata consumption invokes the constructor');
        }
        return prepared;
      };
      return renderer;
    },
  });
  const font = await loadFont({ baked: { bytes: await readFile(fontUrl) } }, bitmap({ strikes: [16] }));
  const scene = new THREE.Scene();
  const group = three.createTextGroup();
  const other = three.createTextGroup();
  const label = three.createText({ font, text: '54,321' });
  group.add(label);
  scene.add(group, other);
  try {
    scene.updateMatrixWorld(true);
    assert.equal(frames.at(-1).retained, undefined, 'cold publication has no accepted topology');
    const initialDraw = rootDraws(scene)[0];
    const initialOrigin = initialDraw.geometry.getAttribute(glyphAttribute(bitmapSchema.buffers.origin.id));
    const initialOriginValues = Array.from(initialOrigin.array);
    const initialColor = initialDraw.geometry.getAttribute(glyphAttribute(bitmapSchema.buffers.color.id));
    const initialPage = initialDraw.geometry.getAttribute(glyphAttribute(bitmapSchema.buffers.page.id));
    const initialColorValues = Array.from(initialColor.array);
    const initialPageValues = Array.from(initialPage.array);
    initialColor.clearUpdateRanges();
    initialPage.clearUpdateRanges();
    let originDisposals = 0;
    initialOrigin.addEventListener('dispose', () => {
      originDisposals += 1;
    });
    const calls = spanCalls;
    label.text = '12,345';
    scene.updateMatrixWorld(true);
    assert.deepEqual(frames.at(-1), { kind: 'replace', retained: true });
    assert.equal(rootDraws(scene)[0], initialDraw, 'retained publication keeps the accepted draw');
    assert.equal(
      rootDraws(scene)[0].geometry.getAttribute(glyphAttribute(bitmapSchema.buffers.origin.id)),
      initialOrigin,
      'retained publication keeps the accepted origin storage',
    );
    assert.notDeepEqual(
      Array.from(initialOrigin.array),
      initialOriginValues,
      'retained patches update accepted host bytes',
    );
    assert.ok(initialOrigin.updateRanges.length > 0, 'retained patches offer updated host bytes for upload');
    assert.deepEqual(Array.from(initialColor.array), initialColorValues, 'digit replacement preserves color bytes');
    assert.deepEqual(Array.from(initialPage.array), initialPageValues, 'digit replacement preserves page bytes');
    assert.equal(initialColor.updateRanges.length, 0, 'equal color bytes need no retained upload range');
    assert.equal(initialPage.updateRanges.length, 0, 'equal page bytes need no retained upload range');
    assert.equal(originDisposals, 0, 'retained publication does not retire accepted storage');
    assert.ok(spanCalls > calls, 'complete fresh metadata still passes through custom schema callbacks');
    const acceptedDraw = rootDraws(scene)[0];
    acceptedDraw.removeFromParent();
    label.text = '98,765';
    scene.updateMatrixWorld(true);
    assert.equal(frames.at(-1).retained, true);
    assert.equal(rootDraws(scene)[0], acceptedDraw, 'metadata update restores a detached accepted host mesh');
    assert.equal(originDisposals, 0, 'another retained publication keeps the accepted storage live');
    const acceptedCount = frames.length;
    assert.throws(() => {
      label.constraints = { width: { mode: 'exact', size: NaN } };
    });
    scene.updateMatrixWorld(true);
    assert.equal(frames.length, acceptedCount, 'rejected setters do not invalidate accepted producer state');
    other.add(label);
    scene.updateMatrixWorld(true);
    assert.equal(
      frames.at(-1).retained,
      undefined,
      'changed scope/transform binding requires complete host replacement',
    );
    label.text = 'a long paragraph that forces larger instance storage '.repeat(16);
    scene.updateMatrixWorld(true);
    assert.equal(frames.at(-1).retained, undefined, 'count and storage replacement revoke topology authority');
    assert.notEqual(
      rootDraws(scene)[0].geometry.getAttribute(glyphAttribute(bitmapSchema.buffers.origin.id)),
      initialOrigin,
      'storage replacement installs a new origin binding',
    );
    assert.equal(originDisposals, 1, 'storage replacement retires the superseded origin exactly once');
  } finally {
    label.dispose();
    group.dispose();
    other.dispose();
    font.dispose();
  }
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

test('automatic sibling TextGroups own draws while shared siblings recover 0.1.0 coalescing', async (t) => {
  const three = await createThreeTestHandle(t);
  assert.throws(
    () => three.createTextGroup({ batching: 'isolated' }),
    /TextGroup batching must be "auto", "shared", or "group"/,
  );
  const font = await loadFont({ baked: { bytes: await readFile(fontUrl) } }, bitmap({ strikes: [16] }));
  const scene = new THREE.Scene();
  const first = three.createTextGroup();
  const second = three.createTextGroup();
  const firstLabel = three.createText({ font, text: 'A' });
  const secondLabel = three.createText({ font, text: 'B' });
  first.add(firstLabel);
  second.add(secondLabel);
  scene.add(first, second);
  scene.updateMatrixWorld(true);

  try {
    const automaticDraws = rootDraws(scene);
    assert.equal(automaticDraws.length, 2, 'each top-level automatic group owns one compatible draw');
    first.visible = false;
    scene.updateMatrixWorld(true);
    assert.deepEqual(
      automaticDraws.map((draw) => draw.visible),
      [false, true],
      'the first automatic sibling owns the first draw visibility scope',
    );
    first.visible = true;
    scene.updateMatrixWorld(true);
    assert.equal(automaticDraws[0].material, automaticDraws[1].material, 'split draws reuse one realized material');
    assert.deepEqual(
      automaticDraws.map((draw) => draw.renderOrder),
      [0, 1],
      'split draws receive stable authored-order submission ranks',
    );

    first.batching = 'shared';
    second.batching = 'shared';
    scene.updateMatrixWorld(true);
    assert.equal(rootDraws(scene).length, 1, 'shared restores the globally coalesced 0.1.0 draw topology');
  } finally {
    firstLabel.dispose();
    secondLabel.dispose();
    first.dispose();
    second.dispose();
    font.dispose();
  }
});

test('deterministic retained renderer mutations match cold checkpoints in indexed and direct modes', async (t) => {
  const font = await loadFont({ baked: { bytes: await readFile(fontUrl) } }, bitmap({ strikes: [16] }));

  try {
    for (const transformMode of ['indexed', 'direct']) {
      await t.test(transformMode, async (subtest) => {
        const three = await createThreeTestHandle(
          subtest,
          defineThreeConfig({ capacity: { size: 2, policy: 'grow' }, transformMode }),
        );
        const scene = new THREE.Scene();
        const parent = new THREE.Group();
        const entries = [];
        const mounted = new Map();
        let nextId = 0;
        let randomState = transformMode === 'indexed' ? 0x247_1d : 0x247_d1;
        const random = () => {
          randomState = (Math.imul(randomState, 1_664_525) + 1_013_904_223) >>> 0;
          return randomState;
        };
        const insert = () => {
          const id = nextId++;
          const entry = {
            id,
            batching: 'auto',
            color: '#ffffff',
            renderOrder: 0,
            text: `retained first line ${String(id)}\nretained middle line\nlabel ${String(id)}`,
            visible: true,
            x: id * 3,
          };
          entries.splice(random() % (entries.length + 1), 0, entry);
          mounted.set(id, mountRendererDifferentialEntry(three, font, parent, entry));
          parent.add(...entries.map(({ id: entryId }) => mounted.get(entryId).group));
        };
        insert();
        insert();
        scene.add(parent);
        scene.updateMatrixWorld(true);
        const storageGenerations = new Set(
          rootDraws(scene).map((draw) => draw.geometry.getAttribute(glyphAttribute(bitmapSchema.buffers.origin.id))),
        );
        let storageGenerationChanged = false;

        try {
          for (let step = 0; step < 30; step += 1) {
            const selected = entries[random() % entries.length];
            assert.ok(selected);
            const live = mounted.get(selected.id);
            assert.ok(live);
            switch (step % 10) {
              case 0: {
                if (entries.length < 5) insert();
                else {
                  selected.text += ' growing';
                  live.label.text = selected.text;
                }
                break;
              }
              case 1: {
                selected.text = `${selected.text} ${'growth '.repeat((step % 4) + 1)}`;
                live.label.text = selected.text;
                break;
              }
              case 2: {
                selected.color = (random() & 1) === 0 ? '#00ff00' : '#ff00ff';
                live.label.style = { ...live.label.style, color: selected.color };
                // Earlier lines converge while the last line changes; keep their unpublished paint deltas.
                live.label.text = `${selected.text} transient`;
                live.label.text = selected.text;
                break;
              }
              case 3: {
                selected.x = (random() % 31) - 15;
                live.group.position.x = selected.x;
                break;
              }
              case 4: {
                selected.visible = !selected.visible;
                live.group.visible = selected.visible;
                break;
              }
              case 5: {
                entries.push(...entries.splice(random() % entries.length, 1));
                selected.renderOrder = (random() % 7) - 3;
                live.group.renderOrder = selected.renderOrder;
                parent.add(...entries.map(({ id }) => mounted.get(id).group));
                break;
              }
              case 6: {
                selected.text =
                  selected.text.length === 0 ? `retained first line\nrestored ${String(selected.id)}` : '';
                live.label.text = selected.text;
                break;
              }
              case 7: {
                selected.batching = selected.batching === 'auto' ? 'shared' : 'auto';
                live.group.batching = selected.batching;
                break;
              }
              case 8: {
                if (entries.length > 1) {
                  const removed = entries.splice(random() % entries.length, 1)[0];
                  const removedLive = mounted.get(removed.id);
                  removedLive.label.dispose();
                  removedLive.label.removeFromParent();
                  removedLive.group.dispose();
                  removedLive.group.removeFromParent();
                  mounted.delete(removed.id);
                }
                break;
              }
              case 9: {
                parent.visible = !parent.visible;
                break;
              }
            }

            const renderObject = scene.getObjectByName('@pmndrs/glyph:anonymous');
            assert.ok(renderObject);
            if ((step & 1) === 0) scene.add(parent);
            else scene.add(renderObject);
            scene.updateMatrixWorld(true);
            for (const draw of rootDraws(scene)) {
              const storage = draw.geometry.getAttribute(glyphAttribute(bitmapSchema.buffers.origin.id));
              if (storageGenerations.has(storage)) continue;
              storageGenerations.add(storage);
              storageGenerationChanged = true;
            }

            const retained = rendererDifferentialSnapshot(scene, undefined, entries, mounted);
            const coldName = `cold-${transformMode}-${String(step)}`;
            const coldRoot = three(coldName);
            const coldScene = new THREE.Scene();
            const coldParent = new THREE.Group();
            coldParent.visible = parent.visible;
            const coldMounted = new Map();
            for (const entry of [...entries].sort((left, right) => left.id - right.id)) {
              coldMounted.set(entry.id, mountRendererDifferentialEntry(coldRoot, font, coldParent, entry));
            }
            coldParent.add(...entries.map(({ id }) => coldMounted.get(id).group));
            coldScene.add(coldParent);
            coldScene.updateMatrixWorld(true);
            try {
              assert.deepEqual(
                retained,
                rendererDifferentialSnapshot(coldScene, coldName, entries, coldMounted),
                `retained step ${String(step)} must match a cold full checkpoint`,
              );
            } finally {
              for (const { group, label } of coldMounted.values()) {
                label.dispose();
                group.dispose();
              }
              coldRoot.dispose();
            }
          }
          assert.equal(
            storageGenerationChanged,
            true,
            'the mutation sequence must cross a retained storage generation',
          );
        } finally {
          for (const { group, label } of mounted.values()) {
            label.dispose();
            group.dispose();
          }
        }
      });
    }
  } finally {
    font.dispose();
  }
});

test('an empty root retains its publication until explicit teardown and can publish again', async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await loadFont({ baked: { bytes: await readFile(fontUrl) } }, bitmap({ strikes: [16] }));
  const root = three('transient');
  const scene = new THREE.Scene();
  const first = root.createText({ font, text: 'first' });
  scene.add(first);
  scene.updateMatrixWorld(true);
  assert.ok(scene.getObjectByName('@pmndrs/glyph:transient'));
  assert.ok(root.gpuBytes > 0);

  first.dispose();
  assert.equal(root.textCount, 0);
  await Promise.resolve();
  assert.equal(
    scene.getObjectByName('@pmndrs/glyph:transient'),
    undefined,
    'the empty root no longer retains its Scene',
  );
  assert.ok(root.gpuBytes > 0, 'an empty root retains reusable publication resources');
  glyph.shape();
  assert.equal(rootDraws(scene, 'transient').length, 0, 'empty publication settles removal without reattaching a draw');

  const second = root.createText({ font, text: 'second' });
  scene.add(second);
  scene.updateMatrixWorld(true);
  assert.ok(scene.getObjectByName('@pmndrs/glyph:transient'), 'the same idempotent root can publish again');
  assert.ok(rootDraws(scene, 'transient').length > 0, 'the retained publisher renders new content');
  second.dispose();
  root.dispose();
  assert.equal(root.gpuBytes, 0, 'explicit teardown releases publication resources');
  font.dispose();
});

test('a root restores its draw object when the host clears and reattaches the authored tree', async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await loadFont({ baked: { bytes: await readFile(fontUrl) } }, bitmap({ strikes: [16] }));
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
    font.dispose();
  }
});

test('a scene of text is disposed while it is walked, and is left with what the application put there', async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await loadFont({ baked: { bytes: await readFile(fontUrl) } }, bitmap({ strikes: [16] }));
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
  font.dispose();
});

test('a scene made right after another is disposed draws in its first frame', async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await loadFont({ baked: { bytes: await readFile(fontUrl) } }, bitmap({ strikes: [16] }));
  for (let round = 0; round < 3; round += 1) {
    const scene = new THREE.Scene();
    const text = three.createText({ font, text: 'A' });
    scene.add(text);
    scene.updateMatrixWorld(true);
    assert.equal(rootDraws(scene).length, 1, `round ${round}`);
    scene.traverse((object) => object.dispose?.());
  }
  font.dispose();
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

test('public 2D flow accepts keyed polygons and composes around multiple exclusions', async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await loadFont({ baked: { bytes: await readFile(fontUrl) } }, bitmap({ strikes: [16] }));
  t.after(() => font.dispose());
  instrumentedGlyph.reset();
  const text = three.createText({
    font,
    text: 'iiiiiiiiiiiiiiiiiiii',
    layout: { wrap: 'word', dropCap: { lines: 3, marginInline: 4 } },
    constraints: {
      width: { mode: 'exact', size: 120 },
      height: { mode: 'exact', size: 80 },
    },
    flow: {
      regions: [
        {
          key: 'body',
          shape: {
            kind: 'polygon',
            vertices: [
              [0, 0],
              [120, 0],
              [120, 80],
              [0, 80],
            ],
          },
          exclusions: [
            { key: 'first', shape: { kind: 'rectangle', bounds: [24 + 2 ** -30, 0, 34, 80] } },
            { key: 'second', shape: { kind: 'rectangle', bounds: [64, 0, 74, 80] } },
          ],
        },
      ],
    },
  });
  t.after(() => text.dispose());

  assert.deepEqual(
    [instrumentedGlyph.measureCrossings, instrumentedGlyph.prepareBatchCrossings, instrumentedGlyph.crossings],
    [0, 0, 0],
    'construction validates the flow configuration without entering the engine',
  );
  const layout = text.glyphs();
  assert.equal(instrumentedGlyph.measureCrossings, 1, 'the first read prepares the paragraph in one crossing');
  assert.deepEqual(
    instrumentedGlyph.latestMeasurementRequestCounts(),
    {
      paragraph: 1,
      paragraphOrder: 0,
      text: 1,
      style: 1,
      constraint: 1,
      region: 1,
      exclusion: 2,
      inlineObject: 0,
    },
    'the read request carries the authored flow configuration',
  );
  assert.deepEqual(text.glyphs(), layout, 'a second read of the prepared paragraph answers the same columns');
  assert.equal(instrumentedGlyph.measureCrossings, 1, 'a second read replays no flow configuration');
  assert.equal(layout.lineCount, 1, 'the three disjoint slots remain one logical line');
  const inlineJumps = [...layout.x]
    .slice(1)
    .map((x, index) => x - layout.x[index])
    .filter((advance) => advance > 8);
  assert.equal(inlineJumps.length, 2, 'the exclusions introduce two cross-slot x jumps');
  assert.ok(Object.isFrozen(text.flow));
  assert.ok(Object.isFrozen(text.flow.regions[0].shape.vertices));
  assert.equal(
    text.flow.regions[0].exclusions[0].shape.bounds[0],
    24,
    'public flow coordinates normalize to their exact f32 wire value before revision comparison',
  );

  assert.throws(() => {
    text.flow = {
      regions: [
        { key: 'duplicate', shape: { kind: 'rectangle', bounds: [0, 0, 20, 20] } },
        { key: 'duplicate', shape: { kind: 'rectangle', bounds: [20, 0, 40, 20] } },
      ],
    };
  }, /region key "duplicate" is duplicated/);
  assert.throws(() => {
    text.flow = {
      regions: [
        {
          key: 'crossed',
          shape: {
            kind: 'polygon',
            vertices: [
              [0, 0],
              [20, 20],
              [0, 20],
              [20, 0],
            ],
          },
        },
      ],
    };
  }, /nonzero finite area|must not self-intersect/);
});

test('moving multiple exclusions matches cold LTR, RTL, and mixed-direction flow', async (t) => {
  const three = await createThreeTestHandle(t);
  const [inter, amiri] = await Promise.all([
    loadFont({ baked: { bytes: await readFile(fontUrl) } }, bitmap({ strikes: [16] })),
    loadFont({ baked: { bytes: await readFile(amiriFontUrl) } }, bitmap({ strikes: [16] })),
  ]);
  const mixed = createFontStack(inter, amiri);
  t.after(() => {
    inter.dispose();
    amiri.dispose();
  });
  const flowAt = (moved) => ({
    regions: [
      {
        key: 'body',
        shape: { kind: 'rectangle', bounds: [0, 0, 220, 400] },
        exclusions: [
          {
            key: 'upper',
            shape: { kind: 'rectangle', bounds: moved ? [46, 20, 104, 80] : [18, 20, 76, 80] },
          },
          {
            key: 'lower',
            shape: {
              kind: 'polygon',
              vertices: moved
                ? [
                    [116, 84],
                    [182, 80],
                    [174, 144],
                    [108, 140],
                  ]
                : [
                    [140, 84],
                    [206, 80],
                    [198, 144],
                    [132, 140],
                  ],
            },
          },
        ],
      },
    ],
  });
  const cases = [
    {
      name: 'LTR',
      font: inter,
      text: 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau '.repeat(
        2,
      ),
      style: { direction: 'ltr', language: 'en' },
    },
    {
      name: 'RTL',
      font: amiri,
      text: 'النص العربي يتدفق بوضوح حول العوائق ويتابع القراءة بين الأعمدة دون فقدان ترتيب الكلمات '.repeat(2),
      style: { direction: 'rtl', language: 'ar' },
    },
    {
      name: 'mixed',
      font: mixed,
      text: 'النصPMNDRS2026العربي يتدفق حول object42 ثم يعود إلى العمود التالي مع Latintext واضح '.repeat(2),
      style: { direction: 'rtl', language: 'ar' },
    },
  ];
  const layoutFields = [
    'glyphIds',
    'clusters',
    'glyphFontSlots',
    'glyphBidiLevels',
    'glyphFontSizes',
    'x',
    'y',
    'glyphAdvances',
    'glyphInkX',
    'glyphInkY',
    'glyphInkWidths',
    'glyphInkHeights',
    'glyphFlags',
    'lineTextStarts',
    'lineTextEnds',
    'lineGlyphStarts',
    'lineGlyphCounts',
    'lineBaselines',
    'lineAdvances',
  ];

  for (const fixture of cases) {
    const properties = {
      font: fixture.font,
      text: fixture.text,
      style: { fontSize: 16, lineHeight: 1.25, ...fixture.style },
      constraints: {
        width: { mode: 'exact', size: 220 },
        height: { mode: 'exact', size: 400 },
      },
      layout: { align: 'justify', wrap: 'word' },
    };
    const retained = three.createText({ ...properties, flow: flowAt(false) });
    const initial = retained.glyphs();
    retained.flow = flowAt(true);
    const incremental = retained.glyphs();
    const cold = three.createText({ ...properties, flow: flowAt(true) });
    const rebuilt = cold.glyphs();
    try {
      assert.ok(incremental.lineCount > 2, `${fixture.name} must exercise multiple exclusion bands`);
      assert.ok(
        incremental.lineBaselines.some((baseline) => baseline >= 20 && baseline < 80),
        `${fixture.name} must cross the upper exclusion band`,
      );
      assert.ok(
        incremental.lineBaselines.some((baseline) => baseline >= 80 && baseline < 144),
        `${fixture.name} must cross the lower exclusion band`,
      );
      assert.notDeepEqual(
        Array.from(incremental.x),
        Array.from(initial.x),
        `${fixture.name} exclusions must move glyphs`,
      );
      if (fixture.name === 'LTR') {
        assert.ok(
          incremental.glyphBidiLevels.every((level) => (level & 1) === 0),
          'the LTR fixture must remain visually even-level',
        );
      } else if (fixture.name === 'RTL') {
        assert.ok(
          incremental.glyphBidiLevels.every((level) => (level & 1) === 1),
          'the RTL fixture must remain visually odd-level',
        );
      } else {
        assert.ok(new Set(incremental.glyphBidiLevels).size > 1, 'the mixed fixture must resolve multiple bidi levels');
      }
      assert.deepEqual(
        Array.from(incremental.glyphStableIds).sort((left, right) => left - right),
        Array.from(initial.glyphStableIds).sort((left, right) => left - right),
        `${fixture.name} exclusion movement must retain glyph identities`,
      );
      for (const field of layoutFields) {
        assert.deepEqual(
          Array.from(incremental[field]),
          Array.from(rebuilt[field]),
          `${fixture.name} ${field} must match cold flow`,
        );
      }
      assert.deepEqual(retained.measure(), cold.measure(), `${fixture.name} measurement must match cold flow`);
    } finally {
      retained.dispose();
      cold.dispose();
    }
  }
});

test('same-source drop caps preserve source ownership and flow body lines beside the cap', async (t) => {
  const three = await createThreeTestHandle(t);
  const [font, capFont] = await Promise.all([
    loadFont({ baked: { bytes: await readFile(fontUrl) } }, bitmap({ strikes: [16] })),
    loadFont({ baked: { bytes: await readFile(interSlugFontUrl) } }, slug),
  ]);
  const cap = textSpan(capFont, { fontSize: 48 });
  const source = 'f\u0301ollow brown fox jumps over the lazy dog and keeps running through the narrow column';
  const properties = {
    font,
    text: txt`${cap`f\u0301`}ollow brown fox jumps over the lazy dog and keeps running through the narrow column`,
    style: { fontSize: 16, lineHeight: 20 },
    constraints: { width: { mode: 'exact', size: 180 } },
    layout: {
      wrap: 'word',
      dropCap: {
        lines: 3,
        marginInline: 4,
        contour: [
          [0, 0],
          [1, 0],
          [0, 1],
        ],
      },
    },
  };
  const label = three.createText(properties);
  const scene = new THREE.Scene();
  scene.add(label);
  scene.updateMatrixWorld();
  t.after(() => {
    label.dispose();
    font.dispose();
    capFont.dispose();
  });

  const measurement = label.measure();
  assertCommitted(label);
  assert.ok(measurement.lineCount > 0, 'the combined flow must compose at least one body line');
  const layout = label.glyphs();
  assert.equal(layout.glyphCount, source.length, 'the source glyph stream has no duplicated or omitted unit');
  assert.deepEqual(
    Array.from(layout.clusters),
    [0, 0, ...Array.from({ length: source.length - 2 }, (_, index) => index + 2)],
    'the complete combining-mark grapheme stays in the cap and every later source unit stays in the body',
  );
  assert.ok(layout.lineCount > 3, 'the fixture must extend beyond the reserved body-line span');
  assert.equal(layout.lineTextStarts[0], 0, 'the first line owns the cap source prefix');

  const capIndex = layout.clusters.indexOf(0);
  const firstBodyIndex = layout.clusters.indexOf(2);
  assert.equal(capIndex, 0);
  assert.equal(firstBodyIndex, 2);
  assert.ok(layout.x[firstBodyIndex] > layout.x[capIndex] + 20, 'the first body line starts beside the cap');
  assert.ok(
    layout.x[layout.lineGlyphStarts[1]] < layout.x[firstBodyIndex],
    'the caller-authored triangular contour gives the next body line more inline space',
  );
  const firstUncutLineGlyph = layout.lineGlyphStarts[3];
  assert.ok(
    layout.x[firstUncutLineGlyph] < layout.x[firstBodyIndex],
    'body flow returns to the region start after the requested line span',
  );
  assert.ok(
    label.measureGlyphs()?.every((measuredGlyph) => measuredGlyph.drawnOrigin.equals(measuredGlyph.shapedOrigin)),
  );
  assert.equal(rootDraws(scene).length, 2, 'the Slug cap and Bitmap body remain two raster batches');

  label.text = txt`${cap`g\u0301`}ollow brown fox jumps over the lazy dog and keeps running through the narrow column`;
  scene.updateMatrixWorld(true);
  const incremental = label.glyphs();
  assert.equal(rootDraws(scene).length, 2, 'a retained cap edit preserves mixed-raster draw topology');
  const cold = three.createText({
    ...properties,
    text: txt`${cap`g\u0301`}ollow brown fox jumps over the lazy dog and keeps running through the narrow column`,
  });
  t.after(() => cold.dispose());
  const coldLayout = cold.glyphs();
  for (const field of ['glyphIds', 'clusters', 'lineGlyphStarts', 'lineGlyphCounts', 'x', 'y']) {
    assert.deepEqual(
      Array.from(incremental[field]),
      Array.from(coldLayout[field]),
      `${field} must match cold cap edit`,
    );
  }
});

test('same-source drop caps compose through an explicit multi-line flow region', async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await loadFont({ baked: { bytes: await readFile(fontUrl) } }, bitmap({ strikes: [16] }));
  const scene = new THREE.Scene();
  const cap = textSpan({ fontSize: 48 });
  const source = 'f\u0301ollow brown fox jumps over the lazy dog and keeps running through the narrow column';
  const formatted = txt`${cap`f\u0301`}ollow brown fox jumps over the lazy dog and keeps running through the narrow column`;
  const flowAt = (inlineStart) => ({
    regions: [
      {
        key: 'body',
        shape: { kind: 'rectangle', bounds: [0, 0, 180, 180] },
        exclusions: [{ key: 'lower-float', shape: { kind: 'rectangle', bounds: [inlineStart, 70, 175, 110] } }],
      },
    ],
  });
  const initialFlow = flowAt(130);
  const movedFlow = flowAt(105);
  const properties = {
    font,
    text: formatted,
    style: { fontSize: 16, lineHeight: 1.25 },
    constraints: {
      width: { mode: 'exact', size: 180 },
      height: { mode: 'exact', size: 180 },
    },
    layout: { wrap: 'word', dropCap: { lines: 3, marginInline: 4 } },
  };
  const label = three.createText({
    ...properties,
    flow: initialFlow,
  });
  scene.add(label);
  scene.updateMatrixWorld(true);
  t.after(() => {
    label.dispose();
    font.dispose();
  });

  const layout = label.glyphs();
  assertCommitted(label);
  assert.ok(layout.lineCount > 3);
  assert.equal(layout.glyphCount, source.length);

  label.flow = movedFlow;
  scene.updateMatrixWorld(true);
  const incremental = label.glyphs();
  const cold = three.createText({ ...properties, flow: movedFlow });
  scene.add(cold);
  scene.updateMatrixWorld(true);
  t.after(() => cold.dispose());
  const coldLayout = cold.glyphs();
  assert.notDeepEqual(Array.from(incremental.x), Array.from(layout.x));
  assert.deepEqual(
    Array.from(incremental.glyphStableIds),
    Array.from(layout.glyphStableIds),
    'moving the exclusion must retain the paragraph glyph identities',
  );
  for (const field of ['clusters', 'lineGlyphStarts', 'lineGlyphCounts', 'x', 'y']) {
    assert.deepEqual(Array.from(incremental[field]), Array.from(coldLayout[field]), `${field} must match cold flow`);
  }
  const interactionSnapshot = (text) => {
    const inspected = text.glyphs();
    const bodyLine = 3;
    const bodyGlyph = inspected.lineGlyphStarts[bodyLine];
    const caret = (glyphIndex, line) => {
      const position = text.hitTest({ x: inspected.x[glyphIndex], y: inspected.lineBaselines[line] });
      const { rect } = text.caret(position);
      return { ...position, rect: [rect.x, rect.y, rect.width, rect.height] };
    };
    const selection = (start, end) =>
      text.rangeRects(start, end).map((rect) => [rect.x, rect.y, rect.width, rect.height]);
    return {
      capCaret: caret(0, 0),
      bodyCaret: caret(bodyGlyph, bodyLine),
      capSelection: selection(0, 2),
      bodySelection: selection(2, source.length),
      measurements: text.measureGlyphs()?.map((placement) => ({
        index: placement.index,
        shapedOrigin: placement.shapedOrigin.toArray(),
        drawnOrigin: placement.drawnOrigin.toArray(),
        matrix: placement.originalMatrix.toArray(),
        ink: [...placement.localInkBounds.min.toArray(), ...placement.localInkBounds.max.toArray()],
        advance: [...placement.localAdvanceBounds.min.toArray(), ...placement.localAdvanceBounds.max.toArray()],
      })),
    };
  };
  const incrementalInteractions = interactionSnapshot(label);
  assert.ok(incrementalInteractions.capSelection?.length === 1, 'the complete cap grapheme has one selection rect');
  assert.ok(incrementalInteractions.bodySelection?.length > 1, 'the body selection spans several composed lines');
  assert.ok(incrementalInteractions.capCaret !== undefined, 'the cap owns a reachable caret');
  assert.ok(incrementalInteractions.bodyCaret !== undefined, 'the resumed body owns a reachable caret');
  assert.deepEqual(
    incrementalInteractions,
    interactionSnapshot(cold),
    'drop-cap measurement, caret, and selection queries must match cold flow',
  );
});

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

test('Three carries supported text effects into MSDF lanes and rejects them for unsupported techniques', async (t) => {
  const three = await createThreeTestHandle(t);
  const bytes = await readFile(multiTechniqueFontUrl);
  const [bitmapFont, msdfFont, slugFont] = await loadFont({ baked: dataUrl(bytes) }, [
    bitmap({ strikes: [32] }),
    msdf,
    slug,
  ]);
  const effectStyle = {
    fontSize: 32,
    color: '#00ff00',
    opacity: 0.5,
    outline: { color: '#ff000080', width: 2 },
    shadow: { color: '#0000ff80', offset: [3, 4] },
  };
  assert.throws(() => three.createText({ font: bitmapFont, text: 'A', style: effectStyle }), /pmndrs\.bitmap.*outline/);
  assert.throws(() => three.createText({ font: slugFont, text: 'A', style: effectStyle }), /pmndrs\.slug.*outline/);

  const scene = new THREE.Scene();
  const group = three.createTextGroup();
  const smaller = textSpan({ fontSize: 24 });
  const label = three.createText({
    font: msdfFont,
    text: txt`${smaller`A`}`,
    style: effectStyle,
  });
  try {
    group.add(label);
    scene.add(group);
    scene.updateMatrixWorld(true);
    assertCommitted(label);
    const draw = rootDraws(scene)[0];
    assert.ok(draw, 'MSDF effect text must publish a draw');
    const effects = draw.geometry.getAttribute(glyphAttribute(msdfSchema.buffers.effectColor.id)).array;
    const page = draw.geometry.getAttribute(glyphAttribute(msdfSchema.buffers.effect.id)).array;
    const color = draw.geometry.getAttribute(glyphAttribute(msdfSchema.buffers.color.id)).array;
    assert.deepEqual([...color.slice(0, 3)], [0, 1, 0], 'a typography-only span must inherit foreground');
    assert.deepEqual([...effects.slice(0, 2)], [0x400000ff, 0x40ff0000]);
    const effectFontSize = 24;
    const expectedEffects = [3 / effectFontSize, 4 / effectFontSize, 2 / effectFontSize];
    for (let lane = 0; lane < expectedEffects.length; lane += 1) {
      assert.ok(
        Math.abs(page[lane] - expectedEffects[lane]) < 1e-6,
        `MSDF effect lane ${lane} must retain its em-relative value`,
      );
    }
    label.style = {
      ...effectStyle,
      outline: { color: '#00ffff80', width: 2 },
    };
    scene.updateMatrixWorld(true);
    assert.deepEqual(
      [...effects.slice(0, 2)],
      [0x40ffff00, 0x40ff0000],
      'a retained color-only edit must rewrite the packed effect buffer',
    );
    assert.ok(Number.isInteger(page[3]) && page[3] > 0, 'the fourth effect lane addresses the glyph table row');

    // Shaders negate the unit quad's y, so its triangles must be clockwise in the unit square to face +z.
    const corners = draw.geometry.getAttribute('position').array;
    for (const first of [0, 9]) {
      const [ax, ay, , bx, by, , cx, cy] = corners.subarray(first, first + 9);
      const placedArea = (bx - ax) * (-cy + ay) - (-by + ay) * (cx - ax);
      assert.ok(placedArea > 0, 'a placed glyph quad is front-facing');
    }

    // A draw renders with the graph that composes exactly the effects its instances use.
    const complete = rootDraws(scene)[0].material;
    label.style = { fontSize: 32, color: '#00ff00' };
    scene.updateMatrixWorld(true);
    const fillOnly = rootDraws(scene)[0].material;
    assert.notEqual(fillOnly, complete, 'text without effects leaves the outline-and-shadow graph');
    label.style = { fontSize: 32, color: '#00ff00', shadow: { color: '#0000ff80', offset: [3, 4] } };
    scene.updateMatrixWorld(true);
    const shadowed = rootDraws(scene)[0].material;
    assert.notEqual(shadowed, fillOnly, 'a paint change that adds a shadow selects a graph that composes it');
    assert.notEqual(shadowed, complete, 'a shadow alone does not compose an outline');
    label.style = { fontSize: 32, color: '#00ff00' };
    scene.updateMatrixWorld(true);
    assert.equal(rootDraws(scene)[0].material, fillOnly, 'each effect combination keeps one material');
    label.style = effectStyle;
    scene.updateMatrixWorld(true);
    assert.equal(rootDraws(scene)[0].material, complete, 'both effects return to the complete graph');

    // A caller's material is never exchanged, whatever effects its instances use.
    label.style = { fontSize: 32, color: '#00ff00' };
    scene.updateMatrixWorld(true);
    const authored = [];
    label.material = defineTextMaterial((context) => {
      const material = context.createDefaultMaterial();
      authored.push(material);
      return material;
    });
    scene.updateMatrixWorld(true);
    assert.equal(authored.length > 0, true, 'the factory realizes the MSDF draw');
    assert.equal(rootDraws(scene)[0].material, authored.at(-1), 'a custom material stays on its draw');
  } finally {
    group.dispose();
    label.dispose();
    bitmapFont.dispose();
    msdfFont.dispose();
    slugFont.dispose();
  }
});

test('Three Text and TextGroup late-bind, synchronize, reparent, and dispose through the scene graph', async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await loadFont({ baked: dataUrl(await readFile(fontUrl)) }, bitmap({ strikes: [16] }));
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
  font.dispose();
});

test('nested TextGroup nodes inherit presentation without creating nested publication boundaries', async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await loadFont({ baked: dataUrl(await readFile(fontUrl)) }, bitmap({ strikes: [16] }));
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
    font.dispose();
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

test('renderer rejection waits for explicit invalidation and then checkpoints without copied bytes', async (t) => {
  const three = await createThreeTestHandle(t);
  const instrumented = instrumentedGlyph;
  instrumented.reset();
  const font = await loadFont({ baked: dataUrl(await readFile(fontUrl)) }, bitmap({ strikes: [16] }));
  let failMaterial = true;
  let label;
  const material = defineTextMaterial((context) => {
    if (failMaterial) {
      assert.throws(() => glyph.shape(), /cannot be reentered while a borrowed render plan is active/u);
      throw new Error('deliberate material realization failure');
    }
    return context.createDefaultMaterial();
  });
  const scene = new THREE.Scene();
  const group = three.createTextGroup();
  label = three.createText({ font, material, text: 'Retry me' });
  group.add(label);
  scene.add(group);

  assert.throws(() => renderScene(scene), /deliberate material realization failure/u, 'the render throws it');
  assert.equal(label.commitState().status, 'pending', 'the rejected publication drew nothing');
  assert.equal(instrumented.crossings, 1);
  const rejectedGeneration = instrumented.latestUpdateGeneration;
  assert.equal(rootDraws(scene).length, 0);
  assert.ok(label.measure().glyphCount > 0, 'measurement remains independent of material realization');
  assert.equal(instrumented.crossings, 1, 'measurement must not retry or consume renderer publication');
  assert.ok(label.glyphs().glyphCount > 0, 'renderer-free positioned inspection survives renderer rejection');
  assert.ok(
    label.measureGlyphs().length > 0,
    'desired-layout measurements remain available while renderer realization failed',
  );
  assert.throws(
    () => label.split(),
    /deliberate material realization failure/,
    'the independent copy reports its own material realization failure without retrying source publication',
  );
  assert.equal(instrumented.crossings, 1, 'inspection must not turn a rejected unchanged frame into a retry');

  failMaterial = false;
  group.visible = false;
  assert.doesNotThrow(() => renderScene(scene), 'a rejection is thrown once');
  assert.equal(instrumented.crossings, 1, 'an unchanged frame must not retry a renderer implementation failure');
  assert.equal(rootDraws(scene).length, 0);

  label.material = material;
  assert.doesNotThrow(() => renderScene(scene), 'a successful checkpoint must not repeat the old failure');
  assertCommitted(group);
  assert.equal(instrumented.crossings, 2, 'explicit material invalidation must request a checkpoint from the engine');
  assert.equal(
    instrumented.latestAcknowledgedGeneration,
    rejectedGeneration - 1,
    'measurement must not acknowledge the renderer-rejected publication',
  );
  assert.equal(rootDraws(scene).length, 1);
  assert.equal(rootDraws(scene)[0].visible, false, 'retry must publish the current hidden batch scope');

  group.visible = true;
  scene.updateMatrixWorld();
  assert.equal(rootDraws(scene)[0].visible, true, 'the accepted retry must install live scope synchronization');

  label.text = 'New input after recovery';
  scene.updateMatrixWorld();
  assertCommitted(group);
  assert.equal(instrumented.crossings, 3, 'new input after recovery must publish normally');
  assert.equal(rootDraws(scene).length, 1);

  group.dispose();
  label.dispose();
  font.dispose();
});

test('a rejected fixed-capacity candidate holds its font-stack lease past disposal only once a read prepared it', async (t) => {
  const three = await createThreeTestHandle(t, defineThreeConfig({ capacity: { size: 1, policy: 'fixed' } }));
  const registerFontStack = GlyphHandleState.prototype.registerFontStack;
  const disposeFontStack = GlyphHandleState.prototype.disposeFontStack;
  let registrations = 0;
  let disposals = 0;
  GlyphHandleState.prototype.registerFontStack = function (...args) {
    registrations += 1;
    return registerFontStack.apply(this, args);
  };
  GlyphHandleState.prototype.disposeFontStack = function (...args) {
    disposals += 1;
    return disposeFontStack.apply(this, args);
  };
  t.after(() => {
    GlyphHandleState.prototype.registerFontStack = registerFontStack;
    GlyphHandleState.prototype.disposeFontStack = disposeFontStack;
  });

  const fontDomain = createThreeFontDomain();
  const font = await fontDomain.loadFont({ baked: dataUrl(await readFile(fontUrl)) }, bitmap({ strikes: [16] }));
  const scene = new THREE.Scene();
  const label = three.createText({ font, text: 'over budget' });
  let prepared;
  try {
    const engineCrossings = () => [
      instrumentedGlyph.measureCrossings,
      instrumentedGlyph.prepareBatchCrossings,
      instrumentedGlyph.crossings,
    ];
    instrumentedGlyph.reset();
    scene.add(label);
    scene.updateMatrixWorld();
    assert.deepEqual(label.commitState(), { status: 'pending' });
    assert.equal(registrations, 1, 'the rejected candidate holds one font-stack registration');
    assert.deepEqual(engineCrossings(), [0, 0, 0], 'a candidate the adapter rejects is never prepared or published');
    label.dispose();
    assert.equal(disposals, registrations, 'a paragraph the engine never prepared releases its stack on disposal');
    glyph.shape();
    assert.deepEqual(engineCrossings(), [0, 0, 0], 'removing a never-prepared paragraph sends the engine nothing');

    prepared = three.createText({ font, text: 'over budget' });
    scene.add(prepared);
    scene.updateMatrixWorld();
    assert.deepEqual(prepared.commitState(), { status: 'pending' });
    assert.ok(prepared.measure().glyphCount > 0, 'a rejected candidate still answers reads');
    assert.deepEqual(
      engineCrossings(),
      [2, 0, 0],
      'the read prepares the rejected candidate in one crossing; its glyph count positions it in one more',
    );
    const disposalsBeforePreparedRemoval = disposals;
    prepared.dispose();
    assert.equal(
      disposals,
      disposalsBeforePreparedRemoval,
      'the prepared paragraph protects its stack until Rust consumes removal',
    );
    glyph.shape();
    assert.equal(disposals, registrations, 'empty publication retires the rejected candidate stack');
    const replacement = three.createText({ font, text: 'A' });
    try {
      scene.add(replacement);
      scene.updateMatrixWorld(true);
      assert.equal(replacement.commitState().status, 'committed', 'removed text releases the adapter capacity');
      const accepted = replacement.commitState();
      assert.throws(
        () =>
          replacement.set({
            text: 'invalid length must not count',
            constraints: { width: { mode: 'exact', size: NaN } },
          }),
        /width/u,
      );
      assert.equal(replacement.text, 'A');
      scene.updateMatrixWorld(true);
      assert.deepEqual(replacement.commitState(), accepted, 'a failed setter preserves the capacity contribution');
      replacement.text = 'A😀';
      scene.updateMatrixWorld(true);
      assert.equal(replacement.commitState().status, 'pending', 'capacity counts authored UTF-16 units');
      replacement.text = 'B';
      scene.updateMatrixWorld(true);
      assert.equal(replacement.commitState().status, 'committed', 'shrinking the same owner repairs capacity');
    } finally {
      replacement.dispose();
    }
  } finally {
    label.dispose();
    prepared?.dispose();
    font.dispose();
    fontDomain.dispose();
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
  const texture = { needsUpdate: false };
  transforms.pbo = texture;
  for (let frame = 0; frame < 4 * rows; frame += 1) moveEveryLabel();
  assert.equal(texture.needsUpdate, true, 'moved transforms dirty the WebGL2 texture');
  assert.equal(transforms.updateRanges.length, 0, 'a texture-backed table keeps no update ranges');
  texture.needsUpdate = false;
  scene.updateMatrixWorld();
  assert.equal(texture.needsUpdate, false, 'an unchanged frame leaves the WebGL2 texture clean');

  root.dispose();
  for (const label of labels) label.dispose();
  group.dispose();
  font.dispose();
  fontDomain.dispose();
});

test('Three keeps a material across a replaced buffer generation and binds it to the successors', async (t) => {
  const spanAndDrawBuffers = [];
  const config = defineThreeConfig({ capacity: { size: 2, policy: 'grow' } });
  const three = await createThreeTestHandle(t, {
    ...config,
    renderer(context) {
      const renderer = config.renderer(context);
      const decode = renderer.decode.bind(renderer);
      renderer.decode = (frame) => {
        if (frame.displayList.kind === 'replace') {
          const draw = frame.displayList.value.children.at(0);
          assert.equal(draw?.kind, 'batch');
          // Consume the span before the draw's lazy buffer list, as a configured renderer may do.
          const spanBuffer = draw.instances.at(0).value.input.buffer;
          const drawBuffer = draw.value.input.buffers.at(0);
          spanAndDrawBuffers.push({ spanBuffer, drawBuffer });
        }
        return decode(frame);
      };
      return renderer;
    },
  });
  const fontDomain = createThreeFontDomain();
  const font = await fontDomain.loadFont({ baked: dataUrl(await readFile(fontUrl)) }, bitmap({ strikes: [16] }));
  const materials = [];
  const disposed = new Set();
  const material = defineTextMaterial((context) => {
    const created = context.createDefaultMaterial();
    created.addEventListener('dispose', () => disposed.add(created));
    materials.push(created);
    return created;
  });
  const scene = new THREE.Scene();
  const group = three.createTextGroup();
  const label = three.createText({ font, material, text: 'AB' });
  group.add(label);
  scene.add(group);
  scene.updateMatrixWorld();
  const initialMaterial = rootDraws(scene)[0]?.material;
  assert.equal(initialMaterial, materials[0]);
  const initialAttributes = new Set(Object.values(rootDraws(scene)[0].geometry.attributes));
  const initialBuffer = spanAndDrawBuffers.at(-1)?.drawBuffer;
  assert.ok(initialBuffer);
  assert.equal(spanAndDrawBuffers.at(-1).spanBuffer, initialBuffer);

  label.text = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  scene.updateMatrixWorld();
  assert.ok(spanAndDrawBuffers.length > 1, 'growth publishes a replacement command tree');
  const grownBuffers = spanAndDrawBuffers.at(-1);
  assert.notEqual(grownBuffers.drawBuffer, initialBuffer, 'capacity growth installs a new canonical draw buffer');
  assert.equal(
    grownBuffers.spanBuffer,
    grownBuffers.drawBuffer,
    'the span binds the new generation before draw lookup',
  );
  // Capacity growth must not rebuild the shader graph: the same material reads the successor buffers.
  const grownDraw = rootDraws(scene)[0];
  assert.equal(materials.length, 1, 'growing physical buffers realizes no new material');
  assert.equal(grownDraw.material, initialMaterial, 'the grown draw renders with the material it had');
  assert.equal(disposed.size, 0, 'the surviving material is not retired with the buffers it used to read');
  const storageNodes = [];
  const seen = new Set();
  const visit = (node) => {
    if (node === null || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    if (node.isStorageBufferNode === true) storageNodes.push(node);
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value?.isNode === true) visit(value);
    }
  };
  for (const root of [initialMaterial.positionNode, initialMaterial.colorNode, initialMaterial.opacityNode])
    visit(root);
  assert.ok(storageNodes.length > 0, 'the material graph reads instance storage');
  const drawn = new Set(Object.values(grownDraw.geometry.attributes));
  assert.ok(
    storageNodes.some((node) => drawn.has(node.value) && !initialAttributes.has(node.value)),
    'storage nodes read the successor buffers',
  );
  for (const node of storageNodes) {
    assert.ok(drawn.has(node.value) || !initialAttributes.has(node.value), 'no storage node reads a retired buffer');
  }

  group.dispose();
  label.dispose();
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

test('a captured later root defers callback traversal until its own retirement outcome is known', async (t) => {
  const font = await loadFont({ baked: dataUrl(await readFile(fontUrl)) }, bitmap({ strikes: [16] }));
  t.after(() => font.dispose());

  for (const laterOutcome of [
    { name: 'primary zero', present: true, error: 0 },
    { name: 'no primary', present: false },
  ]) {
    await t.test(laterOutcome.name, async (subtest) => {
      const three = await createThreeTestHandle(subtest, defineThreeConfig({ capacity: { size: 1, policy: 'grow' } }));
      const rootNames = [`full-cycle-left-${laterOutcome.name}`, `full-cycle-right-${laterOutcome.name}`];
      const roots = rootNames.map((name) => three(name));
      const scenes = roots.map(() => new THREE.Scene());
      const groups = roots.map((root) => root.createTextGroup());
      const primaryFailure = new Error(`left retirement failure before ${laterOutcome.name}`);
      const secondaryFailure = new Error(`right pre-commit traversal failure before ${laterOutcome.name}`);
      let transformMustFail = false;
      let failingTransformUpdates = 0;
      let laterCommitCallbackStarted = false;
      let traversalRanBeforeLaterCommitCallback = false;
      class ThrowingTransformParent extends THREE.Object3D {
        updateWorldMatrix(updateParents, updateChildren) {
          if (transformMustFail) {
            transformMustFail = false;
            failingTransformUpdates += 1;
            traversalRanBeforeLaterCommitCallback ||= !laterCommitCallbackStarted;
            throw secondaryFailure;
          }
          return super.updateWorldMatrix(updateParents, updateChildren);
        }
      }
      const throwingParent = new ThrowingTransformParent();
      groups[1].add(throwingParent);
      let runEarlierRetirement = () => {};
      const earlierMaterial = defineTextMaterial((context) => {
        const material = context.createDefaultMaterial();
        material.addEventListener('dispose', () => runEarlierRetirement());
        return material;
      });
      const laterMaterial = defineTextMaterial((context) => {
        const material = context.createDefaultMaterial();
        material.addEventListener('dispose', () => {
          if (laterCommitCallbackStarted) return;
          laterCommitCallbackStarted = true;
          if (laterOutcome.present) throw laterOutcome.error;
        });
        return material;
      });
      const replacementMaterial = defineTextMaterial((context) => context.createDefaultMaterial());
      const labels = [
        roots[0].createText({ font, material: earlierMaterial, text: 'A' }),
        roots[1].createText({ font, material: laterMaterial, text: 'B' }),
      ];
      groups[0].add(labels[0]);
      groups[1].add(labels[1]);
      scenes[0].add(groups[0]);
      scenes[1].add(groups[1]);
      for (const scene of scenes) scene.updateMatrixWorld(true);
      const laterPublicationObject = rootDraws(scenes[1], rootNames[1])[0]?.parent;
      assert.ok(laterPublicationObject);
      scenes[1].add(groups[1]);
      scenes[1].updateMatrixWorld(true);
      assert.ok(
        scenes[1].children.indexOf(laterPublicationObject) < scenes[1].children.indexOf(groups[1]),
        'the later publication object must traverse before its authored group',
      );

      let earlierCallbackInvocations = 0;
      runEarlierRetirement = () => {
        earlierCallbackInvocations += 1;
        throwingParent.add(labels[1]);
        transformMustFail = true;
        scenes[1].updateMatrixWorld(true);
        throw primaryFailure;
      };
      labels[0].set({
        material: replacementMaterial,
        text: 'candidate 0 forces retained storage growth for retirement',
      });
      labels[1].set({
        material: replacementMaterial,
        text: 'candidate 1 forces retained storage growth for retirement',
      });

      const publicationThrow = captureThrown(() => glyph.shape());
      assert.equal(earlierCallbackInvocations, 1, 'the earlier material retirement callback must run once');
      assert.ok(failingTransformUpdates > 0, 'the callback must enter the later root throwing transform override');
      assert.equal(
        traversalRanBeforeLaterCommitCallback,
        true,
        'the later transform failure must precede its renderer commit callback',
      );
      assert.equal(publicationThrow.present, true);
      assert.ok(publicationThrow.error instanceof AggregateError);
      const expectedLaterFailure = laterOutcome.present ? laterOutcome.error : secondaryFailure;
      assert.deepEqual(publicationThrow.error.errors, [primaryFailure, expectedLaterFailure]);
      assert.equal(laterCommitCallbackStarted, true, 'the later renderer commit must reach its public callback');
      assert.deepEqual(labels[0].commitState(), { status: 'committed', revision: 1 });
      assert.deepEqual(labels[1].commitState(), { status: 'committed', revision: 1 });

      transformMustFail = false;
      labels[1].text = `recovered ${laterOutcome.name}`;
      glyph.shape();
      scenes[1].updateMatrixWorld(true);
      assert.deepEqual(labels[1].commitState(), { status: 'committed', revision: 2 });
      assertCommitted(groups[1]);

      for (const label of labels) label.dispose();
      for (const group of groups) group.dispose();
      for (const root of roots) root.dispose();
    });
  }
});

test('shape settlement rejects lifecycle disposal until every captured root consumes its failure', async (t) => {
  const font = await loadFont({ baked: dataUrl(await readFile(fontUrl)) }, bitmap({ strikes: [16] }));
  t.after(() => font.dispose());

  for (const target of ['second root', 'handle']) {
    await t.test(target, async (subtest) => {
      const three = await createThreeTestHandle(subtest, defineThreeConfig({ capacity: { size: 1, policy: 'grow' } }));
      const roots = [three(`settlement-left-${target}`), three(`settlement-right-${target}`)];
      const scenes = [new THREE.Scene(), new THREE.Scene()];
      const groups = [];
      const labels = [];
      const thrownValues = [undefined, 0];
      const replacementMaterial = defineTextMaterial((context) => context.createDefaultMaterial());
      // Root 0 moves to a new Scene, so its accepted hook synchronizes every transform: application code in a
      // matrix override runs while the roots settle, as well as earlier, while the render plan is borrowed.
      const disposalAttempts = [];
      const disposingParent = new VisitingParent(() =>
        disposalAttempts.push(captureThrown(() => (target === 'second root' ? roots[1].dispose() : three.dispose()))),
      );
      new THREE.Scene().add(disposingParent);

      for (let index = 0; index < roots.length; index += 1) {
        const thrownValue = thrownValues[index];
        const retiringMaterial = defineTextMaterial((context) => {
          const material = context.createDefaultMaterial();
          material.addEventListener('dispose', () => {
            throw thrownValue;
          });
          return material;
        });
        const group = roots[index].createTextGroup();
        const label = roots[index].createText({ font, material: retiringMaterial, text: String(index) });
        group.add(label);
        scenes[index].add(group);
        scenes[index].updateMatrixWorld(true);
        groups.push(group);
        labels.push(label);
      }

      for (const [index, label] of labels.entries()) {
        label.material = replacementMaterial;
        label.text = `settlement replacement ${String(index)} grows retained storage`;
      }
      disposingParent.add(groups[0]);
      disposingParent.armed = true;
      const cleanupThrow = captureThrown(() => glyph.shape());
      disposingParent.armed = false;
      assert.ok(
        disposalAttempts.every((attempt) => attempt.present),
        'no lifecycle mutation succeeds inside glyph.shape()',
      );
      assert.ok(
        disposalAttempts.some((attempt) => /shape participants are settling/u.test(String(attempt.error))),
        'lifecycle mutation must reject during participant settlement',
      );
      assert.equal(cleanupThrow.present, true);
      assert.ok(cleanupThrow.error instanceof AggregateError);
      assert.equal(cleanupThrow.error.errors.length, 2);
      assert.ok(Object.is(cleanupThrow.error.errors[0], undefined));
      assert.ok(Object.is(cleanupThrow.error.errors[1], 0));
      assert.equal(three.disposed, false);
      assert.equal(roots[0].disposed, false);
      assert.equal(roots[1].disposed, false);
      assert.deepEqual(labels[0].commitState(), { status: 'committed', revision: 2 });
      assert.deepEqual(labels[1].commitState(), { status: 'committed', revision: 2 });

      for (const label of labels) label.dispose();
      for (const group of groups) group.dispose();
      for (const root of roots) root.dispose();
      three.dispose();
      assert.equal(three.disposed, true, 'ordinary disposal succeeds after settlement releases the gate');
    });
  }
});

test('shape settlement rejects disposal of a detached unbound Text before local mutation', async (t) => {
  const three = await createThreeTestHandle(t, defineThreeConfig({ capacity: { size: 1, policy: 'grow' } }));
  const fontBytes = await readFile(fontUrl);
  const font = await loadFont({ baked: dataUrl(fontBytes) }, bitmap({ strikes: [16] }));
  const face = glyph.fontFace(new Blob([fontBytes], { type: 'model/gltf-binary' }), {
    format: bitmap({ strikes: [16] }),
  });
  await face.bitmap.load();
  const scene = new THREE.Scene();
  const group = three.createTextGroup();
  const retirementValue = undefined;
  const retiringMaterial = defineTextMaterial((context) => {
    const material = context.createDefaultMaterial();
    material.addEventListener('dispose', () => {
      throw retirementValue;
    });
    return material;
  });
  const replacementMaterial = defineTextMaterial((context) => context.createDefaultMaterial());
  const active = three.createText({ font, material: retiringMaterial, text: 'active' });
  const detached = three.createText({ font: face.bitmap, text: 'detached' });
  // Moved to a new Scene, the root synchronizes every transform in its accepted hook, running this override.
  const disposalAttempts = [];
  const disposingParent = new VisitingParent(() => disposalAttempts.push(captureThrown(() => detached.dispose())));
  new THREE.Scene().add(disposingParent);
  group.add(active);
  scene.add(group);
  scene.updateMatrixWorld(true);
  assert.equal(detached.bound, false, 'the counterexample requires a registered Text with no publication entry');
  assert.equal(three.textCount, 2);

  active.material = replacementMaterial;
  active.text = 'active replacement grows retained storage';
  disposingParent.add(group);
  disposingParent.armed = true;
  const cleanupThrow = captureThrown(() => glyph.shape());
  disposingParent.armed = false;
  assert.ok(
    disposalAttempts.every((attempt) => attempt.present),
    'no disposal succeeds inside glyph.shape()',
  );
  assert.ok(
    disposalAttempts.some((attempt) => /shape participants are settling/u.test(String(attempt.error))),
    'detached lifecycle mutation must use the settlement gate',
  );
  assert.equal(detached.disposed, false, 'rejected disposal must not set the public disposed flag');
  assert.equal(detached.bound, false, 'rejected disposal must not create a publication entry');
  assert.equal(three.textCount, 2, 'rejected disposal must preserve root membership');
  assert.ok(detached.measure().glyphCount > 0, 'rejected disposal must preserve its owned font lease and reads');
  assert.equal(cleanupThrow.present, true);
  assert.ok(Object.is(cleanupThrow.error, retirementValue), 'the outer call must retain the raw thrown value');
  assert.deepEqual(active.commitState(), { status: 'committed', revision: 2 });

  detached.dispose();
  assert.equal(detached.disposed, true, 'ordinary disposal succeeds after settlement releases the gate');
  assert.equal(three.textCount, 1);
  active.dispose();
  group.dispose();
  face.dispose();
  font.dispose();
});

test('one Rust plan partitions a mixed Bitmap to Slug fallback stack', async (t) => {
  const three = await createThreeTestHandle(t);
  const fontDomain = createThreeFontDomain();
  const [latin, icon] = await Promise.all([
    fontDomain.loadFont({ baked: dataUrl(await readFile(fontUrl)) }, bitmap({ strikes: [16] })),
    fontDomain.loadFont({ baked: dataUrl(await readFile(iconSlugFontUrl)) }, slug),
  ]);
  const realizedTechniques = [];
  const material = defineTextMaterial((context) => {
    realizedTechniques.push(context.format);
    return context.createDefaultMaterial();
  });
  const scene = new THREE.Scene();
  const label = three.createText({
    font: createFontStack(latin, icon),
    material,
    text: 'Hello \uf0ac',
  });
  scene.add(label);
  scene.updateMatrixWorld();

  const draws = rootDraws(scene);
  assertCommitted(label);
  assert.equal(draws.length, 2, 'Rust must partition fallback glyphs by renderer program and resource');
  assert.equal(
    draws.reduce((count, draw) => count + draw.geometry.instanceCount, 0),
    6,
  );
  assert.deepEqual(realizedTechniques.sort(), [bitmap.id, slug.id].sort());
  const inspection = label.glyphs();
  assert.equal(new Set(inspection.glyphFontSlots).size, 2, 'the fallback paragraph must retain both resolved fonts');
  assert.ok(
    inspection.glyphFontSlots.every((slot) => slot < inspection.fontHandles.length),
    'every package-produced glyph font slot must resolve through the published font table',
  );
  assert.deepEqual(
    draws
      .map(
        (draw) =>
          draw.geometry.getAttribute(glyphAttribute(bitmapSchema.buffers.size.id)) ??
          draw.geometry.getAttribute(glyphAttribute(slugSchema.buffers.rect.id)),
      )
      .map((attribute) => attribute.itemSize)
      .sort(),
    [2, 4],
    'Bitmap vec2 and Slug vec4 records must coexist without a user technique selector',
  );
  const slugDraw = draws.find((draw) => draw.geometry.getAttribute(glyphAttribute(slugSchema.buffers.rect.id)));
  assert.ok(slugDraw);
  const slugVertex = compileNodeMaterial(slugDraw).vertex;
  const slugStorageBindings = slugVertex.match(/var<storage/g) ?? [];
  assert.ok(
    slugStorageBindings.length <= 8,
    `Slug needs ${String(slugStorageBindings.length)} WebGPU vertex storage buffers`,
  );

  const [detached] = label.split();
  scene.add(detached);
  label.visible = false;
  scene.updateMatrixWorld(true);
  const detachedDraws = detached.children.filter((child) => child.isMesh);
  assert.equal(detachedDraws.length, 2, 'the detached copy must preserve both renderer-program batches');
  const detachedSlugDraw = detachedDraws.find((draw) =>
    draw.geometry.getAttribute(glyphAttribute(slugSchema.buffers.rect.id)),
  );
  assert.ok(detachedSlugDraw);
  const detachedSlugVertex = compileNodeMaterial(detachedSlugDraw).vertex;
  const detachedSlugStorageDeclarations = detachedSlugVertex.match(/^.*var<storage.*$/gm) ?? [];
  assert.ok(
    detachedSlugStorageDeclarations.length <= 8,
    `detached Slug storage bindings:\n${detachedSlugStorageDeclarations.join('\n')}`,
  );
  const transformStorages = detachedDraws.map((draw) => draw.geometry.getAttribute('_pmndrsGlyphInstanceTransforms'));
  assert.ok(transformStorages.every(Boolean));
  assert.equal(
    new Set(transformStorages).size,
    2,
    'each physical batch index space must own independent detached transform storage',
  );
  const firstBefore = new THREE.Matrix4();
  const lastBefore = new THREE.Matrix4();
  detached.getMatrixAt(0, firstBefore);
  detached.getMatrixAt(detached.count - 1, lastBefore);
  const movedFirst = firstBefore.clone();
  movedFirst.elements[12] += 13;
  detached.setMatrixAt(0, movedFirst);
  const lastAfterFirstWrite = new THREE.Matrix4();
  detached.getMatrixAt(detached.count - 1, lastAfterFirstWrite);
  assert.ok(
    lastAfterFirstWrite.equals(lastBefore),
    'record zero in a later renderer batch cannot alias record zero in the first batch',
  );
  const movedLast = lastBefore.clone();
  movedLast.elements[13] -= 7;
  detached.setMatrixAt(detached.count - 1, movedLast);
  const firstAfterLastWrite = new THREE.Matrix4();
  detached.getMatrixAt(0, firstAfterLastWrite);
  assert.ok(firstAfterLastWrite.equals(movedFirst), 'later-batch writes cannot overwrite the first batch');
  detached.dispose();

  label.dispose();
  latin.dispose();
  icon.dispose();
  fontDomain.dispose();
});

test('one Text coalesces interleaved font spans without crossing decoration paint layers', async (t) => {
  const three = await createThreeTestHandle(t);
  const [latin, serif] = await Promise.all([
    loadFont({ baked: dataUrl(await readFile(fontUrl)) }, bitmap({ strikes: [16] })),
    loadFont({ baked: dataUrl(await readFile(sourceSerifFontUrl)) }, bitmap({ strikes: [16] })),
  ]);
  const latinSpan = textSpan(latin);
  const serifSpan = textSpan(serif);
  const label = three.createText({
    font: latin,
    text: txt`${latinSpan`A`}${serifSpan`B`}${latinSpan`C`}`,
    style: { decoration: { underline: true, lineThrough: true } },
  });
  const scene = new THREE.Scene();
  scene.add(label);
  scene.updateMatrixWorld(true);

  const draws = rootDraws(scene);
  const depthKeys = draws.map((draw) => draw.userData.pmndrsGlyphDepthKey);
  assert.equal(
    depthKeys.filter((depth) => depth === 1).length,
    2,
    'the repeated Latin resource and intervening serif resource become one draw each',
  );
  assert.ok(depthKeys.indexOf(0) < depthKeys.indexOf(1), 'under decorations precede glyph draws');
  assert.ok(depthKeys.lastIndexOf(2) > depthKeys.lastIndexOf(1), 'over decorations follow glyph draws');

  label.dispose();
  latin.dispose();
  serif.dispose();
});

test('one Three root realizes two public Text objects as one indexed Rust draw', async (t) => {
  const three = await createThreeTestHandle(t);
  const instrumented = instrumentedGlyph;
  instrumented.reset();
  const font = await loadFont({ baked: dataUrl(await readFile(fontUrl)) }, bitmap({ strikes: [16] }));
  const scene = new THREE.Scene();
  const group = three.createTextGroup({ renderOrder: 3 });
  const left = three.createText({ font, text: 'AB' });
  const right = three.createText({
    font,
    text: 'CD',
    constraints: { width: { mode: 'exact', size: 100 }, height: { mode: 'exact', size: 100 } },
    layout: { columns: { count: 2, gap: 10 } },
  });
  left.position.x = 2;
  right.position.x = 5;
  group.add(left, right);
  scene.add(group);
  const engineCrossings = () => ({
    read: instrumented.measureCrossings,
    batch: instrumented.prepareBatchCrossings,
    publish: instrumented.crossings,
  });
  assert.deepEqual(
    engineCrossings(),
    { read: 0, batch: 0, publish: 0 },
    'construction, grouping, and attachment only mark paragraphs dirty',
  );
  scene.updateMatrixWorld();

  assertCommitted(group);
  assert.deepEqual(
    engineCrossings(),
    { read: 0, batch: 1, publish: 1 },
    'the first frame prepares both paragraphs in one batch crossing and publishes them in one more',
  );
  assert.deepEqual(
    instrumented.latestRequestCounts(),
    {
      paragraph: 0,
      paragraphOrder: 2,
      text: 0,
      style: 0,
      constraint: 0,
      region: 0,
      exclusion: 0,
      inlineObject: 0,
    },
    'publication consumes the batch preparation without replaying semantic input; grouping supplies two order records',
  );
  assert.deepEqual(
    instrumented.latestPreparationRequestCounts(),
    {
      paragraph: 2,
      paragraphOrder: 0,
      text: 2,
      style: 2,
      constraint: 2,
      region: 3,
      exclusion: 0,
      inlineObject: 0,
    },
    'one batch request states both paragraphs once: lifecycle, text, style, and geometry with the two column regions',
  );
  const draws = rootDraws(scene);
  assert.equal(draws.length, 1, 'compatible paragraphs must batch in Rust before Three sees the plan');
  assert.equal(draws[0].geometry.instanceCount, 4);
  const start = draws[0].userData.pmndrsGlyphRunStart;
  const indices = draws[0].geometry.getAttribute(glyphAttribute(threeSystemBuffers.transformIndex.id));
  assert.deepEqual(
    Array.from({ length: 4 }, (_, index) => indices.getX(start + index)),
    [1, 1, 2, 2],
  );
  const transforms = draws[0].geometry.getAttribute('_pmndrsGlyphTransforms');
  assert.equal(transforms.array[1 * 16 + 12], 2);
  assert.equal(transforms.array[2 * 16 + 12], 5);

  const initialLeftMeasurement = left.measure();
  const initialRightMeasurement = right.measure();
  const initialRightCommit = right.commitState();
  assert.ok(initialLeftMeasurement);
  assert.ok(initialRightMeasurement);

  const pendingSibling = three.createText({ font, text: 'EF' });
  group.add(pendingSibling);
  instrumented.reset();
  assert.equal(
    left.measure(),
    initialLeftMeasurement,
    'a cached paragraph measurement must not reconcile unrelated pending siblings',
  );
  assert.equal(instrumented.crossings, 0, 'a cached paragraph measurement must remain local to its retained entry');
  group.remove(pendingSibling);
  pendingSibling.dispose();
  scene.updateMatrixWorld();
  assert.equal(rootDraws(scene)[0].geometry.instanceCount, 4, 'pending sibling removal settles before no-op checks');

  instrumented.reset();
  left.set({});
  assert.equal(left.measure(), initialLeftMeasurement, 'an empty update must preserve the cached measurement');
  scene.updateMatrixWorld();
  assert.equal(instrumented.crossings, 0, 'an empty update and cached measurement must not cross into Rust');

  instrumented.reset();
  const unchangedText = left.text;
  left.text = unchangedText;
  assert.equal(left.measure(), initialLeftMeasurement, 'an unchanged plain string must preserve cached measurement');
  scene.updateMatrixWorld();
  assert.equal(instrumented.crossings, 0, 'an unchanged plain string must not cross into Rust');

  instrumented.reset();
  const unchangedCommit = left.commitState();
  left.style = { ...left.style };
  left.layout = { ...left.layout };
  left.constraints = { ...left.constraints };
  assert.equal(
    left.measure(),
    initialLeftMeasurement,
    'equivalent normalized properties must preserve cached measurement',
  );
  scene.updateMatrixWorld();
  assert.equal(instrumented.crossings, 0, 'equivalent normalized properties must not cross into Rust');
  assert.deepEqual(left.commitState(), unchangedCommit, 'a semantic no-op must preserve the committed revision');

  // Assigning `text` only marks the paragraph dirty. The frame's batch preparation sends one minimal
  // range replacement against the text the engine last prepared; publication replays no text input.
  instrumented.reset();
  left.text = 'A';
  assert.deepEqual(engineCrossings(), { read: 0, batch: 0, publish: 0 }, 'a text setter does not enter the engine');
  scene.updateMatrixWorld();
  assert.deepEqual(engineCrossings(), { read: 0, batch: 1, publish: 1 });
  assert.deepEqual(instrumented.latestPreparationTextMutations(), [{ start: 1, deleteCount: 1, insert: '' }]);
  assert.deepEqual(instrumented.latestTextMutations(), []);
  assert.equal(left.text, 'A');
  assert.deepEqual(
    right.commitState(),
    initialRightCommit,
    'settling one dirty owner preserves its clean sibling revision',
  );
  assert.equal(right.measure(), initialRightMeasurement, 'settlement preserves the clean sibling measurement identity');

  left.text = 'AB';
  scene.updateMatrixWorld();
  assert.deepEqual(instrumented.latestPreparationTextMutations(), [{ start: 1, deleteCount: 0, insert: 'B' }]);
  assert.deepEqual(instrumented.latestTextMutations(), []);
  assert.equal(left.text, 'AB');

  left.text = 'AY';
  scene.updateMatrixWorld();
  assert.deepEqual(
    instrumented.latestPreparationTextMutations(),
    [{ start: 1, deleteCount: 1, insert: 'Y' }],
    'declarative assignment sends only the range that differs from the prepared text',
  );
  assert.deepEqual(
    instrumented.latestPreparationRequestCounts(),
    {
      paragraph: 0,
      paragraphOrder: 0,
      text: 1,
      style: 0,
      constraint: 0,
      region: 0,
      exclusion: 0,
      inlineObject: 0,
    },
    'the batch preparation encodes changed text while Rust retains the current geometry',
  );
  assert.deepEqual(instrumented.latestTextMutations(), []);

  instrumented.reset();
  left.text = 'AZ';
  left.text = 'Z';
  left.text = 'AZ';
  scene.updateMatrixWorld();
  assert.deepEqual(
    engineCrossings(),
    { read: 0, batch: 1, publish: 1 },
    'three setters before one frame cost one preparation and one publication',
  );
  assert.deepEqual(
    instrumented.latestPreparationTextMutations(),
    [{ start: 1, deleteCount: 1, insert: 'Z' }],
    'values overwritten before the frame never reach the engine: only the final text is diffed against the prepared one',
  );
  assert.deepEqual(instrumented.latestTextMutations(), []);
  assert.equal(left.text, 'AZ');

  // The replacement is derived in UTF-16 units and never splits a surrogate pair.
  left.text = '🌍';
  scene.updateMatrixWorld();
  assert.deepEqual(instrumented.latestPreparationTextMutations(), [{ start: 0, deleteCount: 2, insert: '🌍' }]);
  assert.deepEqual(instrumented.latestTextMutations(), []);
  assert.equal(left.text, '🌍');
  left.text = '🌎';
  scene.updateMatrixWorld();
  assert.deepEqual(
    instrumented.latestPreparationTextMutations(),
    [{ start: 0, deleteCount: 2, insert: '🌎' }],
    'two astral scalars sharing a high surrogate are replaced whole',
  );
  assert.equal(left.text, '🌎');
  left.text = 'AB';
  scene.updateMatrixWorld();

  instrumented.reset();
  left.constraints = { width: { mode: 'exact', size: 100 } };
  left.layout = { wrap: 'word' };
  const resizedMeasurement = left.measure();
  assert.ok(resizedMeasurement, 'a pending mutation must produce its requested measurement');
  assert.notEqual(resizedMeasurement, initialLeftMeasurement);
  assert.deepEqual(
    right.measure(),
    initialRightMeasurement,
    'one requested semantic publication must populate every retained paragraph',
  );
  scene.updateMatrixWorld();
  assert.deepEqual(
    engineCrossings(),
    { read: 1, batch: 0, publish: 1 },
    'the read prepares both assignments in one crossing, the clean sibling answers from cache, and the frame only publishes',
  );

  const version = transforms.version;
  let forcedTextWorldUpdates = 0;
  const updateRightWorldMatrix = right.updateWorldMatrix.bind(right);
  right.updateWorldMatrix = (...arguments_) => {
    forcedTextWorldUpdates += 1;
    return updateRightWorldMatrix(...arguments_);
  };
  group.position.x = 11;
  scene.updateMatrixWorld();
  assert.equal(transforms.version, version + 1, 'moving a TextGroup must patch its descendant transforms');
  assert.equal(forcedTextWorldUpdates, 0, 'moving the shared root must not force each Text world matrix a second time');

  right.position.x = 7;
  scene.updateMatrixWorld();
  assert.equal(rootDraws(scene)[0], draws[0]);
  assert.equal(transforms.version, version + 2);
  assert.equal(transforms.array[2 * 16 + 12], 18);
  assert.equal(forcedTextWorldUpdates, 0, 'the normal Three traversal supplies current matrices to transform patches');

  const nestedParent = new THREE.Group();
  group.add(nestedParent);
  nestedParent.add(right);
  nestedParent.position.x = 3;
  scene.updateMatrixWorld();
  assert.equal(transforms.array[2 * 16 + 12], 21, 'nested parent motion patches only the affected transform path');
  nestedParent.visible = false;
  scene.updateMatrixWorld();
  assert.deepEqual(
    Array.from(transforms.array.subarray(2 * 16, 3 * 16)),
    Array(16).fill(0),
    'nested parent visibility suppresses instances whose draw proxy lives at the shared root',
  );
  nestedParent.visible = true;
  scene.updateMatrixWorld();
  instrumented.reset();
  const paintDraw = rootDraws(scene)[0];
  right.style = { ...right.style, color: '#00ff00' };
  scene.updateMatrixWorld();
  assert.equal(
    instrumented.latestRequestFlags & textShaperAbi.engine.frameFlags.compositingIndependent,
    textShaperAbi.engine.frameFlags.compositingIndependent,
    'the public paint assignment must retain the production independent-compositing policy',
  );
  assert.equal(instrumented.latestPlanCounts().draws, 0, 'the retained paint edit publishes no replacement draws');
  assert.equal(rootDraws(scene)[0], paintDraw, 'the renderer keeps the accepted independent-compositing draw');
  assert.deepEqual(
    instrumented.latestRequestCounts(),
    {
      paragraph: 0,
      paragraphOrder: 0,
      text: 0,
      style: 0,
      constraint: 0,
      region: 0,
      exclusion: 0,
      inlineObject: 0,
    },
    'paint-only publication replays no semantic input',
  );
  assert.deepEqual(
    instrumented.latestPreparationRequestCounts(),
    {
      paragraph: 0,
      paragraphOrder: 0,
      text: 0,
      style: 1,
      constraint: 0,
      region: 0,
      exclusion: 0,
      inlineObject: 0,
    },
    'the frame prepares the paint assignment as one style record without resending geometry',
  );
  assert.deepEqual(engineCrossings(), { read: 0, batch: 1, publish: 1 });

  instrumented.reset();
  right.style = { ...right.style, fontSize: 20 };
  scene.updateMatrixWorld();
  // Captured before the read below, which produces the summary nobody had asked this revision for.
  const fontSizeSetterRequest = instrumented.latestPreparationRequestCounts();
  assert.deepEqual(engineCrossings(), { read: 0, batch: 1, publish: 1 });
  assert.equal(right.glyphs().glyphFontSizes[0], 20);
  assert.deepEqual(
    instrumented.latestRequestCounts(),
    {
      paragraph: 0,
      paragraphOrder: 0,
      text: 0,
      style: 0,
      constraint: 0,
      region: 0,
      exclusion: 0,
      inlineObject: 0,
    },
    'font-size publication replays no semantic input',
  );
  assert.deepEqual(
    fontSizeSetterRequest,
    {
      paragraph: 0,
      paragraphOrder: 0,
      text: 0,
      style: 1,
      constraint: 0,
      region: 0,
      exclusion: 0,
      inlineObject: 0,
    },
    'Rust derives shaping and layout invalidation from the one style record the frame prepares',
  );

  const mutableWidth = { mode: 'exact', size: 120 };
  right.constraints = { ...right.constraints, width: mutableWidth };
  const widerMeasurement = right.measure();
  scene.updateMatrixWorld();
  mutableWidth.size = 60;
  instrumented.reset();
  right.constraints = { ...right.constraints, width: mutableWidth };
  const narrowerMeasurement = right.measure();
  scene.updateMatrixWorld();
  assert.notEqual(
    narrowerMeasurement.width,
    widerMeasurement.width,
    'reassigning a full field after mutating nested caller input must publish the new owned snapshot',
  );
  assert.deepEqual(
    instrumented.latestRequestCounts(),
    {
      paragraph: 0,
      paragraphOrder: 0,
      text: 0,
      style: 0,
      constraint: 0,
      region: 0,
      exclusion: 0,
      inlineObject: 0,
    },
    'a nested constraint publication replays no geometry',
  );
  assert.deepEqual(
    instrumented.latestMeasurementRequestCounts(),
    {
      paragraph: 0,
      paragraphOrder: 0,
      text: 0,
      style: 0,
      constraint: 1,
      region: 2,
      exclusion: 0,
      inlineObject: 0,
    },
    'the read prepares the nested constraint snapshot taken at assignment',
  );
  assert.deepEqual(engineCrossings(), { read: 1, batch: 0, publish: 1 });

  mutableWidth.size = 300;
  assert.throws(() => right.set({ constraints: { width: { mode: 'exact', size: NaN } } }), {
    name: 'GlyphInputError',
    code: 'invalid-input',
    path: ['constraints'],
  });
  instrumented.reset();
  right.text = 'DC';
  right.style = { ...right.style, fontSize: 21 };
  assert.deepEqual(engineCrossings(), { read: 0, batch: 0, publish: 0 });
  const retainedColumns = right.glyphs();
  assert.deepEqual(engineCrossings(), { read: 1, batch: 0, publish: 0 }, 'one read prepares both assignments');
  assert.deepEqual(
    instrumented.latestMeasurementRequestCounts(),
    {
      paragraph: 0,
      paragraphOrder: 0,
      text: 1,
      style: 1,
      constraint: 0,
      region: 0,
      exclusion: 0,
      inlineObject: 0,
    },
    'text retains the owned width snapshot and metrics reflow uses retained column regions',
  );
  const coldRoot = await createThreeTestHandle(t);
  const coldColumns = coldRoot.createText({
    font,
    text: 'DC',
    style: right.style,
    layout: right.layout,
    constraints: { width: { mode: 'exact', size: 60 }, height: { mode: 'exact', size: 100 } },
  });
  try {
    const coldInspection = coldColumns.glyphs();
    for (const field of ['glyphIds', 'clusters', 'x', 'y', 'glyphAdvances', 'lineGlyphStarts', 'lineGlyphCounts']) {
      assert.deepEqual(
        retainedColumns[field],
        coldInspection[field],
        `${field} retains cold geometry after measured SETs`,
      );
    }
    scene.updateMatrixWorld(true);
    assertCommitted(group, 'publication adopts the omitted-geometry preparations');
  } finally {
    coldColumns.dispose();
  }

  instrumented.reset();
  left.text = 'ABC';
  const replacedMeasurement = left.measure();
  assert.equal(replacedMeasurement?.glyphCount, 3);
  scene.updateMatrixWorld();
  assert.deepEqual(
    engineCrossings(),
    // The read prepares; reading its glyph count positions that preparation through one more read.
    { read: 2, batch: 0, publish: 1 },
    'the read owns the only preparation crossing and the render traversal publishes that preparation once',
  );
  const replacedDraws = rootDraws(scene);
  assert.equal(replacedDraws.length, 1);
  assert.equal(replacedDraws[0].geometry.instanceCount, 5, 'the published command buffer must include the new glyph');

  const rightStableIdsBeforeCopy = Array.from(right.glyphs().glyphStableIds);
  const rightLocalMatricesBeforeCopy = right.measureGlyphs()?.map((measurement) => measurement.originalMatrix.clone());
  const [leftDetached] = left.split();
  group.add(leftDetached);
  const moved = new THREE.Matrix4();
  leftDetached.getMatrixAt(0, moved);
  moved.elements[12] += 17;
  leftDetached.setMatrixAt(0, moved);
  scene.updateMatrixWorld(true);
  assert.deepEqual(
    Array.from(right.glyphs().glyphStableIds),
    rightStableIdsBeforeCopy,
    'the copied publication cannot replace or re-key a sibling paragraph',
  );
  assert.ok(
    right
      .measureGlyphs()
      ?.every((measurement, index) => measurement.originalMatrix.equals(rightLocalMatricesBeforeCopy?.[index])),
    'detached instance transforms cannot alias the sibling Text transform',
  );
  assert.equal(
    rootDraws(scene)[0],
    replacedDraws[0],
    'the live TextGroup draw remains installed after a detached copy',
  );
  leftDetached.dispose();

  group.dispose();
  left.dispose();
  right.dispose();
  font.dispose();
});

function instrumentNextGlyphEngine() {
  const abi = textShaperAbi;
  const originalInstantiate = WebAssembly.instantiate;
  let crossings = 0;
  let measureCrossings = 0;
  let prepareBatchCrossings = 0;
  let arenaQueries = 0;
  let latestRequest;
  let latestMeasurementRequest;
  // The request of the latest preparation by either route: one read, or the last root of a frame's batch.
  let latestPreparationRequest;
  let latestUpdateFlags = 0;
  let latestUpdateGeneration = 0;
  let latestSemanticByteLength = 0;
  let latestSemanticRecordCount = 0;
  let latestSemanticParagraphCount = 0;
  let latestPlanCounts;
  let borrowedGlyphRangeCalls = 0;
  let borrowedLayoutCalls = 0;
  let borrowedGlyphRangeCounts = [];
  let latestBorrowedLayout;
  let rawBorrowGlyphs;
  let latestBatchCount = 0;
  let latestBatchRootIds = [];
  WebAssembly.instantiate = async (source, imports) => {
    const instance = await originalInstantiate(source, imports);
    const exports = { ...instance.exports };
    const update = exports[abi.functions.textUpdate];
    assert.equal(typeof update, 'function', 'instrumented shaper must export text_update');
    const captureResult = (resultPointer) => {
      const result = abi.layouts.engineResult;
      const semantic = abi.layouts.engineSemanticView;
      const memory = new DataView(exports.memory.buffer);
      latestUpdateFlags = memory.getUint32(resultPointer + result.flags, true);
      latestUpdateGeneration = memory.getUint32(resultPointer + result.publicationGeneration, true);
      latestSemanticRecordCount = memory.getUint32(resultPointer + result.semanticViewCount, true);
      latestSemanticByteLength = latestSemanticRecordCount * semantic.size;
      latestSemanticParagraphCount = 0;
      latestPlanCounts = {
        buffers: memory.getUint32(resultPointer + result.bufferCount, true),
        draws: memory.getUint32(resultPointer + result.drawCount, true),
        patches: memory.getUint32(resultPointer + result.patchCount, true),
        primitives: memory.getUint32(resultPointer + result.primitiveCount, true),
        resources: memory.getUint32(resultPointer + result.resourceCount, true),
        retirements: memory.getUint32(resultPointer + result.retirementCount, true),
      };
      const semanticOffset = memory.getUint32(resultPointer + result.semanticViewsOffset, true);
      for (let index = 0; index < latestSemanticRecordCount; index += 1) {
        const record = resultPointer + semanticOffset + index * semantic.size;
        const kind = memory.getUint16(record + semantic.kind, true);
        if (kind === abi.engine.semanticKinds.paragraphMeasurement) latestSemanticParagraphCount += 1;
      }
    };
    exports[abi.functions.textUpdate] = (...arguments_) => {
      crossings += 1;
      latestBatchCount = 1;
      const [, pointer, length] = arguments_;
      latestRequest = new Uint8Array(exports.memory.buffer, pointer, length).slice();
      const resultPointer = update(...arguments_);
      if (resultPointer !== 0) captureResult(resultPointer);
      return resultPointer;
    };
    const updateBatch = exports[abi.functions.textUpdateBatch];
    const requestPointer = exports[abi.functions.requestPointer];
    assert.equal(typeof updateBatch, 'function', 'instrumented shaper must export text_update_batch');
    assert.equal(typeof requestPointer, 'function', 'instrumented shaper must export request_ptr');
    for (const name of [abi.functions.requestPointer, abi.functions.requestCapacity]) {
      const query = exports[name];
      exports[name] = (...arguments_) => {
        arenaQueries += 1;
        return query(...arguments_);
      };
    }
    exports[abi.functions.textUpdateBatch] = (pointer, count) => {
      crossings += 1;
      latestBatchCount = count;
      latestBatchRootIds = [];
      const entry = abi.layouts.engineUpdateBatchEntry;
      const before = new DataView(exports.memory.buffer, pointer, count * entry.size);
      for (let index = 0; index < count; index += 1) {
        const offset = index * entry.size;
        const rootId = before.getUint32(offset + entry.rootId, true);
        latestBatchRootIds.push(rootId);
        const length = before.getUint32(offset + entry.requestLength, true);
        const request = requestPointer(rootId);
        latestRequest = new Uint8Array(exports.memory.buffer, request, length).slice();
      }
      const status = updateBatch(pointer, count);
      const results = new DataView(exports.memory.buffer, pointer, count * entry.size);
      for (let index = 0; index < count; index += 1) {
        const resultPointer = results.getUint32(index * entry.size + entry.resultPointer, true);
        if (resultPointer === 0) continue;
        captureResult(resultPointer);
      }
      return status;
    };
    const prepareBatch = exports[abi.functions.prepareBatch];
    assert.equal(typeof prepareBatch, 'function', 'instrumented shaper must export prepare_batch');
    exports[abi.functions.prepareBatch] = (pointer, count) => {
      prepareBatchCrossings += 1;
      const entry = abi.layouts.engineUpdateBatchEntry;
      const entries = new DataView(exports.memory.buffer, pointer, count * entry.size);
      for (let index = 0; index < count; index += 1) {
        const offset = index * entry.size;
        const rootId = entries.getUint32(offset + entry.rootId, true);
        const length = entries.getUint32(offset + entry.requestLength, true);
        latestPreparationRequest = new Uint8Array(exports.memory.buffer, requestPointer(rootId), length).slice();
      }
      return prepareBatch(pointer, count);
    };
    const measure = exports[abi.functions.measureParagraph];
    if (typeof measure === 'function') {
      exports[abi.functions.measureParagraph] = (...arguments_) => {
        measureCrossings += 1;
        const [, pointer, length] = arguments_;
        latestMeasurementRequest = new Uint8Array(exports.memory.buffer, pointer, length).slice();
        latestPreparationRequest = latestMeasurementRequest;
        const resultPointer = measure(...arguments_);
        if (resultPointer !== 0) captureResult(resultPointer);
        return resultPointer;
      };
    }
    const borrowLayout = exports[abi.functions.borrowParagraphLayout];
    exports[abi.functions.borrowParagraphLayout] = (...arguments_) => {
      borrowedLayoutCalls += 1;
      const pointer = borrowLayout(...arguments_);
      if (pointer !== 0) {
        const layout = abi.layouts.borrowedLayoutDescriptor;
        const view = new DataView(exports.memory.buffer, pointer, layout.size);
        latestBorrowedLayout = {
          generation: view.getUint32(layout.generation, true),
          rootId: view.getUint32(layout.rootId, true),
          paragraphId: view.getUint32(layout.paragraphId, true),
          glyphCount: view.getUint32(layout.glyphCount, true),
        };
      }
      return pointer;
    };
    const borrowGlyphs = exports[abi.functions.borrowParagraphGlyphs];
    rawBorrowGlyphs = borrowGlyphs;
    exports[abi.functions.borrowParagraphGlyphs] = (...arguments_) => {
      borrowedGlyphRangeCalls += 1;
      borrowedGlyphRangeCounts.push(arguments_[4]);
      return borrowGlyphs(...arguments_);
    };
    return { exports };
  };
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    WebAssembly.instantiate = originalInstantiate;
  };
  return {
    restoreInstantiate: restore,
    get crossings() {
      return crossings;
    },
    get measureCrossings() {
      return measureCrossings;
    },
    /** Calls to `prepare_batch`: one per frame or `glyph.prepare()` that found a dirty paragraph. */
    get prepareBatchCrossings() {
      return prepareBatchCrossings;
    },
    get arenaQueries() {
      return arenaQueries;
    },
    get latestUpdateFlags() {
      return latestUpdateFlags;
    },
    get latestUpdateGeneration() {
      return latestUpdateGeneration;
    },
    get latestRequestFlags() {
      assert.ok(latestRequest, 'a text update request must have been captured');
      const request = abi.layouts.engineUpdateRequest;
      return new DataView(latestRequest.buffer, latestRequest.byteOffset, latestRequest.byteLength).getUint32(
        request.flags,
        true,
      );
    },
    get latestRequestSemanticViewMask() {
      assert.ok(latestRequest, 'a text update request must have been captured');
      const request = abi.layouts.engineUpdateRequest;
      return new DataView(latestRequest.buffer, latestRequest.byteOffset, latestRequest.byteLength).getUint32(
        request.semanticViewMask,
        true,
      );
    },
    get latestMeasurementRequestSemanticViewMask() {
      assert.ok(latestMeasurementRequest, 'a paragraph measurement request must have been captured');
      const request = abi.layouts.engineUpdateRequest;
      return new DataView(
        latestMeasurementRequest.buffer,
        latestMeasurementRequest.byteOffset,
        latestMeasurementRequest.byteLength,
      ).getUint32(request.semanticViewMask, true);
    },
    /** The semantic view mask of the latest preparation request, from a read or from a frame's batch. */
    get latestPreparationRequestSemanticViewMask() {
      assert.ok(latestPreparationRequest, 'a paragraph preparation request must have been captured');
      const request = abi.layouts.engineUpdateRequest;
      return new DataView(
        latestPreparationRequest.buffer,
        latestPreparationRequest.byteOffset,
        latestPreparationRequest.byteLength,
      ).getUint32(request.semanticViewMask, true);
    },
    get latestSemanticByteLength() {
      return latestSemanticByteLength;
    },
    get latestSemanticRecordCount() {
      return latestSemanticRecordCount;
    },
    get latestSemanticParagraphCount() {
      return latestSemanticParagraphCount;
    },
    get borrowedGlyphRangeCalls() {
      return borrowedGlyphRangeCalls;
    },
    get borrowedLayoutCalls() {
      return borrowedLayoutCalls;
    },
    get borrowedGlyphRangeCounts() {
      return [...borrowedGlyphRangeCounts];
    },
    get latestBorrowedLayout() {
      assert.ok(latestBorrowedLayout, 'a borrowed layout descriptor must have been captured');
      return { ...latestBorrowedLayout };
    },
    rawBorrowGlyphs(rootId, paragraphId, generation, start, count) {
      assert.equal(typeof rawBorrowGlyphs, 'function');
      return rawBorrowGlyphs(rootId, paragraphId, generation, start, count);
    },
    get latestBatchCount() {
      return latestBatchCount;
    },
    get latestBatchRootIds() {
      return [...latestBatchRootIds];
    },
    latestPlanCounts() {
      assert.ok(latestPlanCounts, 'a render-plan result must have been captured');
      return { ...latestPlanCounts };
    },
    get latestAcknowledgedGeneration() {
      assert.ok(latestRequest, 'a text update request must have been captured');
      const request = abi.layouts.engineUpdateRequest;
      return new DataView(latestRequest.buffer, latestRequest.byteOffset, latestRequest.byteLength).getUint32(
        request.acknowledgedPublicationGeneration,
        true,
      );
    },
    latestRequestCounts() {
      assert.ok(latestRequest, 'a text update request must have been captured');
      const request = abi.layouts.engineUpdateRequest;
      const view = new DataView(latestRequest.buffer, latestRequest.byteOffset, latestRequest.byteLength);
      return {
        paragraph: view.getUint32(request.paragraphMutationCount, true),
        paragraphOrder: view.getUint32(request.paragraphOrderMutationCount, true),
        text: view.getUint32(request.textMutationCount, true),
        style: view.getUint32(request.styleMutationCount, true),
        constraint: view.getUint32(request.constraintCount, true),
        region: view.getUint32(request.regionCount, true),
        exclusion: view.getUint32(request.exclusionCount, true),
        inlineObject: view.getUint32(request.inlineObjectCount, true),
      };
    },
    latestMeasurementRequestCounts() {
      assert.ok(latestMeasurementRequest, 'a paragraph measurement request must have been captured');
      const request = abi.layouts.engineUpdateRequest;
      const view = new DataView(
        latestMeasurementRequest.buffer,
        latestMeasurementRequest.byteOffset,
        latestMeasurementRequest.byteLength,
      );
      return {
        paragraph: view.getUint32(request.paragraphMutationCount, true),
        paragraphOrder: view.getUint32(request.paragraphOrderMutationCount, true),
        text: view.getUint32(request.textMutationCount, true),
        style: view.getUint32(request.styleMutationCount, true),
        constraint: view.getUint32(request.constraintCount, true),
        region: view.getUint32(request.regionCount, true),
        exclusion: view.getUint32(request.exclusionCount, true),
        inlineObject: view.getUint32(request.inlineObjectCount, true),
      };
    },
    /** Record counts of the latest preparation request, from a read or from a frame's batch. */
    latestPreparationRequestCounts() {
      assert.ok(latestPreparationRequest, 'a paragraph preparation request must have been captured');
      const request = abi.layouts.engineUpdateRequest;
      const view = new DataView(
        latestPreparationRequest.buffer,
        latestPreparationRequest.byteOffset,
        latestPreparationRequest.byteLength,
      );
      return {
        paragraph: view.getUint32(request.paragraphMutationCount, true),
        paragraphOrder: view.getUint32(request.paragraphOrderMutationCount, true),
        text: view.getUint32(request.textMutationCount, true),
        style: view.getUint32(request.styleMutationCount, true),
        constraint: view.getUint32(request.constraintCount, true),
        region: view.getUint32(request.regionCount, true),
        exclusion: view.getUint32(request.exclusionCount, true),
        inlineObject: view.getUint32(request.inlineObjectCount, true),
      };
    },
    reset() {
      crossings = 0;
      measureCrossings = 0;
      prepareBatchCrossings = 0;
      arenaQueries = 0;
      borrowedGlyphRangeCalls = 0;
      borrowedLayoutCalls = 0;
      borrowedGlyphRangeCounts = [];
      latestBatchRootIds = [];
      latestMeasurementRequest = undefined;
      latestPreparationRequest = undefined;
    },
    latestParagraphMutations() {
      assert.ok(latestRequest, 'a text update request must have been captured');
      const request = abi.layouts.engineUpdateRequest;
      const mutation = abi.layouts.engineParagraphMutation;
      const view = new DataView(latestRequest.buffer, latestRequest.byteOffset, latestRequest.byteLength);
      const offset = view.getUint32(request.paragraphMutationsOffset, true);
      const count = view.getUint32(request.paragraphMutationCount, true);
      return Array.from({ length: count }, (_recordValue, index) => {
        const record = offset + index * mutation.size;
        return {
          opcode: view.getUint8(record + mutation.opcode),
          flags: view.getUint8(record + mutation.flags),
          reserved0: view.getUint16(record + mutation.reserved0, true),
          paragraphId: view.getUint32(record + mutation.paragraphId, true),
          order: view.getUint32(record + mutation.order, true),
        };
      });
    },
    latestParagraphOrderMutations() {
      assert.ok(latestRequest, 'a text update request must have been captured');
      const request = abi.layouts.engineUpdateRequest;
      const mutation = abi.layouts.engineParagraphOrderMutation;
      const view = new DataView(latestRequest.buffer, latestRequest.byteOffset, latestRequest.byteLength);
      const offset = view.getUint32(request.paragraphOrderMutationsOffset, true);
      const count = view.getUint32(request.paragraphOrderMutationCount, true);
      return Array.from({ length: count }, (_recordValue, index) => {
        const record = offset + index * mutation.size;
        return {
          paragraphId: view.getUint32(record + mutation.paragraphId, true),
          orderScope: view.getUint32(record + mutation.orderScope, true),
          orderRank: view.getFloat64(record + mutation.orderRank, true),
        };
      });
    },
    latestMeasurementParagraphOrderMutations() {
      assert.ok(latestMeasurementRequest, 'a paragraph measurement request must have been captured');
      const request = abi.layouts.engineUpdateRequest;
      const mutation = abi.layouts.engineParagraphOrderMutation;
      const view = new DataView(
        latestMeasurementRequest.buffer,
        latestMeasurementRequest.byteOffset,
        latestMeasurementRequest.byteLength,
      );
      const offset = view.getUint32(request.paragraphOrderMutationsOffset, true);
      const count = view.getUint32(request.paragraphOrderMutationCount, true);
      return Array.from({ length: count }, (_recordValue, index) => {
        const record = offset + index * mutation.size;
        return {
          paragraphId: view.getUint32(record + mutation.paragraphId, true),
          orderScope: view.getUint32(record + mutation.orderScope, true),
          orderRank: view.getFloat64(record + mutation.orderRank, true),
        };
      });
    },
    latestConstraints() {
      assert.ok(latestRequest, 'a text update request must have been captured');
      const request = abi.layouts.engineUpdateRequest;
      const constraint = abi.layouts.engineConstraint;
      const view = new DataView(latestRequest.buffer, latestRequest.byteOffset, latestRequest.byteLength);
      const offset = view.getUint32(request.constraintsOffset, true);
      const count = view.getUint32(request.constraintCount, true);
      return Array.from({ length: count }, (_recordValue, index) => {
        const record = offset + index * constraint.size;
        return {
          paragraphId: view.getUint32(record + constraint.paragraphId, true),
          flowThreadId: view.getUint32(record + constraint.flowThreadId, true),
          regionStart: view.getUint32(record + constraint.regionStart, true),
          regionCount: view.getUint16(record + constraint.regionCount, true),
          resumeRegion: view.getUint16(record + constraint.resumeRegion, true),
        };
      });
    },
    latestRegions() {
      assert.ok(latestRequest, 'a text update request must have been captured');
      const request = abi.layouts.engineUpdateRequest;
      const region = abi.layouts.engineRegion;
      const view = new DataView(latestRequest.buffer, latestRequest.byteOffset, latestRequest.byteLength);
      const offset = view.getUint32(request.regionsOffset, true);
      const count = view.getUint32(request.regionCount, true);
      return Array.from({ length: count }, (_recordValue, index) => {
        const record = offset + index * region.size;
        return {
          id: view.getUint32(record + region.id, true),
          transformIndex: view.getUint32(record + region.transformIndex, true),
        };
      });
    },
    latestTextMutations() {
      assert.ok(latestRequest, 'a text update request must have been captured');
      const request = abi.layouts.engineUpdateRequest;
      const mutation = abi.layouts.engineTextMutation;
      const view = new DataView(latestRequest.buffer, latestRequest.byteOffset, latestRequest.byteLength);
      const offset = view.getUint32(request.textMutationsOffset, true);
      const count = view.getUint32(request.textMutationCount, true);
      return Array.from({ length: count }, (_recordValue, index) => {
        const record = offset + index * mutation.size;
        const insertOffset = view.getUint32(record + mutation.insertOffset, true);
        const insertCount = view.getUint32(record + mutation.insertCount, true);
        const insert = String.fromCharCode(
          ...Array.from({ length: insertCount }, (_unitValue, unit) => view.getUint16(insertOffset + unit * 2, true)),
        );
        return {
          start: view.getUint32(record + mutation.textStart, true),
          deleteCount: view.getUint32(record + mutation.deleteCount, true),
          insert,
        };
      });
    },
    /** Paragraph ids of the text records of the latest preparation request, in wire order. */
    latestPreparationTextMutationParagraphIds() {
      assert.ok(latestPreparationRequest, 'a paragraph preparation request must have been captured');
      const request = abi.layouts.engineUpdateRequest;
      const mutation = abi.layouts.engineTextMutation;
      const view = new DataView(
        latestPreparationRequest.buffer,
        latestPreparationRequest.byteOffset,
        latestPreparationRequest.byteLength,
      );
      const offset = view.getUint32(request.textMutationsOffset, true);
      const count = view.getUint32(request.textMutationCount, true);
      return Array.from({ length: count }, (_recordValue, index) =>
        view.getUint32(offset + index * mutation.size + mutation.paragraphId, true),
      );
    },
    latestPreparationTextMutations() {
      assert.ok(latestPreparationRequest, 'a paragraph preparation request must have been captured');
      const request = abi.layouts.engineUpdateRequest;
      const mutation = abi.layouts.engineTextMutation;
      const view = new DataView(
        latestPreparationRequest.buffer,
        latestPreparationRequest.byteOffset,
        latestPreparationRequest.byteLength,
      );
      const offset = view.getUint32(request.textMutationsOffset, true);
      const count = view.getUint32(request.textMutationCount, true);
      return Array.from({ length: count }, (_recordValue, index) => {
        const record = offset + index * mutation.size;
        const insertOffset = view.getUint32(record + mutation.insertOffset, true);
        const insertCount = view.getUint32(record + mutation.insertCount, true);
        const insert = String.fromCharCode(
          ...Array.from({ length: insertCount }, (_unitValue, unit) => view.getUint16(insertOffset + unit * 2, true)),
        );
        return {
          start: view.getUint32(record + mutation.textStart, true),
          deleteCount: view.getUint32(record + mutation.deleteCount, true),
          insert,
        };
      });
    },
  };
}

test('Text.measure answers attached first-frame state without traversing matrices or realizing draws', async (t) => {
  const three = await createThreeTestHandle(t);
  const fontDomain = createThreeFontDomain();
  const font = await fontDomain.loadFont({ baked: dataUrl(await readFile(fontUrl)) }, bitmap({ strikes: [16] }));
  const scene = new THREE.Scene();
  const group = three.createTextGroup();
  const first = three.createText({
    font,
    text: 'measure me before the frame',
    constraints: { width: { mode: 'exact', size: 180 } },
  });
  const second = three.createText({ font, text: 'and me too' });
  first.position.set(12, 34, 0);
  second.position.set(56, 78, 0);

  assert.ok(first.measure().glyphCount > 0, 'detached Text measurement needs no matrix or render attachment');
  assert.deepEqual(first.commitState(), { status: 'unbound' });
  group.add(first, second);
  scene.add(group);
  const matricesBefore = [first, second, group, scene].map((object) => Array.from(object.matrix.elements));
  instrumentedGlyph.reset();

  const firstMeasurement = first.measure();
  const secondMeasurement = second.measure();
  assert.ok(firstMeasurement.lineCount > 0);
  assert.ok(secondMeasurement.glyphCount > 0);
  assert.ok(firstMeasurement.inkBounds, 'read-first measurement includes authoritative positioned ink');
  assert.equal(instrumentedGlyph.crossings, 0, 'measurement must not publish a full engine frame');
  assert.equal(
    instrumentedGlyph.measureCrossings,
    2,
    'attachment leaves the detached read current, so only the unread sibling is prepared by its first read; reading its glyph info positions it',
  );
  assert.equal(instrumentedGlyph.prepareBatchCrossings, 0, 'reads prepare one paragraph each, never a batch');
  assert.equal(group.gpuBytes, 0, 'measurement must not realize renderer buffers');
  assert.equal(group.children.length, 2, 'measurement must not add renderer draw objects');
  for (const [index, object] of [first, second, group, scene].entries()) {
    assert.deepEqual(object.matrix.elements, matricesBefore[index], 'measurement must not update local matrices');
  }
  assert.deepEqual(first.commitState(), { status: 'pending' });
  assert.deepEqual(second.commitState(), { status: 'pending' });

  scene.updateMatrixWorld(true);
  assertCommitted(group);
  assert.equal(instrumentedGlyph.crossings, 1, 'the first traversal publishes exactly one full frame');
  assert.equal(
    instrumentedGlyph.latestUpdateFlags & textShaperAbi.engine.resultFlags.checkpoint,
    textShaperAbi.engine.resultFlags.checkpoint,
    "the planner's first render plan is necessarily its initial checkpoint",
  );
  assert.deepEqual(
    [instrumentedGlyph.measureCrossings, instrumentedGlyph.prepareBatchCrossings],
    [2, 1],
    'the frame restates both paragraphs in one batch crossing and no read crossing',
  );
  assert.deepEqual(
    instrumentedGlyph.latestPreparationRequestCounts(),
    {
      paragraph: 0,
      paragraphOrder: 0,
      text: 0,
      style: 2,
      constraint: 0,
      region: 0,
      exclusion: 0,
      inlineObject: 0,
    },
    'attachment updates presentation without replaying already prepared text, geometry, or lifecycle',
  );
  assert.deepEqual(first.measure(), firstMeasurement, 'the requested summary remains current through publication');
  assert.deepEqual(second.measure(), secondMeasurement, 'the sibling summary remains current through publication');
  assert.equal(
    instrumentedGlyph.measureCrossings,
    2,
    'the batch returns the summaries their callers had read, so reading them again costs no crossing',
  );
  assert.equal(first.commitState().status, 'committed');
  assert.equal(second.commitState().status, 'committed');
  assert.equal(first.boundingBox.isEmpty(), false, 'the first positioned publication must install ink bounds');
  assert.ok(first.boundingBox.max.x > first.boundingBox.min.x);
  assert.ok(first.boundingBox.max.y > first.boundingBox.min.y);
  assert.equal(
    instrumentedGlyph.measureCrossings,
    2,
    'the bounds read answers from the summary the first read produced',
  );

  group.dispose();
  first.dispose();
  second.dispose();
  font.dispose();
  fontDomain.dispose();
});

test('Text.readGlyphs demand-reads scalar records only inside one synchronous borrow', async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await loadFont({ baked: { bytes: await readFile(fontUrl) } }, bitmap({ strikes: [16] }));
  const label = three.createText({ font, text: 'Borrowed glyph records wrap across two lines' });
  label.constraints = { width: { mode: 'exact', size: 140 } };
  const preparedSemanticRecords = instrumentedGlyph.latestSemanticRecordCount;
  instrumentedGlyph.reset();
  let escaped;
  let glyphCount = 0;
  const selected = [];
  const answer = Object.freeze({ answer: 42 });
  const returned = label.readGlyphs((layout) => {
    escaped = layout;
    glyphCount = layout.glyphCount;
    for (const index of [0, glyphCount - 1]) {
      const glyphRecord = layout.glyphAt(index);
      assert.equal(Object.isFrozen(glyphRecord), true);
      selected.push([index, glyphRecord]);
    }
    assert.throws(() => label.set({ text: 'reentrant mutation' }), /cannot be reentered/);
    assert.throws(() => label.measure(), /cannot be reentered/);
    assert.throws(() => glyph.shape(), /cannot be reentered/);
    return answer;
  });

  assert.equal(returned, answer, 'the callback result retains its identity');
  assert.equal(instrumentedGlyph.measureCrossings, 1, 'borrow setup materializes the missing summary once');
  assert.equal(instrumentedGlyph.crossings, 0, 'borrow setup does not publish');
  assert.ok(
    instrumentedGlyph.latestSemanticRecordCount > preparedSemanticRecords,
    'the first borrow materializes the missing sidecar before exposing scalar records',
  );
  assert.equal(instrumentedGlyph.borrowedGlyphRangeCalls, 2, 'only explicitly selected glyphs cross the Wasm ABI');
  assert.deepEqual(instrumentedGlyph.borrowedGlyphRangeCounts, [1, 1]);
  const owned = label.glyphs();
  assert.equal(
    instrumentedGlyph.borrowedGlyphRangeCalls,
    2 + Math.ceil(glyphCount / textShaperAbi.engine.borrowedGlyphCapacity),
  );
  assert.equal(glyphCount, owned.glyphCount);
  for (const [index, glyphRecord] of selected) {
    assert.equal(glyphRecord.stableId, owned.glyphStableIds[index]);
    assert.equal(glyphRecord.fontHandle, owned.fontHandles[owned.glyphFontSlots[index]]);
    assert.equal(glyphRecord.glyphId, owned.glyphIds[index]);
    assert.equal(glyphRecord.cluster, owned.clusters[index]);
    assert.equal(glyphRecord.bidiLevel, owned.glyphBidiLevels[index]);
    assert.equal(glyphRecord.fontSize, owned.glyphFontSizes[index]);
    assert.equal(glyphRecord.x, owned.x[index]);
    assert.equal(glyphRecord.y, owned.y[index]);
    assert.equal(glyphRecord.advance, owned.glyphAdvances[index]);
    assert.equal(glyphRecord.inkX, owned.glyphInkX[index]);
    assert.equal(glyphRecord.inkY, owned.glyphInkY[index]);
    assert.equal(glyphRecord.inkWidth, owned.glyphInkWidths[index]);
    assert.equal(glyphRecord.inkHeight, owned.glyphInkHeights[index]);
    assert.equal(glyphRecord.flags, owned.glyphFlags[index]);
  }
  assert.equal(label.text, 'Borrowed glyph records wrap across two lines');
  assert.throws(() => escaped.glyphCount, /expired/);
  assert.throws(() => escaped.glyphAt(0), /expired/);
  label.readGlyphs((layout) => {
    assert.notEqual(layout, escaped);
    assert.throws(() => escaped.glyphCount, /expired/, 'a later borrow does not revive an earlier view');
    assert.throws(() => escaped.glyphAt(0), /expired/);
    return layout.glyphCount;
  });

  let thrownView;
  assert.throws(
    () =>
      label.readGlyphs((layout) => {
        thrownView = layout;
        throw new Error('borrow callback failed');
      }),
    /borrow callback failed/,
  );
  assert.throws(() => thrownView.glyphCount, /expired/);
  assert.throws(() => label.readGlyphs(async () => 42), /must answer synchronously/);
  label.text = 'mutation succeeds after borrow release';
  assert.equal(label.measure().glyphCount, 38);

  label.dispose();
  font.dispose();
});

test('Text.readGlyphs prepares an edit once and later borrows reuse it without a promotion pass', async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await loadFont({ baked: { bytes: await readFile(fontUrl) } }, bitmap({ strikes: [16] }));
  const scene = new THREE.Scene();
  const group = three.createTextGroup();
  const label = three.createText({ font, text: 'Committed glyph records' });
  group.add(label);
  scene.add(group);
  scene.updateMatrixWorld(true);
  glyph.shape();

  instrumentedGlyph.reset();
  const firstGlyphId = label.readGlyphs((layout) => layout.glyphAt(0).glyphId);
  const secondGlyphId = label.readGlyphs((layout) => layout.glyphAt(0).glyphId);
  assert.equal(firstGlyphId, secondGlyphId);
  assert.equal(
    instrumentedGlyph.measureCrossings,
    1,
    'the first borrow materializes a summary that unchanged borrows reuse',
  );
  assert.equal(instrumentedGlyph.borrowedGlyphRangeCalls, 2, 'each selected scalar is read from the prepared arena');

  instrumentedGlyph.reset();
  assert.equal(
    label.readGlyphs((layout) => layout.glyphAt(0).glyphId),
    firstGlyphId,
  );
  assert.equal(instrumentedGlyph.measureCrossings, 0, 'unchanged borrows reuse the already materialized summary');
  assert.equal(instrumentedGlyph.borrowedGlyphRangeCalls, 1);

  instrumentedGlyph.reset();
  label.text = 'Dirty';
  assert.equal(instrumentedGlyph.measureCrossings, 0, 'the setter only marks the paragraph dirty');
  assert.equal(
    label.readGlyphs((layout) => layout.glyphCount),
    5,
  );
  assert.equal(instrumentedGlyph.measureCrossings, 1, 'the first borrow after an edit prepares the revision once');
  assert.equal(
    label.readGlyphs((layout) => layout.glyphCount),
    5,
  );
  assert.equal(instrumentedGlyph.measureCrossings, 1, 'the second unchanged borrow still does not prepare');
  assert.equal(
    label.readGlyphs((layout) => layout.glyphCount),
    5,
  );
  assert.equal(instrumentedGlyph.measureCrossings, 1, 'all unchanged reads consume one read-owned revision');

  const measurement = label.measure();
  assert.equal(measurement.x, undefined, 'measure does not expose the canonical inspection columns');
  assert.equal(measurement.glyphIds, undefined, 'measure cannot mutate the private glyph cache');
  assert.equal(instrumentedGlyph.measureCrossings, 1, 'measure reuses the summary the borrow produced');
  scene.updateMatrixWorld(true);
  assert.deepEqual(
    [instrumentedGlyph.prepareBatchCrossings, instrumentedGlyph.crossings],
    [0, 1],
    'the frame publishes the revision the borrow prepared without preparing it again',
  );
  assert.equal(label.commitState().status, 'committed');

  label.renderOrder = 7;
  instrumentedGlyph.reset();
  assert.equal(
    label.readGlyphs((layout) => layout.glyphCount),
    5,
  );
  assert.equal(instrumentedGlyph.measureCrossings, 0, 'order-only changes preserve positioned glyph columns');

  group.dispose();
  label.dispose();
  font.dispose();
});

test('Text.readGlyphs promotes actual dense demand before the next callback and invalidates on successful edits', async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await loadFont({ baked: { bytes: await readFile(fontUrl) } }, bitmap({ strikes: [16] }));
  const label = three.createText({ font, text: 'Dense borrowed demand' });
  const count = label.measure().glyphCount;
  assert.ok(count > 4);
  instrumentedGlyph.reset();
  for (let read = 0; read < count * 2; read += 1) {
    label.readGlyphs((layout) => {
      assert.equal(layout.glyphCount, count);
      assert.throws(() => layout.glyphAt(-1), RangeError);
      assert.throws(() => layout.outlineAt(count), RangeError);
    });
  }
  assert.equal(instrumentedGlyph.borrowedGlyphRangeCalls, 0, 'descriptor and rejected reads create no dense demand');
  let escaped;
  assert.throws(
    () =>
      label.readGlyphs((layout) => {
        escaped = layout;
        layout.glyphAt(0);
        throw new Error('after successful record');
      }),
    /after successful record/,
  );
  assert.equal(instrumentedGlyph.borrowedGlyphRangeCalls, 1);
  assert.throws(() => escaped.glyphAt(0), /expired/);
  assert.equal(instrumentedGlyph.borrowedGlyphRangeCalls, 1, 'expired reads create no demand');
  const records = label.readGlyphs((layout) => {
    const result = [];
    for (let index = 1; index < count; index += 1) result.push(layout.glyphAt(index));
    return result;
  });
  assert.equal(
    instrumentedGlyph.borrowedGlyphRangeCalls,
    3,
    'a sequential scan crosses for its first record and then for the rest as one range',
  );
  label.readGlyphs((layout) => {
    assert.equal(
      instrumentedGlyph.borrowedGlyphRangeCalls,
      3 + Math.ceil(count / textShaperAbi.engine.borrowedGlyphCapacity),
      'range promotion completes before the next caller callback',
    );
    records.forEach((record, index) => assert.deepEqual(layout.glyphAt(index + 1), record));
    assert.throws(() => label.set({ text: 'inside owned borrow' }), /cannot be reentered/);
  });
  assert.equal(
    instrumentedGlyph.borrowedGlyphRangeCalls,
    3 + Math.ceil(count / textShaperAbi.engine.borrowedGlyphCapacity),
    'owned callbacks cross no record ABI',
  );
  assert.throws(() => label.set({ constraints: { width: { mode: 'exact', size: NaN } } }), {
    name: 'GlyphInputError',
    code: 'invalid-input',
    path: ['constraints'],
  });
  instrumentedGlyph.reset();
  assert.deepEqual(
    label.readGlyphs((layout) => layout.glyphAt(1)),
    records[0],
  );
  assert.equal(instrumentedGlyph.borrowedGlyphRangeCalls, 0, 'a rejected setter preserves owned columns');
  const copy = label.glyphs();
  copy.glyphIds.fill(0);
  assert.ok(label.readGlyphs((layout) => layout.glyphAt(0).glyphId) > 0, 'caller copies cannot modify owned columns');
  for (const text of ['Sparse edited demand', 'Sparse edited again']) {
    label.text = text;
    instrumentedGlyph.reset();
    label.readGlyphs((layout) => layout.glyphAt(0));
    assert.equal(instrumentedGlyph.borrowedGlyphRangeCalls, 1, 'each successful edit resets dense demand');
  }
  label.dispose();
  assert.throws(() => label.readGlyphs(() => undefined), /disposed/);
  font.dispose();
});

test('borrowed reads fetch one record in isolation and growing ranges in sequence', async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await loadFont({ baked: { bytes: await readFile(fontUrl) } }, bitmap({ strikes: [16] }));
  const count = 700;
  const label = three.createText({ font, text: 'x'.repeat(count) });
  const other = three.createText({ font, text: 'other paragraph' });
  try {
    instrumentedGlyph.reset();
    const scanned = label.readGlyphs((layout) => {
      const records = [];
      for (let index = 0; index < layout.glyphCount; index += 1) records.push(layout.glyphAt(index));
      return records;
    });
    assert.deepEqual(
      instrumentedGlyph.borrowedGlyphRangeCounts,
      [1, 32, 128, 512, 27],
      'a full scan crosses a logarithmic number of times',
    );
    const owned = label.glyphs();
    assert.equal(scanned.length, owned.glyphCount);
    scanned.forEach((record, index) => {
      assert.equal(record.stableId, owned.glyphStableIds[index]);
      assert.equal(record.x, owned.x[index]);
      assert.equal(record.advance, owned.glyphAdvances[index]);
    });

    label.constraints = { width: { mode: 'exact', size: 300 } };
    const wrapped = label.glyphs();
    label.constraints = { width: { mode: 'exact', size: 301 } };
    instrumentedGlyph.reset();
    const sparse = label.readGlyphs((layout) => [650, 3, 400, 401, 2].map((index) => layout.glyphAt(index).x));
    assert.deepEqual(
      instrumentedGlyph.borrowedGlyphRangeCounts,
      [1, 1, 1, 32, 1],
      'isolated reads fetch single records; only a read continuing the previous one widens',
    );
    assert.equal(sparse.length, 5);
    assert.equal(wrapped.glyphCount, count);

    label.constraints = { width: { mode: 'exact', size: 302 } };
    const expected = label.glyphs();
    label.constraints = { width: { mode: 'exact', size: 303 } };
    label.constraints = { width: { mode: 'exact', size: 302 } };
    label.readGlyphs((layout) => {
      assert.equal(layout.glyphAt(10).x, expected.x[10]);
      assert.equal(layout.glyphAt(11).x, expected.x[11]);
      // No other engine call can run inside a borrow, so nothing can rewrite the fetched range.
      assert.throws(() => other.readGlyphs((inner) => inner.glyphAt(0)), /cannot be reentered/u);
      assert.equal(layout.glyphAt(12).x, expected.x[12]);
      assert.equal(layout.glyphAt(600).x, expected.x[600]);
    });
    let escaped;
    label.readGlyphs((layout) => {
      layout.glyphAt(0);
      escaped = layout;
    });
    assert.throws(() => escaped.glyphAt(0), /expired/u, 'a fetched range does not outlive its callback');
  } finally {
    label.dispose();
    other.dispose();
    font.dispose();
  }
});

test('root-owned Text.measure reads its setter preparation before traversal', async (t) => {
  const three = await createThreeTestHandle(t);
  const fontDomain = createThreeFontDomain();
  const font = await fontDomain.loadFont({ baked: dataUrl(await readFile(fontUrl)) }, bitmap({ strikes: [16] }));
  const scene = new THREE.Scene();
  const label = three.createText({ font, text: 'standalone first-frame measurement' });
  label.position.set(19, 23, 0);
  scene.add(label);
  const matricesBefore = [label, scene].map((object) => Array.from(object.matrix.elements));
  instrumentedGlyph.reset();

  assert.ok(label.measure().glyphCount > 0);
  assert.equal(instrumentedGlyph.crossings, 0);
  assert.equal(
    instrumentedGlyph.measureCrossings,
    2,
    'the first measure materializes the missing summary; its glyph count positions it',
  );
  const inspection = label.glyphs();
  assert.ok(inspection.inkBounds, 'explicit positioned inspection provides pre-frame ink bounds');
  assert.equal(instrumentedGlyph.measureCrossings, 2, 'glyph inspection reuses the materialized summary');
  assert.equal(label.boundingBox.isEmpty(), false);
  assert.equal(instrumentedGlyph.measureCrossings, 2, 'the Three box reuses the positioned inspection');
  assert.equal(label.gpuBytes, 0);
  assert.equal(label.children.length, 0);
  for (const [index, object] of [label, scene].entries()) {
    assert.deepEqual(object.matrix.elements, matricesBefore[index], 'measurement must not update local matrices');
  }
  assert.deepEqual(label.commitState(), { status: 'pending' });

  scene.updateMatrixWorld(true);
  assert.equal(instrumentedGlyph.crossings, 1);
  assert.equal(
    instrumentedGlyph.measureCrossings,
    2,
    'publication consumes the bound preparation instead of repeating it',
  );
  assert.equal(label.commitState().status, 'committed');

  label.dispose();
  font.dispose();
  fontDomain.dispose();
});

test('alternating detached measurements retain one bounded prepared lifecycle', async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await loadFont({ baked: { bytes: await readFile(fontUrl) } }, bitmap({ strikes: [16] }));
  const amiri = await loadFont({ baked: { bytes: await readFile(amiriFontUrl) } }, bitmap({ strikes: [16] }));
  const first = three.createText({ font, text: 'first detached query' });
  const second = three.createText({ font, text: 'second detached query' });
  const scene = new THREE.Scene();
  scene.add(first, second);
  scene.updateMatrixWorld(true);
  scene.remove(first, second);
  first.style = { ...first.style, fontSize: 17 };
  second.style = { ...second.style, fontSize: 17 };
  const initialRequestCounts = instrumentedGlyph.latestMeasurementRequestCounts();
  instrumentedGlyph.reset();

  const firstMeasurement = first.measure();
  assert.equal(firstMeasurement.glyphCount, 20);
  assert.equal(second.bound, true, 'the sibling keeps its setter-prepared binding');
  assert.equal(second.measure().glyphCount, 21);
  assert.equal(first.bound, true, 'reads retain the first setter-prepared binding');
  assert.ok(initialRequestCounts.paragraph <= 2, 'the prepared lifecycle stays bounded to the two query targets');
  const warmedSummaryCrossings = instrumentedGlyph.measureCrossings;
  assert.equal(
    warmedSummaryCrossings,
    4,
    'the first reads materialize one summary and one glyph count for each setter-prepared Text',
  );
  assert.equal(first.measure(), firstMeasurement, 'returning to the first Text must reuse its controller measurement');
  assert.equal(instrumentedGlyph.measureCrossings, 4, 'alternation must not recreate the first paragraph');

  for (let iteration = 0; iteration < 8_193; iteration += 1) {
    const target = iteration % 2 === 0 ? first : second;
    const unrelated = target === first ? second : first;
    assert.equal(target.measure().glyphCount, target === first ? 20 : 21);
    assert.equal(target.bound, true, 'the explicitly measured Text remains bound to its measurement controller');
    assert.equal(unrelated.bound, true, 'an alternating measurement preserves the prepared sibling');
  }

  assert.equal(instrumentedGlyph.crossings, 0, 'measurements must not publish renderer work');
  assert.equal(instrumentedGlyph.measureCrossings, 4, 'cached siblings must not be destroyed and remeasured');

  for (let iteration = 0; iteration < 8_193; iteration += 1) {
    const target = iteration % 2 === 0 ? first : second;
    const unrelated = target === first ? second : first;
    assert.equal(target.glyphs().glyphCount, target === first ? 20 : 21);
    assert.equal(target.bound, true, 'the explicitly inspected Text remains bound to its measurement controller');
    assert.equal(unrelated.bound, true, 'an alternating inspection preserves the prepared sibling');
  }

  assert.equal(instrumentedGlyph.measureCrossings, 4, 'glyph reads reuse each materialized summary');
  assert.equal(instrumentedGlyph.crossings, 0, 'alternation beyond the mutation limit performs no publication');
  assert.equal(three.textCount, 2, 'measurement alternation must preserve both root-owned Text lifetimes');

  first.text = 'first detached query changed';
  assert.equal(first.measure().glyphCount, 28, 'a semantic mutation invalidates the controller measurement');
  assert.equal(
    instrumentedGlyph.measureCrossings,
    warmedSummaryCrossings + 1,
    'the changed paragraph incurs exactly one new preparation, which answers the glyph count its caller reads',
  );
  assert.equal(second.bound, true);

  first.style = { ...first.style, fontSize: 20 };
  assert.equal(first.measure().glyphCount, 28, 'a style mutation invalidates the controller measurement');
  assert.equal(
    instrumentedGlyph.measureCrossings,
    warmedSummaryCrossings + 2,
    'the changed style incurs exactly one new preparation, which answers the glyph count its caller reads',
  );

  const styledMeasurement = first.measure();
  first.font = font;
  assert.equal(first.measure(), styledMeasurement, 'an equal font selection retains the prepared measurement');
  assert.equal(
    instrumentedGlyph.measureCrossings,
    warmedSummaryCrossings + 2,
    'an equal font selection reuses its prepared revision',
  );
  scene.add(first);
  scene.updateMatrixWorld(true);
  assert.equal(instrumentedGlyph.crossings, 1, 'an explicit equal font selection still publishes its accepted update');
  assert.equal(
    instrumentedGlyph.measureCrossings,
    warmedSummaryCrossings + 2,
    'publishing an equal font selection does not prepare layout',
  );
  assert.equal(first.commitState().status, 'committed');

  first.font = amiri;
  assert.ok(first.measure().glyphCount > 0, 'a distinct font selection keeps the paragraph measurable');
  assert.equal(
    instrumentedGlyph.measureCrossings,
    warmedSummaryCrossings + 3,
    'a changed font binding incurs exactly one new preparation, which answers the glyph count its caller reads',
  );

  const coldThree = await createThreeTestHandle(t);
  const cold = coldThree.createText({ font: amiri, text: first.text, style: first.style });
  assertPublicSemanticLayoutEqual(first, cold, 'changed detached font selection matches a cold paragraph');
  cold.dispose();
  coldThree.dispose();
  instrumentedGlyph.reset();

  scene.add(second);
  scene.updateMatrixWorld(true);
  assert.equal(instrumentedGlyph.crossings, 1, 'later attachment publishes both Texts in one frame');
  assert.equal(
    instrumentedGlyph.latestRequestCounts().paragraph,
    0,
    'binding preparations retire the detached paragraph and create both attached paragraphs before publication',
  );
  const paragraphMutations = instrumentedGlyph.latestParagraphMutations();
  assert.deepEqual(paragraphMutations, [], 'renderer publication replays no prepared lifecycle rows');
  assert.equal(first.bound, true);
  assert.equal(second.bound, true);
  assert.equal(first.commitState().status, 'committed');
  assert.equal(second.commitState().status, 'committed');
  assert.equal(second.measure().glyphCount, 21, 'restored detached preparation settles with its own measurement');

  first.dispose();
  second.dispose();
  font.dispose();
  amiri.dispose();
});

test('a publication that requests the measurement view reports line glyph spans', async (t) => {
  // `GlyphShapeOptions.semanticViews` is the integrator's request; the built-in Three root asks for none and
  // measures on demand, so a root that asks for the summary with its publication is the path under test.
  const three = await createThreeTestHandle(t, {
    ...ThreeConfig,
    root: {
      create(context) {
        return ThreeConfig.root.create({
          ...context,
          create(extension, options) {
            const prepare = options.shape?.prepare;
            return context.create(extension, {
              ...options,
              shape: {
                ...options.shape,
                prepare() {
                  const prepared = prepare?.();
                  return prepared === false || prepared === undefined ? prepared : { semanticViews: 'measurement' };
                },
              },
            });
          },
        });
      },
    },
  });
  const font = await loadFont({ baked: dataUrl(await readFile(fontUrl)) }, bitmap({ strikes: [16] }));
  t.after(() => font.dispose());
  const layout = { wrap: 'word' };
  const wide = { width: { mode: 'exact', size: 160 } };
  const narrow = { width: { mode: 'exact', size: 90 } };
  const first = 'alpha beta gamma delta\n\nepsilon zeta eta theta\niota kappa';
  const edited = 'alpha beta gamma delta\n\nepsilon zeta and more eta theta\niota kappa';
  const siblingText = 'a second paragraph in the same group';
  const cold = await createThreeTestHandle(t);
  const coldSpans = (text, constraints) => {
    const reference = cold.createText({ font, text, constraints, layout });
    try {
      return reference.glyphs();
    } finally {
      reference.dispose();
    }
  };

  const scene = new THREE.Scene();
  const group = three.createTextGroup();
  const published = three.createText({ font, text: first, constraints: wide, layout });
  const sibling = three.createText({ font, text: siblingText, constraints: narrow, layout });
  t.after(() => {
    published.dispose();
    sibling.dispose();
    group.dispose();
  });
  group.add(published, sibling);
  scene.add(group);
  scene.updateMatrixWorld(true);
  assertCommitted(group);
  assertLineGlyphSpans(published.measure(), coldSpans(first, wide), 'published measurement');
  assertLineGlyphSpans(sibling.measure(), coldSpans(siblingText, narrow), 'second paragraph of the publication');
  published.set({ text: edited });
  scene.updateMatrixWorld(true);
  assertLineGlyphSpans(published.measure(), coldSpans(edited, wide), 'published measurement after an edit');
  published.set({ constraints: narrow });
  scene.updateMatrixWorld(true);
  assertLineGlyphSpans(published.measure(), coldSpans(edited, narrow), 'published measurement after a width change');
  assertLineGlyphSpans(published.glyphs(), coldSpans(edited, narrow), 'inspection after measured publications');
});

function assertLineGlyphSpans(actual, positioned, context) {
  assert.equal(actual.lineCount, positioned.lineCount, `${context}: line count`);
  assert.equal(actual.glyphCount, positioned.glyphCount, `${context}: glyph count`);
  assert.deepEqual(
    actual.lines.map(({ glyphStart, glyphCount }) => [glyphStart, glyphCount]),
    Array.from(positioned.lineGlyphStarts, (glyphStart, index) => [glyphStart, positioned.lineGlyphCounts[index]]),
    `${context}: line glyph spans`,
  );
  assert.equal(
    actual.lines.reduce((count, line) => count + line.glyphCount, 0),
    actual.glyphCount,
    `${context}: all positioned glyphs belong to one line`,
  );
}

function createThreeFontDomain(firstLoad, onDispose = () => {}) {
  let initial = true;
  return {
    loadFont(input, raster) {
      const load = () => loadFont(input, raster);
      if (!initial || firstLoad === undefined) return load();
      initial = false;
      return firstLoad(load);
    },
    dispose() {
      onDispose();
    },
  };
}

function dataUrl(bytes) {
  return `data:model/gltf-binary;base64,${bytes.toString('base64')}`;
}

const publicSemanticLayoutFields = [
  'glyphFontSlots',
  'glyphIds',
  'clusters',
  'glyphBidiLevels',
  'glyphFontSizes',
  'x',
  'y',
  'glyphAdvances',
  'glyphInkX',
  'glyphInkY',
  'glyphInkWidths',
  'glyphInkHeights',
  'glyphFlags',
  'lineTextStarts',
  'lineTextEnds',
  'lineGlyphStarts',
  'lineGlyphCounts',
  'lineBaselines',
  'lineAdvances',
];

function assertPublicSemanticLayoutEqual(actualText, expectedText, context) {
  const actual = actualText.glyphs();
  const expected = expectedText.glyphs();
  assert.deepEqual(actualText.measure(), expectedText.measure(), `${context} measurement`);
  assert.equal(actual.glyphCount, expected.glyphCount, `${context} glyphCount`);
  assert.equal(actual.lineCount, expected.lineCount, `${context} lineCount`);
  assert.equal(actual.missingGlyphCount, expected.missingGlyphCount, `${context} missingGlyphCount`);
  assert.equal(actual.fontHandles.length, expected.fontHandles.length, `${context} font count`);
  assert.deepEqual(actual.lines, expected.lines, `${context} lines`);
  for (const field of publicSemanticLayoutFields) {
    assert.deepEqual(Array.from(actual[field]), Array.from(expected[field]), `${context} ${field}`);
  }
}

function rootDraws(scene, name = undefined) {
  const renderObject = scene.getObjectByName(name === undefined ? '@pmndrs/glyph:anonymous' : `@pmndrs/glyph:${name}`);
  return renderObject?.children.filter((child) => child.isMesh) ?? [];
}

/**
 * How the installed Three frees a storage attribute's GPU buffer. r185/r186 free it only when the renderer's
 * attribute manager deletes it, which the package asks for (#317). From r187 the manager listens for the
 * attribute's own `dispose` event, so the package only disposes the attribute.
 */
const threeReleasesStorageOnDispose = Number(THREE.REVISION) >= 187;
const storageDisposalRecorders = new Set();
if (threeReleasesStorageOnDispose) {
  const dispose = THREE.BufferAttribute.prototype.dispose;
  THREE.BufferAttribute.prototype.dispose = function recordStorageDisposal() {
    if (this.isStorageInstancedBufferAttribute === true || this.isStorageBufferAttribute === true) {
      for (const deleted of storageDisposalRecorders) deleted.push(this);
    }
    dispose.call(this);
  };
}

/**
 * A renderer stand-in that records each storage attribute the installed Three would free: on r185/r186 those its
 * attribute manager is asked to delete, from r187 those that are disposed. From r187 the release is not per
 * renderer, so every stand-in records every disposal.
 */
function storageReleaseRenderer(t) {
  const deleted = [];
  if (threeReleasesStorageOnDispose) {
    storageDisposalRecorders.add(deleted);
    t.after(() => storageDisposalRecorders.delete(deleted));
    return { deleted, renderer: {} };
  }
  return {
    deleted,
    renderer: {
      _attributes: {
        has: () => true,
        delete: (attribute) => deleted.push(attribute),
      },
    },
  };
}

function sharedStorageOf(draw) {
  return Object.values(draw.geometry.attributes).filter((attribute) => attribute.isStorageInstancedBufferAttribute);
}

function mountRendererDifferentialEntry(root, font, parent, entry) {
  const group = root.createTextGroup({ batching: entry.batching, renderOrder: entry.renderOrder });
  const label = root.createText({
    font,
    ...(entry.material === undefined ? {} : { material: entry.material }),
    style: { color: entry.color },
    text: entry.text,
  });
  group.position.x = entry.x;
  group.visible = entry.visible;
  group.add(label);
  parent.add(group);
  return { group, label };
}

const rendererDifferentialLayoutColumns = [
  'glyphIds',
  'clusters',
  'glyphFontSlots',
  'glyphBidiLevels',
  'glyphFontSizes',
  'x',
  'y',
  'glyphAdvances',
  'glyphInkX',
  'glyphInkY',
  'glyphInkWidths',
  'glyphInkHeights',
  'glyphFlags',
  'lineTextStarts',
  'lineTextEnds',
  'lineGlyphStarts',
  'lineGlyphCounts',
  'lineBaselines',
  'lineAdvances',
];

function rendererDifferentialSnapshot(scene, rootName, entries, mounted) {
  const layouts = entries.map(({ id }) => {
    const layout = mounted.get(id).label.glyphs();
    return {
      id,
      columns: Object.fromEntries(rendererDifferentialLayoutColumns.map((field) => [field, Array.from(layout[field])])),
      measurement: {
        contentHeight: layout.contentHeight,
        contentWidth: layout.contentWidth,
        glyphCount: layout.glyphCount,
        height: layout.height,
        lineCount: layout.lineCount,
        maxContentWidth: layout.maxContentWidth,
        minContentWidth: layout.minContentWidth,
        width: layout.width,
      },
    };
  });
  const visibilityByEntry = entries.map(({ id }) => {
    const group = mounted.get(id).group;
    const original = group.visible;
    group.visible = false;
    scene.updateMatrixWorld(true);
    const whenHidden = rootDraws(scene, rootName).map((draw) => draw.visible);
    group.visible = true;
    scene.updateMatrixWorld(true);
    const whenVisible = rootDraws(scene, rootName).map((draw) => draw.visible);
    group.visible = original;
    scene.updateMatrixWorld(true);
    return { id, whenHidden, whenVisible };
  });
  const omittedAttributes = new Set([
    '_pmndrsGlyphInstanceTransforms',
    '_pmndrsGlyphTransforms',
    glyphAttribute(threeSystemBuffers.placementSlot.id),
    glyphAttribute(threeSystemBuffers.stableGlyphId.id),
    glyphAttribute(threeSystemBuffers.transformIndex.id),
  ]);
  const draws = rootDraws(scene, rootName).map((draw) => {
    const start = draw.userData.pmndrsGlyphRunStart;
    const count = draw.geometry.instanceCount;
    const transformIndices = draw.geometry.getAttribute(glyphAttribute(threeSystemBuffers.transformIndex.id));
    const transformTable = draw.geometry.getAttribute('_pmndrsGlyphTransforms');
    const matrices = Array.from({ length: count }, (_, index) => {
      if (transformIndices === undefined || transformTable === undefined) {
        return draw.matrix.elements.map(Math.fround);
      }
      const transformId = transformIndices.getX(start + index);
      return Array.from(transformTable.array.subarray(transformId * 16, transformId * 16 + 16));
    });
    const attributes = Object.fromEntries(
      Object.entries(draw.geometry.attributes)
        .filter(([name]) => !omittedAttributes.has(name))
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([name, attribute]) => {
          const first = start * attribute.itemSize;
          const end = (start + count) * attribute.itemSize;
          return [
            name,
            {
              itemSize: attribute.itemSize,
              normalized: attribute.normalized,
              values: Array.from(attribute.array.subarray(first, end)),
            },
          ];
        }),
    );
    return {
      attributes,
      count,
      depthKey: draw.userData.pmndrsGlyphDepthKey,
      matrices,
      primitiveKind: draw.userData.pmndrsGlyphPrimitiveKind,
      renderOrder: draw.renderOrder,
      visible: draw.visible,
    };
  });
  return { draws, layouts, visibilityByEntry };
}

/** An ancestor whose `updateWorldMatrix` runs `visit` while armed: application code inside a root's transform sync. */
class VisitingParent extends THREE.Object3D {
  armed = false;
  #visit;

  constructor(visit) {
    super();
    this.#visit = visit;
  }

  updateWorldMatrix(updateParents, updateChildren) {
    if (this.armed) this.#visit();
    return super.updateWorldMatrix(updateParents, updateChildren);
  }
}

function captureThrown(call) {
  try {
    call();
  } catch (error) {
    return { present: true, error };
  }
  return { present: false };
}
