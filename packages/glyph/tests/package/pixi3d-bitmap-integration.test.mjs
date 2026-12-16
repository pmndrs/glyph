import { lastCallArguments, trapCallsWhen } from '../support/wasm-crossings.mjs';

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';

import { Container3D, FlatMaterial, Material3D, Mesh3D } from '@pixi/3d';
import { bitmap, createFontStack, glyph, GlyphFontError, GlyphInputError, msdf, slug, txt, span } from '@pmndrs/glyph';
import { ThreeConfig } from '@pmndrs/glyph/three';
import { acquireThreeHandleFont } from '../../dist/three/internal/handle-access.js';
import { immutableFontVariantIdentity } from '../../dist/loaded-font.js';

import { definePixi3DConfig, Pixi3DTextMaterial } from '@pmndrs/glyph/pixi3d';

const fontFixture = new URL('../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb', import.meta.url);
const allRasterFontFixture = new URL(
  '../../../../apps/typegpu-hello-world/assets/inter-latin.font.glb',
  import.meta.url,
);
const shaperWasm = new URL('../../dist/text-shaper.wasm', import.meta.url);
const iconSlugFixture = new URL(
  '../../../../benches/fixtures/rendering/font-awesome-free-6.7.2-slug.font.glb.gz',
  import.meta.url,
);

test('formatted spans retain styles, font leases and cluster-aware placement', async () => {
  await glyph.init({ wasm: await readFile(shaperWasm) });
  const handle = glyph.handle('pixi3d:formatted', definePixi3DConfig());
  const font = glyph.fontFace(new Blob([await readFile(fontFixture)], { type: 'model/gltf-binary' }), {
    format: bitmap({ strikes: [16] }),
  });
  await font.load();
  try {
    const content = txt`A${span({ color: '#ff0000', fontSize: 64 })`B`}C`;
    const text = handle.createText({ font, text: content, style: { fontSize: 32, color: '#ffffff' } });
    glyph.shape();
    const glyphs = text.measureGlyphs();
    assert.equal(glyphs.length, 3);
    assert.ok(glyphs[1].advance > glyphs[0].advance * 1.5, 'inline size affects real shaping');
    assert.equal(text.caret({ offset: 3, affinity: 'upstream' }).line, 0);
    assert.ok(text.rangeRects(1, 2).length > 0);
    const colors = text.children
      .filter((child) => child instanceof Mesh3D)
      .flatMap((mesh) => Array.from(mesh.geometry.getAttribute('aGlyphColor').buffer.data));
    assert.ok(
      colors.some((value, index) => index % 4 === 1 && value === 0),
      'inline red reaches mesh color',
    );
    text.text = 'ABC';
    glyph.shape();
    assert.ok(text.measureGlyphs()[1].advance < glyphs[1].advance);
    text.update({ text: txt`${span({ decoration: { underline: true, color: '#ff0088' } })`X`}` });
    glyph.shape();
    const decoration = text.children.find(
      (child) => child instanceof Mesh3D && child.geometry.getAttribute('aGlyphDecoration'),
    );
    assert.ok(decoration, 'engine-authored decoration rows are rendered');
    const rect = decoration.geometry.getAttribute('aPosition').buffer.data;
    assert.ok(rect[3] > rect[0], 'solid decoration has positive width');
    assert.ok(rect[7] < rect[1], 'paragraph-down decoration rectangle flips into Pixi Y-up');
    const [copies, decorationCopy] = text.split();
    assert.equal(copies.children.length, 1);
    assert.ok(decorationCopy);
    const copiedMesh = copies.children[0].children[0];
    const copiedMaterial = copiedMesh.material;
    text.dispose();
    glyph.shape();
    assert.equal(copiedMaterial.destroyed, false, 'detached copies own their material lifetime');
    copies.destroy({ children: true });
    decorationCopy.destroy({ children: true });
    assert.equal(copiedMaterial.destroyed, true);
    text.dispose();
    glyph.shape();
  } finally {
    font.dispose();
    handle.dispose();
  }
});

