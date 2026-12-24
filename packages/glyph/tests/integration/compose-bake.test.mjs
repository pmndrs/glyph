import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test, { before } from 'node:test';

import { createFontBaker } from '@pmndrs/glyph/bake';
import { validateFontArtifact } from '@pmndrs/glyph/bake';
import { bitmapBakerFromCore, createBitmapBaker } from '@pmndrs/glyph/bakers/bitmap';
import { validateBitmapArtifact } from '../../dist/bakers/bitmap-validator.js';
import { BakeCompositionError, composeFontBake } from '../../dist/internal/compose-bake.js';
import { fingerprint128, fingerprintDomain } from '../../dist/internal/content-digest.js';
import { compatibilityFingerprint } from '../../dist/internal/raster-identity.js';
import { bitmapDescriptor, bitmapRasterKey } from '../../dist/internal/bitmap-contract.js';
import { parseGlb } from '../../dist/font-baker/validator.js';
import { readInterPrepared } from '../support/inter-identity.mjs';

let core;
let bitmapEmbedded;
let bitmapExternal;
let context;
let golden;

before(async () => {
  const [{ source, droppedLayoutFeatures }, fontWasm, bitmapWasm, goldenBytes] = await Promise.all([
    readInterPrepared(),
    readFile(new URL('../../dist/font-baker.wasm', import.meta.url)),
    readFile(new URL('../../dist/bitmap-baker.wasm', import.meta.url)),
    readFile(new URL('../fixtures/inter-bitmap-v0.json', import.meta.url)),
  ]);
  golden = JSON.parse(goldenBytes);
  const fontBaker = await createFontBaker(fontWasm);
  const sourceFingerprint = fingerprint128(source, fingerprintDomain.source);
  core = fontBaker.bake({ source, descriptor: { formatVersion: 0, fontFaceIndex: 0, droppedLayoutFeatures } });
  const coreValidation = await validateFontArtifact(core.artifacts[0].bytes);
  const descriptor = bitmapDescriptor({ strikes: [16] });
  const rasterKey = bitmapRasterKey({ strikes: [16] });
  context = {
    rasterKey,
    sourceFingerprint: coreValidation.sourceFingerprint,
    shapingFingerprint: coreValidation.shapingFingerprint,
    glyphCount: coreValidation.glyphCount,
    glyphIdWidth: 16,
    descriptor,
  };
  const bitmapBaker = bitmapBakerFromCore(await createBitmapBaker(bitmapWasm));
  const font = {
    source,
    sourceFingerprint,
    fontFaceIndex: 0,
    glyphCount: coreValidation.glyphCount,
    shapingFingerprint: coreValidation.shapingFingerprint,
  };
  [bitmapEmbedded, bitmapExternal] = await Promise.all([
    bitmapBaker.bake({
      font,
      rasterKey,
      packaging: { artifact: 'embedded' },
      descriptor,
    }),
    bitmapBaker.bake({
      font,
      rasterKey,
      packaging: { artifact: 'external' },
      descriptor,
    }),
  ]);
});

test('deterministically embeds a companion while preserving both validated payloads', async () => {
  const input = [{ raster: bitmapEmbedded, packaging: { artifact: 'embedded' } }];
  const first = await composeFontBake(core, input);
  const second = await composeFontBake(core, input);
  assert.deepEqual(second, first);
  assert.deepEqual(
    first.artifacts.map(({ role }) => role),
    ['font'],
  );
  assert.deepEqual(summarize(first), golden.composed.embedded);

  const [bareFont, combinedFont, splitBitmap, combinedBitmap] = await Promise.all([
    validateFontArtifact(core.artifacts[0].bytes),
    validateFontArtifact(first.artifacts[0].bytes),
    validateBitmapArtifact(bitmapEmbedded.artifacts[0].bytes, context),
    validateBitmapArtifact(first.artifacts[0].bytes, context),
  ]);
  assert.deepEqual(combinedFont.shapingProgram, bareFont.shapingProgram);
  assert.deepEqual(combinedFont.glyphExtents, bareFont.glyphExtents);
  assert.deepEqual(combinedBitmap.strikes[0].records, splitBitmap.strikes[0].records);
  assert.deepEqual(combinedBitmap.strikes[0].pages[0].bytes, splitBitmap.strikes[0].pages[0].bytes);
  assert.deepEqual(combinedFont.document.extensions.PMNDRS_font.rasters, [
    {
      rasterKey: context.rasterKey,
      kind: 'bitmap',
      extension: 'PMNDRS_font_bitmap',
      version: 0,
      source: { type: 'embedded' },
    },
  ]);
});

