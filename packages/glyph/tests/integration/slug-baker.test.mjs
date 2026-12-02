import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
  createSlugBaker,
  createSlugBakerFromInstance,
  SlugBakeError,
  slugBakerFromCore,
} from '../../dist/bakers/slug.js';
import { validateSlugArtifact } from '../../dist/bakers/slug-validator.js';
import { SLUG_EXTENSION, slugDescriptor, slugDescriptorRasterKey } from '../../dist/internal/slug-contract.js';
import { fingerprint128, fingerprintDomain } from '../../dist/internal/content-digest.js';
import { interShapingFingerprint } from '../support/inter-identity.mjs';
import { slugBakerAbi } from '../../dist/slug-baker-abi.js';
import { slug } from '../../dist/index.js';

const wasmUrl = new URL('../../dist/slug-baker.wasm', import.meta.url);
const fontUrl = new URL('../../../../benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf', import.meta.url);
const shapingFingerprint = interShapingFingerprint;
const progressImports = { env: { pmndrs_glyph_bake_progress() {} } };

async function setup() {
  const [wasm, source] = await Promise.all([readFile(wasmUrl), readFile(fontUrl)]);
  const module = await WebAssembly.compile(wasm);
  const instance = await WebAssembly.instantiate(module, progressImports);
  return {
    source: new Uint8Array(source),
    sourceFingerprint: fingerprint128(source, fingerprintDomain.source),
    module,
    instance,
    core: await createSlugBaker(module),
  };
}

test('ships the generated generic direct/segmented Slug ABI', async () => {
  const { module } = await setup();
  assert.deepEqual(WebAssembly.Module.imports(module), [
    { module: 'env', name: 'pmndrs_glyph_bake_progress', kind: 'function' },
  ]);
  assert.equal(slugBakerAbi.response.magic, 'PMSL');
  assert.equal(slugBakerAbi.segmented.chunkByteLength, 8 * 1024 * 1024);
  assert.deepEqual(slugBakerAbi.versions, {
    generator: '0.0.0',
    ktx2: '0.5.0',
    readFonts: '0.42.1',
    skrifa: '0.45.1',
    slugFormat: 0,
  });
});

test('bakes and validates exact external and embedded Inter Slug resources', async () => {
  const { source, sourceFingerprint, core } = await setup();
  const descriptor = slugDescriptor();
  const rasterKey = slugDescriptorRasterKey();
  const progress = [];
  const baker = slugBakerFromCore(core);
  const input = () => ({
    font: { source, sourceFingerprint, fontFaceIndex: 0, glyphCount: 2937, shapingFingerprint },
    rasterKey,
    packaging: { artifact: 'external' },
    descriptor,
    onProgress(value) {
      progress.push(value);
    },
  });
  const external = await baker.bake(input());
  const embedded = await baker.bake(input());

  assert.equal(external.kind, 'slug');
  assert.equal(external.extension, SLUG_EXTENSION);
  assert.equal(external.version, 0);
  assert.equal(external.report.metadataBytes, 2937 * 40);
  assert.ok(external.report.gpuBytes > 0);
  assert.ok(external.report.pages.length > 0);
  assert.ok(external.report.pages.every((page) => page.format === 'rgba16float'));
  assert.deepEqual(progress[0], {
    stage: 'raster',
    phase: 'rasterizing',
    completed: 0,
    total: 2937,
  });
  assert.deepEqual(progress.at(-1), {
    stage: 'raster',
    phase: 'rasterizing',
    completed: 2937,
    total: 2937,
  });

  const externalRaster = external.artifacts.find(({ role }) => role === 'raster');
  const embeddedRaster = embedded.artifacts.find(({ role }) => role === 'raster');
  assert.ok(externalRaster);
  assert.ok(embeddedRaster);
  // Curves, headers, and references live in the artifact that declares them; a bake never
  // publishes a page as its own file.
  assert.deepEqual(
    external.artifacts.map(({ role }) => role),
    ['raster'],
  );
  assert.deepEqual(
    embedded.artifacts.map(({ role }) => role),
    ['raster'],
  );
  assert.deepEqual(externalRaster.bytes, embeddedRaster.bytes);

  const context = { rasterKey, sourceFingerprint, shapingFingerprint, glyphCount: 2937, glyphIdWidth: 16, descriptor };
  const externalValidated = await validateSlugArtifact(externalRaster.bytes, context);
  const embeddedValidated = await validateSlugArtifact(embeddedRaster.bytes, context);
  assert.deepEqual(embeddedValidated.records, externalValidated.records);
  assert.equal(externalValidated.records.byteLength, 2937 * 40);
  assert.deepEqual(
    embeddedValidated.pages.map(({ curve, headers, references }) => [curve.bytes, headers.bytes, references.bytes]),
    externalValidated.pages.map(({ curve, headers, references }) => [curve.bytes, headers.bytes, references.bytes]),
  );
  for (const page of externalValidated.pages) {
    const ktx = new DataView(page.curve.bytes.buffer, page.curve.bytes.byteOffset);
    assert.equal(ktx.getUint32(12, true), 97);
    assert.equal(ktx.getUint32(16, true), 2);
    assert.equal(page.headers.bytes.byteLength, page.headerWidth * page.headerHeight * 4);
    assert.equal(page.references.bytes.byteLength, page.referenceWidth * page.referenceHeight * 2);
  }
});