test('a text takes another material after creation, as a Three text does, and its siblings keep their draws', async () => {
  await glyph.init({ wasm: await readFile(shaperWasm) });
  const handle = glyph.handle('pixi3d:material-change', definePixi3DConfig());
  const font = glyph.fontFace(new Blob([await readFile(fontFixture)], { type: 'model/gltf-binary' }), {
    format: bitmap({ strikes: [16] }),
  });
  await font.load();
  try {
    const unlit = new Pixi3DTextMaterial({
      create: ({ bits }) => new FlatMaterial({ alphaMode: 'blend', doubleSided: true, fog: false, extraBits: bits }),
    });
    const text = handle.createText({ font, text: 'Material', style: { decoration: { underline: true } } });
    const sibling = handle.createText({ font, text: 'Sibling' });
    glyph.shape();
    const glyphMesh = (owner) =>
      owner.children.find((child) => child instanceof Mesh3D && child.geometry.getAttribute('aGlyphOrigin'));
    const lit = glyphMesh(text);
    const untouched = glyphMesh(sibling);
    assert.ok(lit.material instanceof Material3D);
    const measured = text.measure();

    text.material = unlit;
    assert.equal(text.material, unlit);
    assert.equal(glyphMesh(text), lit, 'the write is drawn by the next publication');
    glyph.shape();
    assert.ok(glyphMesh(text).material instanceof FlatMaterial);
    assert.equal(lit.destroyed, true, 'the replaced draw is released');
    assert.equal(glyphMesh(sibling), untouched, 'a sibling keeps its draw');
    assert.deepEqual(text.measure(), measured, 'the text is not laid out again');

    const flat = glyphMesh(text);
    text.update({ material: unlit });
    glyph.shape();
    assert.equal(glyphMesh(text), flat, 'writing the material it has rebuilds nothing');

    text.update({ material: undefined, text: 'Default' });
    glyph.shape();
    assert.equal(text.material, undefined, '`undefined` restores the default material');
    assert.ok(glyphMesh(text).material instanceof Material3D);
    assert.throws(
      () => text.update({ material: {} }),
      (error) => error.name === 'GlyphInputError' && error.path.join('.') === 'material',
    );
    assert.equal(text.material, undefined, 'a refused write keeps the previous value');
  } finally {
    font.dispose();
    handle.dispose();
  }
});

test('a rejected renderer publication retains the last mesh and does not retry until edited', async () => {
  await glyph.init({ wasm: await readFile(shaperWasm) });
  const handle = glyph.handle('pixi3d:rejection', definePixi3DConfig());
  const font = glyph.fontFace(new Blob([await readFile(fontFixture)], { type: 'model/gltf-binary' }), {
    format: bitmap({ strikes: [16] }),
  });
  await font.load();
  let reject = false;
  let calls = 0;
  try {
    const material = new Pixi3DTextMaterial({
      create: ({ createDefaultMaterial }) => {
        calls++;
        if (reject) throw new Error('intentional material rejection');
        return createDefaultMaterial();
      },
    });
    const text = handle.createText({
      font,
      text: 'ONE',
      material,
      constraints: { anchor: { x: 'center', y: 'first-baseline' } },
    });
    glyph.shape();
    const sibling = handle.createText({ font, text: 'sibling' });
    glyph.shape();
    const accepted = text.children[0];
    const acceptedPosition = [accepted.position.x, accepted.position.y];
    reject = true;
    text.constraints = { anchor: { x: 'right', y: 'bottom' } };
    text.text = 'TWO';
    assert.throws(() => glyph.shape(), /intentional material rejection/);
    assert.equal(text.children[0], accepted);
    assert.deepEqual(
      [accepted.position.x, accepted.position.y],
      acceptedPosition,
      'rejection retains accepted placement',
    );
    assert.equal(accepted.material.destroyed, false);
    const rejectedCalls = calls;
    text.position.x = 73;
    assert.doesNotThrow(() => glyph.shape());
    assert.equal(calls, rejectedCalls, 'a rejected frame is not compiled repeatedly, so it is thrown once');
    assert.equal(text.position.x, 73);
    reject = false;
    text.text = 'THREE';
    glyph.shape();
    assert.notEqual(text.children[0], accepted);
    const offset = text.measure().anchorOffset;
    assert.deepEqual([text.children[0].position.x, text.children[0].position.y], [offset.x, -offset.y]);
    handle.dispose();
    assert.equal(sibling.disposed, true, 'root disposal releases retained text membership');
    text.dispose();
    glyph.shape();
  } finally {
    font.dispose();
    handle.dispose();
  }
});