test('carries what a raster baker warned about into the composed result', async () => {
  const warning = { code: 'RASTER_NOTE', message: 'something its author should know', path: '/glyphs/7' };
  const composed = await composeFontBake(core, [
    { raster: { ...bitmapEmbedded, warnings: [warning] }, packaging: { artifact: 'embedded' } },
  ]);
  assert.deepEqual(composed.warnings, [...core.warnings, warning]);
  const silent = await composeFontBake(core, [{ raster: bitmapEmbedded, packaging: { artifact: 'embedded' } }]);
  assert.deepEqual(silent.warnings, core.warnings);
  assert.deepEqual(composed.artifacts, silent.artifacts);
});

test('preserves the exact shaping-only artifact for the identity-neutral empty raster set', async () => {
  const result = await composeFontBake(core, []);
  assert.deepEqual(summarize(result), golden.composed.empty);
  assert.deepEqual(result.artifacts, core.artifacts);
  assert.deepEqual(result.report.rasters, []);
  const font = await validateFontArtifact(result.artifacts[0].bytes);
  assert.deepEqual(font.document.extensions.PMNDRS_font.rasters, []);
});

test('rebases opaque buffer-view references for multiple distinct embedded extensions', async () => {
  const custom = customRaster(bitmapEmbedded, '1'.repeat(32), 'STUDIO_font_custom');
  const result = await composeFontBake(core, [
    { raster: bitmapEmbedded, packaging: { artifact: 'embedded' } },
    { raster: custom, packaging: { artifact: 'embedded' } },
  ]);
  const parsed = parseGlb(result.artifacts[0].bytes);
  const customData = parsed.document.extensions.STUDIO_font_custom;
  assert.equal(customData.strikes[0].recordBufferView, 5);
  assert.equal(customData.strikes[0].pages[0].variants[0].source.bufferView, 6);
  assert.deepEqual(
    parsed.document.extensions.PMNDRS_font.rasters.map(({ source }) => source),
    [{ type: 'embedded' }, { type: 'embedded' }],
  );
  await validateFontArtifact(result.artifacts[0].bytes);
  await validateBitmapArtifact(result.artifacts[0].bytes, context);
});

test('emits an external companion that carries every page inside it', async () => {
  // The Node bake names a companion from its core font, and the golden pins that same name.
  const result = await composeFontBake(core, [
    { raster: bitmapExternal, packaging: { artifact: 'external' }, companionName: 'Inter-Regular.bitmap.glb' },
  ]);
  assert.deepEqual(summarize(result), golden.composed.external);
  // A companion is one file: pages travel inside it, never beside it.
  assert.deepEqual(
    result.artifacts.map(({ role }) => role),
    ['font', 'raster'],
  );
  const font = await validateFontArtifact(result.artifacts[0].bytes);
  assert.deepEqual(font.document.extensions.PMNDRS_font.rasters, [
    {
      rasterKey: context.rasterKey,
      kind: 'bitmap',
      extension: 'PMNDRS_font_bitmap',
      version: 0,
      source: { type: 'external', uri: 'Inter-Regular.bitmap.glb' },
    },
  ]);
  await validateBitmapArtifact(result.artifacts[1].bytes, context);
  assert.deepEqual(
    result.report.transport,
    result.artifacts.map(({ id, bytes }) => ({
      artifactId: id,
      format: 'raw',
      bytes: bytes.byteLength,
    })),
  );
});

