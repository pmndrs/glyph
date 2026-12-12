import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { glyph } from '@pmndrs/glyph';
import { techniqueProgram } from '../../dist/config/codec-program.js';
import { id } from '../../dist/config/codec.js';
import { defineRasterResourceId, defineRasterFormat } from '../../dist/config/raster-format.js';
import { registerRasterCodec } from '../../dist/config/raster.js';
import { defineTechniqueSchema } from '../../dist/config/schema.js';
import {
  createImmutableFontBacking,
  createImmutableFontLease,
  createImmutableFontVariant,
} from '../../dist/loaded-font.js';
import { FontRegistry } from '../../dist/loader.js';
import {
  bufferWrites,
  commitBufferMutations,
  markStorageAttributeUpdated,
  transformAttribute,
} from '../../dist/three/internal/host-buffer.js';
import { registerThreeRasterProgram, ThreeConfig } from '../../dist/three.js';
import { indexedQuadGeometry } from '../support/portable-geometry.mjs';
import * as THREE from 'three/webgpu';

const fixtureUrl = new URL('../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb', import.meta.url);
const ORIGIN_BUFFER_ID = id.buffer('test.three-supplied-geometry/origin');

const suppliedGeometryTechnique = defineRasterFormat({
  id: 'test.three-supplied-geometry',
  kind: 'test',
  extension: 'TEST_three_supplied_geometry',
  version: 0,
  textEffects: [],
  descriptor: () => ({}),
  async decode() {
    return {};
  },
  dispose() {},
});

const suppliedGeometrySchema = defineTechniqueSchema({
  technique: suppliedGeometryTechnique.id,
  scope: 'glyph',
  binding: {},
  buffers: { origin: { id: ORIGIN_BUFFER_ID, scalar: 'f32', lanes: ['x', 'y'] } },
  resources: {
    mesh: {
      kind: 'geometry',
      attributes: [
        { semantic: 'position', componentType: 'f32', components: 3 },
        { semantic: 'uv', componentType: 'f32', components: 2 },
      ],
    },
  },
  glyphOrigin: { buffer: 'origin' },
  render: { resource: 'mesh', geometry: { kind: 'quad', resource: 'mesh', coordinates: 'unit-square' } },
});

const suppliedGeometryCodec = registerRasterCodec({
  raster: suppliedGeometryTechnique,
  schema: suppliedGeometrySchema,
  codecBody() {
    const program = techniqueProgram(suppliedGeometrySchema);
    return program.compile({ origin: [program.semantics.inlineOrigin, program.semantics.blockOrigin] });
  },
  compileFont(compiler) {
    const { resource, geometry } = compiler.font.data;
    compiler.retain('mesh', resource, geometry);
    return compiler.compile({ strikes: [0], resource: () => resource });
  },
});

registerThreeRasterProgram({
  codec: suppliedGeometryCodec,
  variant: {
    id: 'test-tsl',
    language: 'tsl',
    buffers: { origin: { scalar: 'f32', vectorWidth: 2 } },
    resources: { mesh: { kind: 'geometry' } },
    outputs: { position: 'vec3' },
    geometry: suppliedGeometrySchema.render.geometry,
    createMaterial() {
      return new THREE.MeshBasicNodeMaterial();
    },
  },
});

await glyph.init();

test('sparse detached writes cap upload-range bookkeeping', () => {
  const attribute = new THREE.StorageInstancedBufferAttribute(new Float32Array(160 * 16), 4);
  for (let record = 0; record < 80; record += 2) markStorageAttributeUpdated(attribute, record * 16, 16);
  assert.ok(attribute.updateRanges.length <= 32);
  const coveredStart = Math.min(...attribute.updateRanges.map((range) => range.start));
  const coveredEnd = Math.max(...attribute.updateRanges.map((range) => range.start + range.count));
  assert.equal(coveredStart, 0);
  assert.ok(coveredEnd >= 79 * 16);
  attribute.dispose();
});

test('ranges recorded past the cap fold to their envelope before the next write merges', () => {
  const attribute = new THREE.StorageInstancedBufferAttribute(new Float32Array(4096 * 16), 4);
  // A host that is not uploading never clears ranges; these stand for what other writers left pending.
  for (let record = 0; record < 4000; record += 2) attribute.addUpdateRange(record * 16, 16);
  markStorageAttributeUpdated(attribute, 4050 * 16, 16);
  assert.ok(attribute.updateRanges.length <= 32);
  const coveredStart = Math.min(...attribute.updateRanges.map((range) => range.start));
  const coveredEnd = Math.max(...attribute.updateRanges.map((range) => range.start + range.count));
  assert.equal(coveredStart, 0);
  assert.equal(coveredEnd, 4051 * 16);
  attribute.dispose();
});