test('anchors place retained draws, local queries and detached copies without changing the default origin', async () => {
  await glyph.init({ wasm: await readFile(shaperWasm) });
  const handle = glyph.handle('pixi3d:anchor-space', definePixi3DConfig());
  const font = glyph.fontFace(new Blob([await readFile(fontFixture)], { type: 'model/gltf-binary' }), {
    format: bitmap({ strikes: [16] }),
  });
  await font.load();
  let copies;
  let decorations;
  try {
    const text = handle.createText({
      font,
      text: txt`${span({ decoration: { underline: true } })`ABC`}`,
      style: { fontSize: 32 },
      constraints: { width: { mode: 'exact', size: 240 }, height: { mode: 'exact', size: 90 } },
    });
    const parent = new Container3D({
      position: { x: 30, y: -14, z: 8 },
      scale: { x: 1.4, y: 0.7, z: 1.2 },
      rotation: { x: 0.2, y: -0.3, z: 0.15 },
    });
    text.position.set(19, -27, 4);
    text.scale.set(0.8, 1.3, 0.9);
    text.rotation.set(-0.1, 0.25, -0.2);
    text.origin.set(4, 5, 0);
    parent.addChild(text);
    const measure = text.measure.bind(text);
    let measurements = 0;
    text.measure = () => {
      measurements++;
      return measure();
    };
    glyph.shape();
    assert.equal(measurements, 0, 'omitted anchors issue no placement measurement query');
    const mesh = text.children.find((child) => child instanceof Mesh3D);
    const geometry = mesh.geometry;
    let transformWrites = 0;
    const setPosition = mesh.position.set.bind(mesh.position);
    mesh.position.set = (...values) => {
      transformWrites++;
      return setPosition(...values);
    };
    const sibling = handle.createText({ font, text: 'other' });
    glyph.shape();
    assert.equal(transformWrites, 0, 'default zero placement does not write owned transforms');
    assert.equal(measurements, 0, 'default zero placement does not query metrics on sibling publication');
    const raw = text.glyphs();
    const defaultGlyph = text.measureGlyphs()[0];
    const defaultCaret = text.caret({ offset: 1, affinity: 'downstream' });
    const defaultSelection = text.rangeRects(0, 2)[0];
    const defaultBounds = text.computeBoundingBox();
    assert.deepEqual(raw.anchorOffset, { x: 0, y: 0 });
    assert.equal(mesh.position.x, 0);
    assert.equal(mesh.position.y, 0);
    assert.equal(defaultGlyph.x, raw.x[0]);
    const callerChild = new Container3D();
    callerChild.position.set(13, 17, 23);
    text.addChild(callerChild);
    text.constraints = { ...text.constraints, anchor: { x: 'center', y: 'middle' } };
    glyph.shape();
    assert.equal(
      text.children.find((child) => child instanceof Mesh3D),
      mesh,
      'anchor-only edits retain meshes',
    );
    assert.equal(mesh.geometry, geometry, 'anchor placement does not upload geometry');
    assert.deepEqual([mesh.position.x, mesh.position.y], [-120, 45]);
    assert.equal(transformWrites, 1, 'changed placement translates each owned mesh once');
    text.constraints = { ...text.constraints, anchor: { x: 'center', y: 'middle' } };
    glyph.shape();
    assert.equal(transformWrites, 1, 'equal resolved placement does not write transforms');
    assert.deepEqual([callerChild.position.x, callerChild.position.y, callerChild.position.z], [13, 17, 23]);
    assert.equal(text.glyphs().x[0], raw.x[0], 'raw inspections stay paragraph-local');
    const measuredGlyph = text.measureGlyphs()[0];
    assert.equal(measuredGlyph.x, defaultGlyph.x - 120);
    assert.equal(measuredGlyph.y, defaultGlyph.y - 45);
    assert.equal(text.caret({ offset: 1, affinity: 'downstream' }).rect.x, defaultCaret.rect.x - 120);
    assert.equal(text.caret({ offset: 1, affinity: 'downstream' }).rect.y, defaultCaret.rect.y - 45);
    assert.equal(text.hitTest({ x: defaultCaret.rect.x - 120, y: defaultCaret.rect.y - 45 }).offset, 1);
    assert.equal(text.rangeRects(0, 2)[0].x, defaultSelection.x - 120);
    assert.equal(text.computeBoundingBox().min.x, defaultBounds.min.x - 120);
    assert.equal(text.computeBoundingBox().max.y, defaultBounds.max.y + 45);
    [copies, decorations] = text.split();
    const copiedMesh = copies.children[0].children[0];
    assert.deepEqual([copiedMesh.position.x, copiedMesh.position.y], [-raw.x[0], raw.y[0]]);
    assert.ok(decorations);
    assert.deepEqual([decorations.children[0].position.x, decorations.children[0].position.y], [-120, 45]);
    parent.addChild(copies, decorations);
    const sample = { x: raw.x[0], y: -raw.y[0], z: 0 };
    const sourceWorld = mesh.toGlobal(sample);
    const copiedWorld = copiedMesh.toGlobal(sample);
    for (const axis of ['x', 'y', 'z'])
      assert.ok(
        Math.abs(sourceWorld[axis] - copiedWorld[axis]) < 0.0001,
        `split ${axis} world coordinate matches source`,
      );
    const decorationSample = { x: 0, y: 0, z: 0 };
    const sourceDecoration = text.children.find(
      (child) => child instanceof Mesh3D && child.geometry.getAttribute('aGlyphDecoration'),
    );
    const beforeDecoration = sourceDecoration.toGlobal(decorationSample);
    const afterDecoration = decorations.children[0].toGlobal(decorationSample);
    for (const axis of ['x', 'y', 'z'])
      assert.ok(
        Math.abs(beforeDecoration[axis] - afterDecoration[axis]) < 0.0001,
        `decoration ${axis} world coordinate matches source`,
      );

    text.constraints = { width: { mode: 'exact', size: 240 }, height: { mode: 'exact', size: 90 } };
    glyph.shape();
    assert.deepEqual([mesh.position.x, mesh.position.y], [0, 0]);
    assert.equal(transformWrites, 2, 'clearing placement writes the identity once');
    measurements = 0;
    sibling.text = 'changed';
    glyph.shape();
    assert.equal(transformWrites, 2, 'identity placement stays a no-op after clearing an anchor');
    assert.equal(measurements, 0, 'identity placement restores the zero-query path');
    sibling.dispose();
    assert.deepEqual(
      [copiedMesh.position.x, copiedMesh.position.y],
      [-raw.x[0], raw.y[0]],
      'copies retain their glyph-local compensation',
    );
    text.dispose();
  } finally {
    copies?.dispose();
    decorations?.dispose();
    handle.dispose();
    font.dispose();
  }
});