test('rejects tampered artifacts, reciprocal mismatches, and duplicate raster keys', async () => {
  const tampered = structuredClone(bitmapEmbedded);
  tampered.artifacts[0].bytes = tampered.artifacts[0].bytes.slice();
  tampered.artifacts[0].bytes[tampered.artifacts[0].bytes.byteLength - 1] ^= 1;
  await assert.rejects(
    composeFontBake(core, [{ raster: tampered, packaging: { artifact: 'embedded' } }]),
    (error) => error instanceof BakeCompositionError && error.reason === 'ARTIFACT_FINGERPRINT',
  );

  await assert.rejects(
    composeFontBake(core, [
      {
        raster: { ...bitmapEmbedded, rasterKey: '0'.repeat(32) },
        packaging: { artifact: 'embedded' },
      },
    ]),
    (error) => error instanceof BakeCompositionError && error.reason === 'RASTER_RECIPROCAL_IDENTITY',
  );

  for (const warnings of ['note', [null], [{ code: 'NOTE' }], [{ code: 'NOTE', message: 'm', path: 7 }]]) {
    await assert.rejects(
      composeFontBake(core, [{ raster: { ...bitmapEmbedded, warnings }, packaging: { artifact: 'embedded' } }]),
      (error) => error instanceof BakeCompositionError && error.reason === 'RASTER_WARNINGS',
      JSON.stringify(warnings),
    );
  }

  await assert.rejects(
    composeFontBake(core, [
      { raster: bitmapEmbedded, packaging: { artifact: 'embedded' } },
      { raster: bitmapEmbedded, packaging: { artifact: 'external' } },
    ]),
    (error) => error instanceof BakeCompositionError && error.reason === 'RASTER_KEY_DUPLICATE',
  );
});

function customRaster(source, rasterKey, extension) {
  const main = source.artifacts[0];
  const parsed = parseGlb(main.bytes);
  const document = structuredClone(parsed.document);
  const data = document.extensions.PMNDRS_font_bitmap;
  delete document.extensions.PMNDRS_font_bitmap;
  data.rasterKey = rasterKey;
  // The digest folds in identity this helper is rewriting, so it has to be restamped; leaving the
  // bitmap raster's value here is exactly the mismatch composition is meant to reject.
  data.fingerprint = compatibilityFingerprint({
    glyphCount: context.glyphCount,
    glyphIdWidth: context.glyphIdWidth,
    kind: 'studio.custom',
    rasterKey,
    shaping: context.shapingFingerprint,
    source: context.sourceFingerprint,
    version: 0,
  });
  document.extensions[extension] = data;
  document.extensionsUsed = [extension];
  document.extensionsRequired = [extension];
  const bytes = encodeGlb(document, parsed.bin.subarray(0, parsed.declaredBinLength));
  const fingerprint = fingerprint128(bytes, fingerprintDomain.artifact);
  return {
    ...source,
    rasterKey,
    kind: 'studio.custom',
    extension,
    artifacts: [{ ...main, id: 'studio-custom.glb', bytes, fingerprint }],
  };
}

function encodeGlb(document, binary) {
  const json = new TextEncoder().encode(JSON.stringify(document));
  const jsonLength = align4(json.byteLength);
  const binaryLength = align4(binary.byteLength);
  const output = new Uint8Array(28 + jsonLength + binaryLength);
  output.fill(0x20, 20, 20 + jsonLength);
  const view = new DataView(output.buffer);
  view.setUint32(0, 0x4654_6c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, output.byteLength, true);
  view.setUint32(12, jsonLength, true);
  view.setUint32(16, 0x4e4f_534a, true);
  output.set(json, 20);
  const binaryHeader = 20 + jsonLength;
  view.setUint32(binaryHeader, binaryLength, true);
  view.setUint32(binaryHeader + 4, 0x004e_4942, true);
  output.set(binary, binaryHeader + 8);
  return output;
}

function align4(value) {
  const remainder = value % 4;
  return remainder === 0 ? value : value + 4 - remainder;
}

function summarize(result) {
  return {
    artifacts: result.artifacts.map(({ role, id, bytes, fingerprint }) => ({
      role,
      id,
      bytes: bytes.byteLength,
      fingerprint,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    })),
    report: result.report,
  };
}