test('decodes the row-end curve texels of a 0.1.0 bake to the points a current bake writes', async () => {
  const { source, sourceFingerprint, core } = await setup();
  const rasterKey = slugDescriptorRasterKey();
  const baked = await slugBakerFromCore(core).bake({
    font: { source, sourceFingerprint, fontFaceIndex: 0, glyphCount: 2937, shapingFingerprint },
    rasterKey,
    packaging: { artifact: 'embedded' },
    descriptor: slugDescriptor(),
  });
  const bytes = baked.artifacts.find(({ role }) => role === 'raster').bytes;
  const decode = (artifact) => {
    const { document, views } = glbViews(artifact);
    return slug.decode(
      { handle: 7, sourceFingerprint, shapingFingerprint, glyphCount: 2937 },
      {
        font: 7,
        handle: 11,
        kind: 'slug',
        extension: SLUG_EXTENSION,
        version: 0,
        rasterKey,
        extensionData: document.extensions[SLUG_EXTENSION],
        view: (index) => views[index],
        resource: async ({ bufferView }) => views[bufferView],
        dispose() {},
      },
    );
  };
  const current = await decode(bytes);
  const [page] = current.pages;
  assert.equal(current.pages.length, 1);

  // A curve is the texel a reference names and the first half of the texel after it, and no curve starts on a row's
  // last texel. Where a contour continues past that texel it holds the point the curves on either side share.
  const curves = page.curveBytes;
  const records = new DataView(current.records.buffer, current.records.byteOffset, current.records.byteLength);
  const references = new DataView(page.referenceBytes.buffer, page.referenceBytes.byteOffset);
  const shared = [];
  for (let glyph = 0; glyph < 2937; glyph += 1) {
    const record = glyph * 40;
    if (records.getUint16(record + 8, true) === 0xffff) continue;
    const curveBase = records.getUint32(record + 16, true);
    const referenceBase = records.getUint32(record + 32, true);
    for (let index = 0; index < records.getUint32(record + 36, true); index += 1) {
      const texel = curveBase + references.getUint16((referenceBase + index) * 2, true);
      assert.notEqual(texel % page.curveWidth, page.curveWidth - 1, 'a curve starts on the last texel of a row');
      if (texel % page.curveWidth !== page.curveWidth - 2) continue;
      const end = curves.subarray((texel + 1) * 8, (texel + 2) * 8);
      const next = curves.subarray((texel + 2) * 8, (texel + 2) * 8 + 4);
      // The end point of a contour's last curve has no curve after it to share with.
      if (end.subarray(0, 4).every((value, byte) => value === next[byte])) shared.push(texel + 1);
    }
  }
  assert.ok(shared.length >= 10, `only ${shared.length} contours continue past a row end`);
  assert.ok(
    shared.every((texel) => curves.subarray(texel * 8, texel * 8 + 4).some((value) => value !== 0)),
    'a shared row-end point is (0, 0)',
  );

  // A 0.1.0 bake left those texels zero. Its curves decode to the ones baked now.
  const legacy = bytes.slice();
  const { document, views } = glbViews(legacy);
  const ktx = views[document.extensions[SLUG_EXTENSION].pages[0].curve.variants[0].source.bufferView];
  const level = Number(new DataView(ktx.buffer, ktx.byteOffset).getBigUint64(80, true));
  for (const texel of new Set(shared)) ktx.fill(0, level + texel * 8, level + texel * 8 + 8);
  assert.deepEqual((await decode(legacy)).pages[0].curveBytes, curves);
});

test('surfaces structured identity failures before rasterizing', async () => {
  const { source, core } = await setup();
  assert.throws(
    () =>
      core.bake({
        source,
        request: {
          sourceFingerprint: fingerprint128(source, fingerprintDomain.source),
          fontFaceIndex: 0,
          glyphCount: 2937,
          shapingFingerprint,
          rasterKey: '0'.repeat(32),
          packaging: { artifact: 'external' },
          descriptor: slugDescriptor(),
        },
      }),
    (error) => error instanceof SlugBakeError && error.reason === 'INVALID_IDENTITY',
  );
});