test('split glyphs rotate and scale around their captured anchored pen in the source local frame', async (t) => {
  await glyph.init({ wasm: await readFile(shaperWasm) });
  const nearPoint = (actual, expected, label) => {
    for (const axis of ['x', 'y', 'z'])
      assert.ok(
        Math.abs(actual[axis] - expected[axis]) < 0.0001,
        `${label}.${axis}: ${actual[axis]} != ${expected[axis]}`,
      );
  };
  for (const [name, format, fixture] of [
    ['bitmap', bitmap({ strikes: [16] }), fontFixture],
    ['msdf', msdf, allRasterFontFixture],
    ['slug', slug, allRasterFontFixture],
  ])
    for (const anchor of [undefined, { x: 'center', y: 'first-baseline' }])
      await t.test(`${name}/${anchor === undefined ? 'default' : 'anchored'}`, async () => {
        const handle = glyph.handle(`pixi3d:split-pivot-${name}`, definePixi3DConfig());
        const font = glyph.fontFace(new Blob([await readFile(fixture)]), { format });
        await font.load();
        const parent = new Container3D({
          position: { x: 13, y: -21, z: 8 },
          rotation: { x: 0.15, y: -0.2, z: 0.3 },
          scale: { x: 1.4, y: 0.7, z: 1.2 },
        });
        let copies;
        let decorations;
        try {
          const text = handle.createText({
            font,
            text: txt`A${span({ fontSize: 48, decoration: { underline: true } })`B`}\nCD`,
            style: { fontSize: 32 },
            constraints: { width: { mode: 'exact', size: 180 }, anchor },
          });
          text.position.set(-11, 17, 3);
          text.rotation.set(-0.1, 0.12, -0.25);
          text.scale.set(0.8, 1.3, 0.9);
          text.origin.set(4, 5, 0);
          parent.addChild(text);
          glyph.shape();
          const measured = text.measureGlyphs();
          const raw = text.glyphs();
          [copies, decorations] = text.split();
          assert.equal(copies.children.length, measured.length);
          assert.ok(decorations);
          parent.addChild(copies, decorations);
          const assertRest = () => {
            for (const [index, child] of copies.children.entries()) {
              const pen = { x: measured[index].x, y: -measured[index].y, z: 0 };
              nearPoint(child.toGlobal({ x: 0, y: 0, z: 0 }), text.toGlobal(pen), 'glyph pen pivot');
              const rawPoint = { x: raw.x[index] + 3, y: -raw.y[index] + 7, z: 0 };
              const anchoredPoint = { x: pen.x + 3, y: pen.y + 7, z: 0 };
              for (const mesh of child.children)
                nearPoint(mesh.toGlobal(rawPoint), text.toGlobal(anchoredPoint), 'replacement content');
            }
            const sourceDecoration = text.children.find(
              (child) => child instanceof Mesh3D && child.geometry.getAttribute('aGlyphDecoration'),
            );
            nearPoint(
              decorations.children[0].toGlobal({ x: 3, y: 7, z: 0 }),
              sourceDecoration.toGlobal({ x: 3, y: 7, z: 0 }),
              'decoration placement',
            );
          };
          assertRest();
          for (const object of [text, copies, decorations]) {
            object.rotation.z += 0.4;
            object.scale.set(1.1, 0.6, 1.2);
          }
          assertRest();
          const expected = [];
          for (const [index, child] of copies.children.entries()) {
            const pen = { x: measured[index].x, y: -measured[index].y, z: 0 };
            child.rotation.z = 0.6;
            child.scale.set(1.35, 0.7, 1);
            nearPoint(child.toGlobal({ x: 0, y: 0, z: 0 }), text.toGlobal(pen), 'animated pivot stays fixed');
            const offsetX = Math.cos(0.6) * 3 * 1.35 - Math.sin(0.6) * 7 * 0.7;
            const offsetY = Math.sin(0.6) * 3 * 1.35 + Math.cos(0.6) * 7 * 0.7;
            const point = { x: raw.x[index] + 3, y: -raw.y[index] + 7, z: 0 };
            const world = text.toGlobal({ x: pen.x + offsetX, y: pen.y + offsetY, z: 0 });
            for (const mesh of child.children) nearPoint(mesh.toGlobal(point), world, 'glyph-local rotation and scale');
            expected.push({ point, world });
          }
          text.update({ text: 'Different', constraints: { anchor: { x: 'right', y: 'bottom' } } });
          glyph.shape();
          text.dispose();
          glyph.shape();
          for (const [index, child] of copies.children.entries())
            for (const mesh of child.children)
              nearPoint(mesh.toGlobal(expected[index].point), expected[index].world, 'source-independent snapshot');
        } finally {
          copies?.dispose();
          decorations?.dispose();
          parent.destroy({ children: true });
          handle.dispose();
          font.dispose();
        }
      });
});

