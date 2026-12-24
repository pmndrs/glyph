import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { before } from 'node:test';

import { createFontBaker } from '../../../dist/font-baker/index.js';
import { FontArtifactValidationError, validateFontArtifact } from '../../../dist/font-baker/validator.js';

const GLB_MAGIC = 0x46546c67;
const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;
let artifact;
let outlinedArtifact;

before(async () => {
  const [source, wasm] = await Promise.all([
    readFile(new URL('../../../../../benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf', import.meta.url)),
    readFile(new URL('../../../dist/font-baker.wasm', import.meta.url)),
  ]);
  const baker = await createFontBaker(wasm);
  artifact = baker.bake({ source, descriptor: { formatVersion: 0, fontFaceIndex: 0 } }).artifacts[0].bytes;
  outlinedArtifact = baker.bake({ source, descriptor: { formatVersion: 0, fontFaceIndex: 0, outlines: true } })
    .artifacts[0].bytes;
});

test('rejects malformed GLB framing before schema or payload work', async () => {
  const cases = [
    ['GLB_MAGIC', mutateU32(artifact, 0, 0)],
    ['GLB_VERSION', mutateU32(artifact, 4, 1)],
    ['GLB_LENGTH', mutateU32(artifact, 8, artifact.byteLength - 4)],
    ['GLB_CHUNK_ORDER', mutateU32(artifact, 16, BIN_CHUNK)],
    ['GLB_CHUNK_ALIGNMENT', mutateU32(artifact, 12, readU32(artifact, 12) - 1)],
  ];
  const binHeader = decodeDocument(artifact).binStart - 8;
  const binLength = readU32(artifact, binHeader);
  cases.push(
    ['GLB_CHUNK_ALIGNMENT', mutateU32(artifact, binHeader, binLength + 1)],
    ['GLB_CHUNK_RANGE', mutateU32(artifact, binHeader, binLength + 4)],
    ['GLB_CHUNK_HEADER', mutateU32(artifact, binHeader, binLength - 4)],
    ['GLB_CHUNK_ORDER', mutateU32(artifact, binHeader + 4, JSON_CHUNK)],
  );
  for (const [code, bytes] of cases) await rejectsWithCode(bytes, code);

  const invalidJson = artifact.slice();
  assert.equal(invalidJson[20], 0x7b);
  invalidJson[20] = 0;
  await rejectsWithCode(invalidJson, 'GLB_JSON');
});

test('covers every PMNDRS_font required field and raster-source union one field at a time', async () => {
  const base = decodeDocument(artifact).document;
  const fontPath = ['extensions', 'PMNDRS_font'];
  const requiredPaths = [
    [...fontPath, 'version'],
    [...fontPath, 'shaping'],
    [...fontPath, 'metrics'],
    [...fontPath, 'provenance'],
    [...fontPath, 'rasters'],
    [...fontPath, 'shaping', 'format'],
    [...fontPath, 'shaping', 'bufferView'],
    [...fontPath, 'shaping', 'fingerprint'],
    [...fontPath, 'shaping', 'fontFunctions'],
    [...fontPath, 'shaping', 'fontFunctions', 'glyphExtentsBufferView'],
    [...fontPath, 'shaping', 'fontFunctions', 'glyphExtentsStride'],
    [...fontPath, 'shaping', 'fontFunctions', 'glyphExtentsAvailabilityBufferView'],
    ...[
      'glyphCount',
      'glyphIdWidth',
      'unitsPerEm',
      'ascender',
      'descender',
      'lineGap',
      'underlinePosition',
      'underlineThickness',
      'strikeoutPosition',
      'strikeoutSize',
    ].map((name) => [...fontPath, 'metrics', name]),
    ...[
      'sourceFingerprint',
      'fontFaceIndex',
      'bakerVersion',
      'programVersion',
      'harfbuzzReferenceVersion',
      'unicodeVersion',
    ].map((name) => [...fontPath, 'provenance', name]),
  ];
  for (const path of requiredPaths) {
    const document = structuredClone(base);
    delete atPath(document, path)[path.at(-1)];
    await rejectsWithPrefix(encodeDocument(artifact, document), 'SCHEMA_');
  }

  const rasterBase = structuredClone(base);
  rasterBase.extensions.PMNDRS_font.rasters = [
    {
      rasterKey: 'a'.repeat(32),
      kind: 'bitmap',
      extension: 'PMNDRS_font_bitmap',
      version: 0,
      source: { type: 'external' },
    },
  ];
  await validateFontArtifact(encodeDocument(artifact, rasterBase));
  for (const field of ['rasterKey', 'kind', 'extension', 'version', 'source']) {
    const document = structuredClone(rasterBase);
    delete document.extensions.PMNDRS_font.rasters[0][field];
    await rejectsWithPrefix(encodeDocument(artifact, document), 'SCHEMA_');
  }
  for (const source of [
    {},
    { type: 'unknown' },
    { type: 'embedded', uri: 'forbidden.glb' },
    { type: 'external', uri: '' },
    { type: 'external', uri: 'raster.glb', artifactFingerprint: '0'.repeat(32) },
  ]) {
    const document = structuredClone(rasterBase);
    document.extensions.PMNDRS_font.rasters[0].source = source;
    await rejectsWithPrefix(encodeDocument(artifact, document), 'SCHEMA_');
  }
});

