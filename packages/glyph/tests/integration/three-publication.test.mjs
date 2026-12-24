import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { glyph, bitmap } from '@pmndrs/glyph';
import { loadFont } from '../../dist/loader.js';
import { GlyphHandleState } from '../../dist/internal/handle-state.js';
import { defineThreeConfig, defineTextMaterial, ThreeConfig } from '@pmndrs/glyph/three';
import * as THREE from 'three/webgpu';
import { bitmapSchema } from '../../dist/raster/bitmap.js';
import { assertCommitted, renderScene } from '../support/three-render.mjs';
import {
  fontUrl,
  glyphAttribute,
  instrumentedGlyph,
  createThreeTestHandle,
  createThreeFontDomain,
  dataUrl,
  rootDraws,
  mountRendererDifferentialEntry,
  rendererDifferentialSnapshot,
  VisitingParent,
  captureThrown,
} from '../support/three-cases.mjs';
import { loadInterBitmap } from '../support/inter-bitmap-font.mjs';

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
  const font = await loadInterBitmap(t);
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
  }
});

test('deterministic retained renderer mutations match cold checkpoints in indexed and direct modes', async (t) => {
  const font = await loadInterBitmap(t);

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
              selected.text = selected.text.length === 0 ? `retained first line\nrestored ${String(selected.id)}` : '';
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
        assert.equal(storageGenerationChanged, true, 'the mutation sequence must cross a retained storage generation');
      } finally {
        for (const { group, label } of mounted.values()) {
          label.dispose();
          group.dispose();
        }
      }
    });
  }
});

test('an empty root retains its publication until explicit teardown and can publish again', async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await loadInterBitmap(t);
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
});

test('renderer rejection waits for explicit invalidation and then checkpoints without copied bytes', async (t) => {
  const three = await createThreeTestHandle(t);
  const instrumented = instrumentedGlyph;
  instrumented.reset();
  const font = await loadInterBitmap(t);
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
  const acknowledgedBeforeRejection = instrumented.acknowledgedGeneration;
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
    instrumented.acknowledgedGeneration,
    acknowledgedBeforeRejection,
    'neither the rejection nor the reads after it acknowledge a publication the renderer never accepted',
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

test('the requests of a small edit do not grow with the paragraph, at preparation or at publication', async (t) => {
  const font = await loadInterBitmap(t);
  const sentence = 'The quick brown fox jumps over the lazy dog. ';
  const edits = {
    colour: (label) => (label.style = { ...label.style, color: '#ff0000' }),
    fontSize: (label) => (label.style = { ...label.style, fontSize: 18 }),
    width: (label) => (label.constraints = { width: { mode: 'exact', size: 260 } }),
    'one character': (label) => (label.text = `T!${label.text.slice(2)}`),
  };
  const requestBytes = async (repeats) => {
    const three = await createThreeTestHandle(t);
    const scene = new THREE.Scene();
    const label = three.createText({
      font,
      text: sentence.repeat(repeats),
      style: { fontSize: 16 },
      constraints: { width: { mode: 'exact', size: 300 } },
    });
    scene.add(label);
    scene.updateMatrixWorld();
    const sent = {};
    for (const [name, edit] of Object.entries(edits)) {
      instrumentedGlyph.reset();
      edit(label);
      scene.updateMatrixWorld();
      assert.deepEqual([instrumentedGlyph.prepareBatchCrossings, instrumentedGlyph.crossings], [1, 1], name);
      sent[name] = [instrumentedGlyph.preparationBytes, instrumentedGlyph.publicationBytes];
    }
    label.dispose();
    return sent;
  };

  const short = await requestBytes(1);
  const long = await requestBytes(110);
  // A colour or size edit restates neither text nor geometry, so it sends less than the edit that moves geometry.
  for (const name of ['colour', 'fontSize']) assert.ok(long[name][0] < long.width[0], `${name} restates no geometry`);
  for (const name of Object.keys(edits)) {
    const [[preparation, publication], [shortPreparation, shortPublication]] = [long[name], short[name]];
    assert.ok(preparation <= shortPreparation, `${name}: prepared ${preparation} bytes, short ${shortPreparation}`);
    assert.ok(publication <= shortPublication, `${name}: published ${publication} bytes, short ${shortPublication}`);
  }
});