test('a refused paragraph is thrown once by glyph.shape() while its siblings publish', async () => {
  await glyph.init({ wasm: await readFile(shaperWasm) });
  const handle = glyph.handle('pixi3d:refusal', definePixi3DConfig());
  const font = glyph.fontFace(new Blob([await readFile(fontFixture)], { type: 'model/gltf-binary' }), {
    format: bitmap({ strikes: [16] }),
  });
  await font.load();
  const parent = new Container3D();
  try {
    const texts = ['a', 'b', 'c'].map((text) => handle.createText({ font, text }));
    for (const text of texts) parent.addChild(text);
    glyph.shape();
    const culprit = texts[1];
    culprit.measure();
    const paragraph = lastCallArguments('engine_measure_paragraph')[3];
    for (const text of texts) text.text = `${text.text} changed`;
    let dirty = true;
    trapCallsWhen(
      (name, args) =>
        dirty && (name === 'engine_prepare_batch' || (name === 'engine_measure_paragraph' && args[3] === paragraph)),
    );
    // The first frame's batch traps and restarts the engine; the next isolates and refuses the culprit.
    assert.throws(() => glyph.shape(), /trapped and was restarted/u);
    assert.throws(() => glyph.shape(), {
      name: 'GlyphError',
      code: 'engine-failed',
      message: /^Glyph text "b changed" was not drawn: .*trapped/u,
    });
    assert.equal(texts[2].measure().glyphCount, 'c changed'.length, 'the siblings publish');
    texts[0].position.x = 5;
    assert.doesNotThrow(() => glyph.shape(), 'a standing refusal is thrown once');
    dirty = false;
    culprit.text = 'harmless';
    assert.doesNotThrow(() => glyph.shape());
    assert.equal(culprit.measure().glyphCount, 'harmless'.length, 'new input is a new chance');
  } finally {
    trapCallsWhen(undefined);
    parent.destroy({ children: true });
    font.dispose();
    handle.dispose();
  }
});

