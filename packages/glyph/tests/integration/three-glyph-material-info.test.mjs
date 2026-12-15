/**
 * What a caller's Three material learns about each glyph: `glyphIndex` and `glyphOrigin`. Every record a draw holds
 * must carry the index `Text.glyphs()` reports its glyph at and that glyph's pen origin, for every raster format.
 */
import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import { readFile } from 'node:fs/promises';
import test, { after } from 'node:test';

import { createFontLibrary } from '../../dist/loader.js';
import { bitmap, msdf, slug } from '@pmndrs/glyph';
import { defineTextMaterial, defineThreeConfig as defineStableThreeConfig } from '@pmndrs/glyph/three';
import { defineThreeConfig as defineTypeGpuThreeConfig } from '@pmndrs/glyph/three/typegpu';
import * as TSL from 'three/tsl';
import * as THREE from 'three/webgpu';

import { compileNodeMaterialBackends } from '../support/node-material-shaders.mjs';
import { threeSystemBuffers } from '../../dist/three/codec.js';
import { drawnGlyphInfo } from '../support/three-glyph-info.mjs';
import { createThreeTestHandle } from '../support/three-handle.mjs';
import { assertCommitted } from '../support/three-render.mjs';

const fixtures = new URL('../../../../benches/fixtures/rendering/', import.meta.url);
const baked = async (file) => {
  const bytes = await readFile(new URL(file, fixtures));
  return { baked: { bytes: file.endsWith('.gz') ? gunzipSync(bytes) : bytes } };
};
/** Amiri shapes Arabic and applies `liga` to Latin f-pairs; Inter is the second font of a mixed text. */
const SOURCES = {
  'pmndrs.bitmap': {
    raster: bitmap({ strikes: [16] }),
    amiri: 'amiri-bitmap-16.font.glb',
    inter: 'inter-bitmap-16.font.glb',
  },
  'pmndrs.msdf': { raster: msdf, amiri: 'amiri-mtsdf.font.glb.gz', inter: 'inter-mtsdf.font.glb.gz' },
  'pmndrs.slug': { raster: slug, amiri: 'amiri-slug.font.glb.gz', inter: 'inter-slug.font.glb.gz' },
};
/** One font per fixture for the file's lifetime; the Amiri MSDF artifact is larger than the default loader limit. */
const library = createFontLibrary({ maxArtifactBytes: 128 * 1024 * 1024 });
const loaded = new Map();
after(() => library.dispose());
function fixtureFont(format, name) {
  const key = `${format}:${name}`;
  let cached = loaded.get(key);
  if (cached === undefined) {
    const source = SOURCES[format];
    cached = baked(source[name]).then((input) => library.loadFont(input, source.raster));
    loaded.set(key, cached);
  }
  return cached;
}
const FORMATS = Object.fromEntries(
  Object.keys(SOURCES).map((format) => [
    format,
    { amiri: () => fixtureFont(format, 'amiri'), inter: () => fixtureFont(format, 'inter') },
  ]),
);
/** Glyph info is published only by a handle that asks for it. */
const FACTS_CONFIG = defineStableThreeConfig({ glyphInfo: true });

/** A material that changes nothing and keeps every context it was given. */
function recordingMaterial() {
  const contexts = [];
  const material = defineTextMaterial((context) => {
    contexts.push(context);
    return context.createDefaultMaterial();
  });
  return { contexts, material };
}

function mount(three, options) {
  const scene = new THREE.Scene();
  const label = three.createText(options);
  scene.add(label);
  scene.updateMatrixWorld();
  assertCommitted(label);
  return { label, scene };
}

/**
 * Holds every drawn record to the inspection: its index is the position of its stable identity in `glyphs()`, and its
 * origin is that glyph's pen origin. Returns one entry per glyph in index order, with its inspection columns beside it.
 */
function assertInfoMatchesInspection(object, contexts, layout, where) {
  const glyphContext = contexts.find((context) => context.kind === 'glyph');
  assert.ok(glyphContext, `${where}: a glyph draw must reach the material factory`);
  const info = drawnGlyphInfo(object, glyphContext.glyphOrigin);
  const indexOf = new Map([...layout.glyphStableIds].map((stableId, index) => [stableId, index]));
  assert.equal(indexOf.size, layout.glyphCount, `${where}: stable identities are distinct`);
  for (const entry of info) {
    const expected = indexOf.get(entry.stableId);
    assert.notEqual(expected, undefined, `${where}: record ${entry.stableId} is a glyph of the inspection`);
    assert.equal(entry.index, expected, `${where}: glyph index of stable glyph ${entry.stableId}`);
    assert.ok(Math.abs(entry.x - layout.x[expected]) < 1e-3, `${where}: origin x of glyph ${expected}`);
    assert.ok(Math.abs(entry.y - layout.y[expected]) < 1e-3, `${where}: origin y of glyph ${expected}`);
  }
  const drawn = info.toSorted((left, right) => left.index - right.index);
  assert.deepEqual(
    drawn.map((entry) => entry.index),
    [...new Set(drawn.map((entry) => entry.index))],
    `${where}: no two records share an index`,
  );
  return drawn.map((entry) => ({
    ...entry,
    cluster: layout.clusters[entry.index],
    level: layout.glyphBidiLevels[entry.index],
  }));
}