test('names what is wrong with a buffer or a buffer view', async () => {
  const { document, binStart } = decodeDocument(artifact);
  const { glyphExtentsBufferView: extents, glyphExtentsAvailabilityBufferView: available } =
    document.extensions.PMNDRS_font.shaping.fontFunctions;
  const program = document.extensions.PMNDRS_font.shaping.bufferView;
  const cases = [
    ['BIN_LENGTH', ({ buffers }) => (buffers[0].byteLength -= 4)],
    // The Khronos validator reads the file first and names these two itself.
    ['KHRONOS_CORE_INVALID', ({ bufferViews }) => (bufferViews[program].buffer = 1)],
    ['KHRONOS_CORE_INVALID', ({ bufferViews, buffers }) => (bufferViews[available].byteLength = buffers[0].byteLength)],
    ['BUFFER_VIEW_ALIGNMENT', ({ bufferViews }) => (bufferViews[extents].byteOffset += 2)],
    ['BUFFER_VIEW_OVERLAP', ({ bufferViews }) => (bufferViews[extents].byteOffset -= 4)],
    ['BUFFER_VIEW_GAP', ({ bufferViews }) => (bufferViews[program].byteLength = 4)],
    [
      'FONT_BUFFER_VIEW_ALIAS',
      ({ extensions }) => (extensions.PMNDRS_font.shaping.fontFunctions.glyphExtentsBufferView = program),
    ],
    ['GLYPH_EXTENTS_LAYOUT', ({ bufferViews }) => (bufferViews[extents].byteStride = 12)],
    ['GLYPH_EXTENTS_AVAILABILITY_LAYOUT', ({ bufferViews }) => (bufferViews[available].byteLength -= 1)],
  ];
  for (const [code, change] of cases) {
    const changed = structuredClone(document);
    change(changed);
    await rejectsWithCode(encodeDocument(artifact, changed), code);
  }

  const { glyphCount } = document.extensions.PMNDRS_font.metrics;
  assert.notEqual(glyphCount % 8, 0);
  const unusedBit = artifact.slice();
  const { byteOffset, byteLength } = document.bufferViews[available];
  unusedBit[binStart + byteOffset + byteLength - 1] |= 0x80;
  await rejectsWithCode(unusedBit, 'GLYPH_EXTENTS_UNUSED_BITS');

  const padded = artifact.slice();
  padded[padded.length - 1] = 1;
  const shorter = structuredClone(document);
  shorter.buffers[0].byteLength = padded.length - binStart - 1;
  await rejectsWithCode(encodeDocument(padded, shorter), 'BIN_PADDING');
});

test('rejects semantic and embedded-payload mutations deterministically', async () => {
  const decoded = decodeDocument(artifact);

  const incompatible = structuredClone(decoded.document);
  incompatible.extensions.PMNDRS_font.provenance.harfbuzzReferenceVersion = '13.0.0';
  await rejectsWithCode(encodeDocument(artifact, incompatible), 'FONT_VERSION_INCOMPATIBLE');

  const malformedFingerprint = structuredClone(decoded.document);
  malformedFingerprint.extensions.PMNDRS_font.shaping.fingerprint = '0'.repeat(31);
  await rejectsWithPrefix(encodeDocument(artifact, malformedFingerprint), 'SCHEMA_');

  const unclaimed = structuredClone(decoded.document);
  unclaimed.bufferViews.push(structuredClone(unclaimed.bufferViews[2]));
  await rejectsWithCode(encodeDocument(artifact, unclaimed), 'BUFFER_VIEW_UNCLAIMED');

  const extentsMutation = artifact.slice();
  const extentsView = decoded.document.bufferViews[1];
  extentsMutation[decoded.binStart + extentsView.byteOffset] ^= 1;
  assert.equal((await validateFontArtifact(extentsMutation)).shapingFingerprint, '0c522d6ea0db73ba74bcc389dc50263b');

  const programMutation = artifact.slice();
  programMutation[decoded.binStart] ^= 1;
  await rejectsWithCode(programMutation, 'SHAPING_PROGRAM');

  const otherMetrics = structuredClone(decoded.document);
  otherMetrics.extensions.PMNDRS_font.metrics.ascender += 1;
  await rejectsWithCode(encodeDocument(artifact, otherMetrics), 'SHAPING_PROGRAM_METRICS');

  const reciprocal = structuredClone(decoded.document);
  reciprocal.extensionsUsed.push('PMNDRS_font_bitmap');
  reciprocal.extensions.PMNDRS_font.rasters = [
    {
      rasterKey: 'a'.repeat(32),
      kind: 'bitmap',
      extension: 'PMNDRS_font_bitmap',
      version: 0,
      source: { type: 'embedded' },
    },
  ];
  reciprocal.extensions.PMNDRS_font_bitmap = { rasterKey: 'b'.repeat(32) };
  await rejectsWithCode(encodeDocument(artifact, reciprocal), 'RASTER_RECIPROCAL_KEY');
});