test('releases the source allocation when the request allocation fails', () => {
  const released = [];
  let allocations = 0;
  const core = createSlugBakerFromInstance(
    fakeSlugBakerInstance({
      allocate: () => (++allocations === 1 ? 4096 : 0),
      deallocate: (pointer, length) => released.push([pointer, length]),
    }),
  );
  assert.throws(
    () =>
      core.bake({
        source: new Uint8Array(8),
        request: {
          sourceFingerprint: '0'.repeat(32),
          fontFaceIndex: 0,
          glyphCount: 1,
          shapingFingerprint: '0'.repeat(32),
          rasterKey: '0'.repeat(32),
          packaging: { artifact: 'external' },
          descriptor: slugDescriptor(),
        },
      }),
    /allocation failed/,
  );
  assert.deepEqual(released, [[4096, 8]]);
});

test('copies segmented Slug artifacts in bounded chunks and releases Wasm ownership', () => {
  const artifactBytes = Uint8Array.from({ length: 10 }, (_, index) => index + 1);
  const metadata = {
    rasterKey: '1'.repeat(32),
    kind: 'slug',
    extension: SLUG_EXTENSION,
    version: 0,
    artifacts: [
      {
        role: 'raster',
        id: 'segmented.glb',
        fingerprint: '2'.repeat(32),
        byteOffset: 0,
        byteLength: artifactBytes.byteLength,
      },
    ],
    report: {
      metadataBytes: 40,
      serializedBytes: artifactBytes.byteLength,
      gpuBytes: 8,
      pages: [
        {
          width: 1,
          height: 1,
          format: 'rgba16float',
          gpuBytes: 8,
          source: 'embedded',
          encodedBytes: artifactBytes.byteLength,
        },
      ],
    },
  };
  const metadataBytes = new TextEncoder().encode(JSON.stringify(metadata));
  const metadataPointer = 8192;
  const artifactPointer = 16_384;
  let allocationPointer = 32_768;
  let releases = 0;
  const chunkOffsets = [];
  const instance = fakeSlugBakerInstance({
    allocate(length) {
      const pointer = allocationPointer;
      allocationPointer += length;
      return pointer;
    },
    segmented: {
      status: () => 0,
      metadataPointer: () => metadataPointer,
      metadataByteLength: () => metadataBytes.byteLength,
      artifactCount: () => 1,
      artifactByteLength: () => artifactBytes.byteLength,
      chunkPointer: (_index, offset) => artifactPointer + offset,
      chunkByteLength: (_index, offset) => {
        chunkOffsets.push(offset);
        return Math.min(4, artifactBytes.byteLength - offset);
      },
      release: () => releases++,
    },
  });
  new Uint8Array(instance.exports.memory.buffer, metadataPointer, metadataBytes.byteLength).set(metadataBytes);
  new Uint8Array(instance.exports.memory.buffer, artifactPointer, artifactBytes.byteLength).set(artifactBytes);

  const result = createSlugBakerFromInstance(instance).bake({
    source: new Uint8Array([1]),
    request: {
      sourceFingerprint: '0'.repeat(32),
      fontFaceIndex: 0,
      glyphCount: 1,
      shapingFingerprint: '0'.repeat(32),
      rasterKey: '1'.repeat(32),
      packaging: { artifact: 'embedded' },
      descriptor: slugDescriptor(),
    },
  });

  assert.deepEqual(result.artifacts[0].bytes, artifactBytes);
  assert.deepEqual(chunkOffsets, [0, 4, 8]);
  assert.equal(releases, 1);
});

function glbViews(bytes) {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const jsonLength = data.getUint32(12, true);
  const document = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)));
  const binaryStart = 20 + jsonLength + 8;
  return {
    document,
    views: document.bufferViews.map(({ byteOffset = 0, byteLength }) =>
      bytes.subarray(binaryStart + byteOffset, binaryStart + byteOffset + byteLength),
    ),
  };
}

function fakeSlugBakerInstance({ allocate = () => 0, deallocate = () => undefined, segmented = {} } = {}) {
  return {
    exports: {
      memory: new WebAssembly.Memory({ initial: 1 }),
      pmndrs_glyph_slug_alloc: allocate,
      pmndrs_glyph_slug_dealloc: deallocate,
      pmndrs_glyph_slug_bake: () => 0,
      pmndrs_glyph_slug_bake_result_len: () => 0,
      pmndrs_glyph_slug_segmented_status: segmented.status ?? (() => -1),
      pmndrs_glyph_slug_segmented_metadata_ptr: segmented.metadataPointer ?? (() => 0),
      pmndrs_glyph_slug_segmented_metadata_len: segmented.metadataByteLength ?? (() => 0),
      pmndrs_glyph_slug_segmented_artifact_count: segmented.artifactCount ?? (() => 0),
      pmndrs_glyph_slug_segmented_artifact_len: segmented.artifactByteLength ?? (() => 0),
      pmndrs_glyph_slug_segmented_chunk_ptr: segmented.chunkPointer ?? (() => 0),
      pmndrs_glyph_slug_segmented_chunk_len: segmented.chunkByteLength ?? (() => 0),
      pmndrs_glyph_slug_segmented_release: segmented.release ?? (() => undefined),
    },
  };
}