for (const [format, fonts] of Object.entries(FORMATS)) {
  test(`${format}: an edit that shifts later glyphs republishes their indices`, async (t) => {
    const three = await createThreeTestHandle(t, FACTS_CONFIG);
    const font = await fonts.amiri();
    const { contexts, material } = recordingMaterial();
    const lines = ['first line', 'second line', 'third line', 'fourth line'];
    const { label, scene } = mount(three, { font, material, text: lines.join('\n') });
    const { glyphCount } = label.glyphs();
    assertInfoMatchesInspection(label.parent, contexts, label.glyphs(), `${format} before`);
    // One more blank on the first line: every later glyph keeps its record and its place but moves one index on.
    label.set({ text: ['first  line', ...lines.slice(1)].join('\n') });
    scene.updateMatrixWorld();
    assertCommitted(label);
    const spaced = label.glyphs();
    assert.equal(spaced.glyphCount, glyphCount + 1);
    assertInfoMatchesInspection(label.parent, contexts, spaced, `${format} after a blank`);
    label.replace(0, 6, '');
    scene.updateMatrixWorld();
    assertCommitted(label);
    assertInfoMatchesInspection(label.parent, contexts, label.glyphs(), `${format} after a deletion`);
    label.dispose();
  });
}

const UNDERLINE = { decoration: { underline: true, color: '#ff0088' } };

test('a handle that does not ask for glyph info publishes neither lane and refuses a material that reads one', async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await FORMATS['pmndrs.bitmap'].amiri();
  const { contexts, material } = recordingMaterial();
  const { label, scene } = mount(three, { font, material, text: 'Ab' });
  const draw = scene.getObjectByName('@pmndrs/glyph:anonymous').children.find((child) => child.isMesh);
  assert.equal(draw.geometry.getAttribute(`_pmndrsGlyph_${threeSystemBuffers.glyphInfo.id}`), undefined);
  const [context] = contexts;
  assert.equal(context.kind, 'glyph');
  assert.throws(() => context.glyphIndex, /glyphIndex.*defineThreeConfig\(\{ glyphInfo: true \}\)/);
  assert.throws(() => context.glyphOrigin, /glyphOrigin.*defineThreeConfig\(\{ glyphInfo: true \}\)/);
  assert.throws(() => defineStableThreeConfig({ glyphInfo: 1 }), /glyphInfo must be a boolean/);
  label.dispose();
});

const shaderConfigs = { stable: defineStableThreeConfig, typegpu: defineTypeGpuThreeConfig };

/** WebGPU's default `maxStorageBuffersPerShaderStage`, which a draw's vertex stage must fit without asking for more. */
const MAX_VERTEX_STORAGE_BUFFERS = 8;

