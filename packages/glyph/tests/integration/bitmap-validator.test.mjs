import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { before } from 'node:test';

import { bitmapBakerFromCore, createBitmapBaker } from '@pmndrs/glyph/bakers/bitmap';
import { BitmapArtifactValidationError, validateBitmapArtifact } from '../../dist/bakers/bitmap-validator.js';
import { interShapingFingerprint, interSourceFingerprint, readInterPrepared } from '../support/inter-identity.mjs';
import { bitmapDescriptor, bitmapRasterKey } from '../../dist/internal/bitmap-contract.js';

const GLB_MAGIC = 0x4654_6c67;
const JSON_CHUNK = 0x4e4f_534a;
const BIN_CHUNK = 0x004e_4942;
const shapingFingerprint = interShapingFingerprint;
const sourceFingerprint = interSourceFingerprint;
const descriptor = bitmapDescriptor({ strikes: [16] });
let rasterKey;
let embedded;
let context;

before(async () => {
  const [wasm, { source }] = await Promise.all([
    readFile(new URL('../../dist/bitmap-baker.wasm', import.meta.url)),
    readInterPrepared(),
  ]);
  rasterKey = bitmapRasterKey({ strikes: [16] });
  const baker = bitmapBakerFromCore(await createBitmapBaker(wasm));
  const font = {
    source,
    sourceFingerprint: interSourceFingerprint,
    fontFaceIndex: 0,
    glyphCount: 2937,
    shapingFingerprint,
  };
  embedded = await baker.bake({
    font,
    rasterKey,
    packaging: { artifact: 'external' },
    descriptor,
  });
  context = { rasterKey, sourceFingerprint, shapingFingerprint, glyphCount: 2937, glyphIdWidth: 16, descriptor };
});

test('covers every required bitmap field one deletion at a time', async () => {
  const base = decodeGlb(embedded.artifacts[0].bytes).document;
  const root = ['extensions', 'PMNDRS_font_bitmap'];
  const required = [
    [...root, 'version'],
    [...root, 'rasterKey'],
    [...root, 'fingerprint'],
    [...root, 'strikes'],
    ...['ppemX', 'ppemY', 'planeUnitsPerEm', 'recordBufferView', 'recordStride', 'pages'].map((field) => [
      ...root,
      'strikes',
      0,
      field,
    ]),
    ...['width', 'height', 'mipLevelCount', 'colorSpace', 'variants'].map((field) => [
      ...root,
      'strikes',
      0,
      'pages',
      0,
      field,
    ]),
    ...['source', 'container', 'gpuFormat', 'quality'].map((field) => [
      ...root,
      'strikes',
      0,
      'pages',
      0,
      'variants',
      0,
      field,
    ]),
  ];
  for (const path of required) {
    const document = structuredClone(base);
    delete atPath(document, path)[path.at(-1)];
    await rejectsWithPrefix(encodeGlb(embedded.artifacts[0].bytes, document), 'SCHEMA_');
  }
});

test('rejects reciprocal identity, strike, record, page, KTX2, and budget mutations', async () => {
  const bytes = embedded.artifacts[0].bytes;
  const decoded = decodeGlb(bytes);
  const extension = decoded.document.extensions.PMNDRS_font_bitmap;
  const strike = extension.strikes[0];
  const recordView = decoded.document.bufferViews[strike.recordBufferView];
  const recordsStart = decoded.binStart + recordView.byteOffset;
  const present = findRecord(bytes, recordsStart, 2937, (view, offset) => view.getUint16(offset + 16, true) !== 0xffff);
  const absent = findRecord(bytes, recordsStart, 2937, (view, offset) => view.getUint16(offset + 16, true) === 0xffff);

  const wrongIdentity = structuredClone(decoded.document);
  wrongIdentity.extensions.PMNDRS_font_bitmap.fingerprint = '0'.repeat(32);
  await rejectsWithCode(encodeGlb(bytes, wrongIdentity), 'RECIPROCAL_IDENTITY');

  const wrongStrike = structuredClone(decoded.document);
  wrongStrike.extensions.PMNDRS_font_bitmap.strikes[0].ppemX = 17;
  await rejectsWithCode(encodeGlb(bytes, wrongStrike), 'STRIKE_TUPLE');

  const flags = bytes.slice();
  new DataView(flags.buffer).setUint16(recordsStart + present * 20 + 18, 1, true);
  await rejectsWithCode(flags, 'RECORD_FLAGS');

  const absentData = bytes.slice();
  absentData[recordsStart + absent * 20] = 1;
  await rejectsWithCode(absentData, 'RECORD_ABSENT_DATA');

  const missingPage = bytes.slice();
  new DataView(missingPage.buffer).setUint16(recordsStart + present * 20 + 16, 0xfffe, true);
  await rejectsWithCode(missingPage, 'RECORD_PAGE');

  const atlasBounds = bytes.slice();
  new DataView(atlasBounds.buffer).setUint16(recordsStart + present * 20 + 12, 0xffff, true);
  await rejectsWithCode(atlasBounds, 'RECORD_ATLAS_BOUNDS');

  const pageViewIndex = strike.pages[0].variants[0].source.bufferView;
  const pageView = decoded.document.bufferViews[pageViewIndex];
  const badKtx = bytes.slice();
  badKtx[decoded.binStart + pageView.byteOffset] ^= 0xff;
  await rejectsWithCode(badKtx, 'KTX2_INVALID');

  const wrongFeature = structuredClone(decoded.document);
  wrongFeature.extensions.PMNDRS_font_bitmap.strikes[0].pages[0].variants[0].requiredFeature = 'texture-compression-bc';
  await rejectsWithCode(encodeGlb(bytes, wrongFeature), 'VARIANT_CONTRACT');

  const unsupportedFormat = structuredClone(decoded.document);
  unsupportedFormat.extensions.PMNDRS_font_bitmap.strikes[0].pages[0].variants[0].gpuFormat = 'rgba8unorm';
  await rejectsWithCode(encodeGlb(bytes, unsupportedFormat), 'BITMAP_GPU_FORMAT');

  const mislabeledCompressed = structuredClone(decoded.document);
  Object.assign(mislabeledCompressed.extensions.PMNDRS_font_bitmap.strikes[0].pages[0].variants[0], {
    gpuFormat: 'bc4-r-unorm',
    quality: 'quality-gated',
    requiredFeature: 'texture-compression-bc',
  });
  await rejectsWithCode(encodeGlb(bytes, mislabeledCompressed), 'KTX2_VARIANT');

  const duplicateFormat = structuredClone(decoded.document);
  duplicateFormat.extensions.PMNDRS_font_bitmap.strikes[0].pages[0].variants.push(
    structuredClone(duplicateFormat.extensions.PMNDRS_font_bitmap.strikes[0].pages[0].variants[0]),
  );
  await rejectsWithCode(encodeGlb(bytes, duplicateFormat), 'VARIANT_DUPLICATE');

  await rejectsWithCode(bytes, 'GPU_BUDGET', { ...context, limits: { maxGpuBytes: 1 } });
});