test('a texture-backed storage attribute keeps no update ranges', () => {
  const attribute = new THREE.StorageInstancedBufferAttribute(new Float32Array(160 * 16), 4);
  attribute.addUpdateRange(0, 16);
  const texture = { needsUpdate: false };
  attribute.pbo = texture;
  const version = attribute.version;
  for (let record = 0; record < 160; record += 2) markStorageAttributeUpdated(attribute, record * 16, 16);
  assert.equal(attribute.updateRanges.length, 0);
  assert.equal(texture.needsUpdate, true);
  assert.ok(attribute.version > version);
  attribute.dispose();
});

test('retained storage uses version-driven uploads and repacks a detached vec3 upload view', () => {
  const transforms = transformAttribute(2);
  assert.equal(transforms.usage, THREE.StreamDrawUsage);

  const array = new Float32Array([1, 2, 3, 4, 5, 6]);
  const attribute = new THREE.StorageInstancedBufferAttribute(array, 3);
  attribute.setUsage(THREE.StreamDrawUsage);
  attribute.itemSize = 4;
  attribute.array = new Float32Array([1, 2, 3, 0, 4, 5, 6, 0]);
  const buffer = {
    binding: {},
    storageKey: 'vec3-test',
    codecBufferId: ORIGIN_BUFFER_ID,
    threeAttributeName: '_pmndrsGlyph_vec3-test',
    scalarType: 'f32',
    vectorWidth: 3,
    capacityRecords: 2,
    array,
    attribute,
    writes: bufferWrites(),
  };
  const payload = new Uint8Array(new Float32Array([40, 50, 60]).buffer);
  commitBufferMutations({
    operations: [{ kind: 'write', buffer, destinationOffset: 12, payload }],
    uploads: [{ buffer, start: 12, end: 24 }],
  });

  assert.deepEqual([...array], [1, 2, 3, 40, 50, 60]);
  assert.deepEqual([...attribute.array], [1, 2, 3, 0, 40, 50, 60, 0]);
  assert.deepEqual(attribute.updateRanges, [{ start: 4, count: 4 }]);
  assert.equal(attribute.version, 1);

  transforms.dispose();
  attribute.dispose();
});

test('a custom Three technique realizes supplied geometry through GlyphConfig', async (t) => {
  const registry = new FontRegistry();
  const registered = await registry.registerAsset(await readFile(fixtureUrl));
  const backing = createImmutableFontBacking(registered);
  const resource = defineRasterResourceId('test/three-supplied-geometry/mesh');
  const geometry = indexedQuadGeometry();
  const font = fontVariant(backing, resource, geometry);
  const invalidGeometry = indexedQuadGeometry();
  invalidGeometry.accessors[0].components = 2;
  const invalidFont = fontVariant(
    backing,
    defineRasterResourceId('test/three-supplied-geometry/invalid'),
    invalidGeometry,
  );
  const three = glyph.handle('three:renderer-extension:supplied-geometry', ThreeConfig);
  t.after(() => three.dispose());

  assert.throws(() => three.createText({ font: invalidFont, text: 'invalid' }), /vertex input "position" needs f32x3/u);

  const scene = new THREE.Scene();
  const text = three.createText({ font, text: '12345', style: { fontSize: 16 } });
  scene.add(text);
  const [pendingCopy] = text.split();
  t.after(() => pendingCopy.dispose());
  assert.equal(text.commitState().status, 'pending');
  assert.equal(pendingCopy.count, 5);
  assert.ok(pendingCopy.measurements.every((measurement) => measurement.geometry.kind === 'supplied'));
  const copiedGeometry = pendingCopy.measurements.map((measurement) => measurement.geometry);
  scene.updateMatrixWorld(true);
  const [publishedCopy] = text.split();
  t.after(() => publishedCopy.dispose());
  assert.deepEqual(
    publishedCopy.measurements.map((measurement) => measurement.geometry),
    copiedGeometry,
  );
  const retainedDraw = scene.getObjectByName('@pmndrs/glyph:anonymous')?.children.find((child) => child.isMesh);
  assert.ok(retainedDraw);
  assert.equal(retainedDraw.geometry.instanceCount, 5);
  assert.deepEqual([...retainedDraw.geometry.index.array], [0, 1, 2, 0, 2, 3]);
  assert.deepEqual([...retainedDraw.geometry.getAttribute('position').array], [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]);
  assert.deepEqual([...retainedDraw.geometry.getAttribute('uv').array], [0, 0, 1, 0, 1, 1, 0, 1]);

  text.text = '12';
  scene.updateMatrixWorld(true);
  assert.equal(
    scene.getObjectByName('@pmndrs/glyph:anonymous')?.children.find((child) => child.isMesh),
    retainedDraw,
  );
  assert.equal(retainedDraw.geometry.instanceCount, 2);

  text.dispose();
  invalidFont.dispose();
  font.dispose();
});

function fontVariant(backing, resource, geometry) {
  return createImmutableFontLease(
    createImmutableFontVariant({
      backing,
      format: suppliedGeometryTechnique,
      raster: { dispose() {} },
      data: { resource, geometry },
    }),
  );
}