for (const shaders of ['stable', 'typegpu']) {
  for (const transformMode of ['direct', 'indexed']) {
    test(`one expression of the glyph info draws glyphs and their decorations: ${shaders} shaders, ${transformMode} transforms`, async (t) => {
      const three = await createThreeTestHandle(t, shaderConfigs[shaders]({ transformMode, glyphInfo: true }));
      for (const [format, fonts] of Object.entries(FORMATS)) {
        const font = await fonts.amiri();
        const kinds = [];
        // Written once, with no branch on what is drawn: `float()` takes a glyph's uint and a decoration's float.
        const wave = defineTextMaterial((context) => {
          kinds.push(context.kind);
          const value = context.createDefaultMaterial();
          const { glyphIndex, glyphOrigin, position } = context;
          const lift = TSL.float(glyphIndex).mul(0.4375).sin().mul(3.25).add(glyphOrigin.x.mul(0.15625));
          value.positionNode = position.add(TSL.vec3(0, lift, 0));
          value.colorNode = TSL.vec3(
            TSL.float(glyphIndex).mul(0.1).fract(),
            glyphOrigin.x.fract(),
            glyphOrigin.y.fract(),
          );
          return value;
        });
        const scene = new THREE.Scene();
        const label = three.createText({ font, material: wave, text: 'Ab cd', style: UNDERLINE });
        scene.add(label);
        scene.updateMatrixWorld();
        assertCommitted(label);
        assert.deepEqual(kinds.toSorted(), ['decoration', 'glyph'], `${format}: the factory draws both`);
        const draws = scene.getObjectByName('@pmndrs/glyph:anonymous')?.children.filter((child) => child.isMesh) ?? [];
        assert.equal(draws.length, 2, `${format}: a glyph and a decoration draw`);
        for (const draw of draws) {
          const kind = draw.userData.pmndrsGlyphPrimitiveKind;
          const where = `${format} ${kind} ${shaders} ${transformMode}`;
          const stages = compileNodeMaterialBackends(draw, { scene });
          for (const [backend, { vertex, fragment }] of Object.entries(stages)) {
            assert.ok(
              vertex.includes('0.4375') && vertex.includes('3.25') && vertex.includes('0.15625'),
              `${where} ${backend}: the displacement reaches the vertex stage`,
            );
            for (const source of [vertex, fragment]) {
              assert.doesNotMatch(source, /null\./, `${where} ${backend} lowered a builtin to null`);
              assert.doesNotMatch(source, /,\s*\)/, `${where} ${backend} lowered a builtin to an empty argument`);
            }
          }
          if (kind === 'glyph') {
            // A glyph's index reaches the fragment stage flat.
            assert.match(
              stages.webgpu.fragment,
              /@interpolate\(\s*flat[^)]*\)[^;]*:\s*u32/,
              `${where} WGSL flat index`,
            );
            assert.match(stages.webgl2.fragment, /flat in uint /, `${where} GLSL flat index`);
          } else {
            // A decoration's is the mix of its two ends along the rectangle, interpolated like a position.
            assert.match(stages.webgpu.vertex, /mix\s*\(/, `${where} WGSL mixes the rectangle's two indices`);
            assert.match(stages.webgl2.vertex, /mix\s*\(/, `${where} GLSL mixes the rectangle's two indices`);
          }
          const storageBuffers = stages.webgpu.vertex.match(/var<storage/g)?.length ?? 0;
          assert.ok(
            storageBuffers <= MAX_VERTEX_STORAGE_BUFFERS,
            `${where}: ${storageBuffers} vertex storage buffers exceed WebGPU's default ${MAX_VERTEX_STORAGE_BUFFERS}`,
          );
          if (kind === 'decoration') {
            // The rectangle and its info, plus the transform index and table in indexed mode; the paint is read
            // by the fragment stage.
            assert.equal(storageBuffers, transformMode === 'indexed' ? 4 : 2, `${where}: vertex storage buffers`);
          }
        }
        label.dispose();
      }
    });
  }
}

for (const shaders of ['stable', 'typegpu']) {
  for (const transformMode of ['direct', 'indexed']) {
    test(`a displacement by position moves a decoration with its glyphs: ${shaders} shaders, ${transformMode} transforms`, async (t) => {
      const three = await createThreeTestHandle(t, shaderConfigs[shaders]({ transformMode }));
      for (const [format, fonts] of Object.entries(FORMATS)) {
        const font = await fonts.amiri();
        const kinds = [];
        // One function of position, written once, for whatever the factory is asked to draw.
        const displaced = defineTextMaterial((context) => {
          kinds.push(context.kind);
          const value = context.createDefaultMaterial();
          value.positionNode = context.position.add(TSL.vec3(0, context.position.x.mul(0.4375).sin().mul(3.25), 0));
          return value;
        });
        const scene = new THREE.Scene();
        const options = { font, text: 'Ab', style: { decoration: { underline: true, color: '#ff0088' } } };
        const label = three.createText({ ...options, material: displaced });
        const plain = three.createText(options);
        scene.add(label, plain);
        scene.updateMatrixWorld();
        assertCommitted(label);
        assert.deepEqual(kinds.toSorted(), ['decoration', 'glyph'], `${format}: the factory draws both`);
        const draws = scene.getObjectByName('@pmndrs/glyph:anonymous')?.children.filter((child) => child.isMesh) ?? [];
        assert.equal(draws.length, 4, `${format}: a glyph and a decoration draw per text`);
        let moved = 0;
        for (const draw of draws) {
          const { webgpu, webgl2 } = compileNodeMaterialBackends(draw, { scene });
          // The displacement's two constants reach the vertex stage of exactly the draws the factory made.
          const carries = [webgpu.vertex, webgl2.vertex].map(
            (source) => source.includes('0.4375') && source.includes('3.25') && /sin\s*\(/.test(source),
          );
          assert.equal(carries[0], carries[1], `${format}: both backends agree`);
          moved += carries[0] ? 1 : 0;
        }
        assert.equal(moved, 2, `${format}: the glyph draw and the decoration draw carry the same displacement`);
        label.dispose();
        plain.dispose();
      }
    });
  }
}