test('refuses a context that does not describe the artifact', async () => {
  for (const [override, code] of [
    [{ descriptor: { ...descriptor, strikes: [32, 16] } }, 'BITMAP_DESCRIPTOR'],
    [{ rasterKey: '0'.repeat(32) }, 'RASTER_KEY'],
    [{ shapingFingerprint: shapingFingerprint.toUpperCase() }, 'SHAPING_FINGERPRINT'],
    [{ glyphCount: 0 }, 'GLYPH_COUNT'],
    [{ glyphCount: 65_536 }, 'GLYPH_COUNT'],
    [{ limits: { maxGpuBytes: 0 } }, 'VALIDATION_LIMIT'],
    [{ limits: { maxTextureDimension2D: 1.5 } }, 'VALIDATION_LIMIT'],
  ]) {
    await rejectsWithCode(embedded.artifacts[0].bytes, code, { ...context, ...override });
  }
});

async function rejectsWithCode(bytes, code, validationContext = context) {
  await assert.rejects(
    validateBitmapArtifact(bytes, validationContext),
    (error) => error instanceof BitmapArtifactValidationError && error.issues.some((issue) => issue.code === code),
  );
}

async function rejectsWithPrefix(bytes, prefix) {
  await assert.rejects(
    validateBitmapArtifact(bytes, context),
    (error) =>
      error instanceof BitmapArtifactValidationError && error.issues.some((issue) => issue.code.startsWith(prefix)),
  );
}

function findRecord(bytes, recordsStart, count, predicate) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let glyphId = 0; glyphId < count; glyphId += 1) {
    if (predicate(view, recordsStart + glyphId * 20)) return glyphId;
  }
  throw new Error('fixture does not contain the requested record kind');
}

function readU32(bytes, offset) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset, true);
}

function decodeGlb(bytes) {
  const jsonLength = readU32(bytes, 12);
  const binHeader = 20 + jsonLength;
  assert.equal(readU32(bytes, 16), JSON_CHUNK);
  assert.equal(readU32(bytes, binHeader + 4), BIN_CHUNK);
  return {
    document: JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)).trimEnd()),
    binStart: binHeader + 8,
  };
}

function encodeGlb(source, document) {
  const oldJsonLength = readU32(source, 12);
  const oldBinHeader = 20 + oldJsonLength;
  const binLength = readU32(source, oldBinHeader);
  const bin = source.subarray(oldBinHeader + 8, oldBinHeader + 8 + binLength);
  const json = new TextEncoder().encode(JSON.stringify(document));
  const paddedJsonLength = (json.byteLength + 3) & ~3;
  const totalLength = 12 + 8 + paddedJsonLength + 8 + bin.byteLength;
  const output = new Uint8Array(totalLength);
  output.fill(0x20, 20, 20 + paddedJsonLength);
  const view = new DataView(output.buffer);
  view.setUint32(0, GLB_MAGIC, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLength, true);
  view.setUint32(12, paddedJsonLength, true);
  view.setUint32(16, JSON_CHUNK, true);
  output.set(json, 20);
  const binHeader = 20 + paddedJsonLength;
  view.setUint32(binHeader, bin.byteLength, true);
  view.setUint32(binHeader + 4, BIN_CHUNK, true);
  output.set(bin, binHeader + 8);
  return output;
}

function atPath(root, path) {
  return path.slice(0, -1).reduce((value, key) => value[key], root);
}