test('an outlined bake validates, and a glyph the runtime cannot decode fails validation', async () => {
  const plain = await validateFontArtifact(artifact);
  const outlined = await validateFontArtifact(outlinedArtifact);
  assert.equal(outlined.shapingFingerprint, plain.shapingFingerprint, 'outlines leave the shaping identity unchanged');

  const { document, binStart } = decodeDocument(outlinedArtifact);
  const sfntStart = binStart + document.bufferViews[document.extensions.PMNDRS_font.outlines.bufferView].byteOffset;
  const loca = outlineTable(outlinedArtifact, sfntStart, 'loca');
  const glyf = outlineTable(outlinedArtifact, sfntStart, 'glyf');
  const broken = outlinedArtifact.slice();
  const offsets = new DataView(broken.buffer, loca.offset, loca.length);
  const lastGlyph = plain.glyphCount - 1;
  if (loca.length === (plain.glyphCount + 1) * 4) offsets.setUint32(lastGlyph * 4, glyf.length + 64, false);
  else offsets.setUint16(lastGlyph * 2, (glyf.length + 64) / 2, false);
  await rejectsWithCode(rechecksum(broken, sfntStart), 'OUTLINE_GLYPH_DECODE');
});

function outlineTable(bytes, sfntStart, tag) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint16(sfntStart + 4, false);
  for (let index = 0; index < count; index += 1) {
    const record = sfntStart + 12 + index * 16;
    if (new TextDecoder().decode(bytes.subarray(record, record + 4)) === tag) {
      return { offset: sfntStart + view.getUint32(record + 8, false), length: view.getUint32(record + 12, false) };
    }
  }
  throw new Error(`outline SFNT has no ${tag}`);
}

function rechecksum(bytes, sfntStart) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sum = (from, length) => {
    let total = 0;
    for (let at = from; at < from + length; at += 4) {
      let word = 0;
      for (let byte = 0; byte < 4; byte += 1) word = (word << 8) | (at + byte < from + length ? bytes[at + byte] : 0);
      total = (total + (word >>> 0)) >>> 0;
    }
    return total;
  };
  const count = view.getUint16(sfntStart + 4, false);
  let sfntEnd = sfntStart + 12 + count * 16;
  let head;
  for (let index = 0; index < count; index += 1) {
    const record = sfntStart + 12 + index * 16;
    const offset = sfntStart + view.getUint32(record + 8, false);
    const length = view.getUint32(record + 12, false);
    if (new TextDecoder().decode(bytes.subarray(record, record + 4)) === 'head') {
      head = offset;
      view.setUint32(offset + 8, 0, false);
    }
    view.setUint32(record + 4, sum(offset, length), false);
    sfntEnd = Math.max(sfntEnd, offset + ((length + 3) & ~3));
  }
  view.setUint32(head + 8, (0xb1b0afba - sum(sfntStart, sfntEnd - sfntStart)) >>> 0, false);
  return bytes;
}

async function rejectsWithCode(bytes, code) {
  await assert.rejects(
    validateFontArtifact(bytes),
    (error) => error instanceof FontArtifactValidationError && error.issues.some((issue) => issue.code === code),
  );
}

async function rejectsWithPrefix(bytes, prefix) {
  await assert.rejects(
    validateFontArtifact(bytes),
    (error) =>
      error instanceof FontArtifactValidationError && error.issues.some((issue) => issue.code.startsWith(prefix)),
  );
}

function mutateU32(source, offset, value) {
  const result = source.slice();
  new DataView(result.buffer).setUint32(offset, value, true);
  return result;
}

function readU32(source, offset) {
  return new DataView(source.buffer, source.byteOffset, source.byteLength).getUint32(offset, true);
}

function decodeDocument(bytes) {
  const jsonLength = readU32(bytes, 12);
  const binHeader = 20 + jsonLength;
  assert.equal(readU32(bytes, 16), JSON_CHUNK);
  assert.equal(readU32(bytes, binHeader + 4), BIN_CHUNK);
  return {
    document: JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)).trimEnd()),
    binStart: binHeader + 8,
  };
}

function encodeDocument(source, document) {
  decodeDocument(source);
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
