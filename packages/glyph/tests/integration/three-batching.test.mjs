import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createFontStack, txt, bitmap, msdf, slug } from '@pmndrs/glyph';
import { loadFont } from '../../dist/loader.js';
import { defineTextMaterial, span as textSpan } from '@pmndrs/glyph/three';
import * as THREE from 'three/webgpu';
import { bitmapSchema } from '../../dist/raster/bitmap.js';
import { msdfSchema } from '../../dist/raster/msdf.js';
import { slugSchema } from '../../dist/raster/slug.js';
import { threeSystemBuffers } from '../../dist/three/codec.js';
import { textShaperAbi } from '../../dist/text-shaper-abi.js';
import { compileNodeMaterial } from '../support/node-material-shaders.mjs';
import { assertCommitted } from '../support/three-render.mjs';
import {
  fontUrl,
  sourceSerifFontUrl,
  iconSlugFontUrl,
  multiTechniqueFontUrl,
  glyphAttribute,
  instrumentedGlyph,
  createThreeTestHandle,
  createThreeFontDomain,
  dataUrl,
  rootDraws,
} from '../support/three-cases.mjs';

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