test('a PixiJS 3D text takes a font stack of FontFace selections and releases its leases', async () => {
  await glyph.init({ wasm: await readFile(shaperWasm) });
  const handle = glyph.handle('pixi3d:face-stack', definePixi3DConfig());
  const hooks = glyph.handle('pixi3d:face-stack-hook-fonts', ThreeConfig);
  const latin = glyph.fontFace(new Blob([await readFile(allRasterFontFixture)], { type: 'model/gltf-binary' }), {
    format: msdf,
  });
  const icons = glyph.fontFace(new Blob([gunzipSync(await readFile(iconSlugFixture))], { type: 'model/gltf-binary' }), {
    format: slug,
  });
  const unloaded = glyph.fontFace(new Blob([await readFile(fontFixture)], { type: 'model/gltf-binary' }), {
    format: bitmap({ strikes: [16] }),
  });
  const fonts = [];
  try {
    await Promise.all([latin.load(), icons.load()]);
    fonts.push(acquireThreeHandleFont(hooks, latin), acquireThreeHandleFont(hooks, icons));
    const columns = (text) => {
      const { glyphCount, glyphIds, glyphFontSlots, x } = text.glyphs();
      return {
        glyphIds: Array.from(glyphIds.subarray(0, glyphCount)),
        glyphFontSlots: Array.from(glyphFontSlots.subarray(0, glyphCount)),
        x: Array.from(x.subarray(0, glyphCount)),
      };
    };
    const stack = createFontStack(latin, icons);
    const fromFaces = handle.createText({ font: stack, text: 'Hello ' });
    const fromFonts = handle.createText({ font: createFontStack(fonts[0], fonts[1]), text: 'Hello ' });
    const fromSpan = handle.createText({ font: latin, text: txt`Hello ${span(icons)``}` });
    const expected = columns(fromFonts);
    assert.deepEqual(columns(fromFaces), expected);
    assert.deepEqual(columns(fromSpan), expected);
    assert.equal(new Set(expected.glyphFontSlots).size, 2);
    assert.equal(fromFaces.font, stack, 'a PixiJS 3D text reads back the font as written');
    glyph.shape();
    assert.ok(fromFaces.children.length >= 2, 'the MSDF and Slug glyphs draw as their own meshes');

    assert.throws(
      () => fromFaces.update({ font: createFontStack(latin, unloaded) }),
      (error) => error instanceof GlyphFontError && error.reason === 'FONT_FACE_FORMAT_NOT_LOADED',
    );
    assert.throws(
      () => fromFaces.update({ font: createFontStack(fonts[0], latin) }),
      (error) => error instanceof GlyphInputError && error.path.join('.') === 'font',
    );
    assert.equal(fromFaces.font, stack, 'a refused font leaves the text as it was');

    const iconLeases = () => immutableFontVariantIdentity(fonts[1]).leases;
    // The twin named the hook Fonts, so it releases only what the engine held; the face stack one lease more.
    const beforeTwin = iconLeases();
    fromFonts.font = latin;
    const engineReleased = beforeTwin - iconLeases();
    const beforeChange = iconLeases();
    fromFaces.font = latin;
    assert.equal(beforeChange - iconLeases(), engineReleased + 1, 'a font change releases the face lease');
    fromSpan.text = 'Hello';
    fromFaces.dispose();
    fromFonts.dispose();
    fromSpan.dispose();
    assert.equal(icons.disposed, false, 'a text never disposes the faces it names');
  } finally {
    for (const font of fonts) font.dispose();
    handle.dispose();
    hooks.dispose();
    latin.dispose();
    icons.dispose();
    unloaded.dispose();
  }
});
