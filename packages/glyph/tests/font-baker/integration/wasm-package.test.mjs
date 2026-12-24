import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
  FontBakeError,
  createFontBaker,
  createFontBakerFromInstance,
  fontBakerAbi,
} from '../../../dist/font-baker/index.js';
import { fingerprint128 } from '../../../dist/internal/content-digest.js';

const wasm = await readFile(new URL('../../../dist/font-baker.wasm', import.meta.url));
const publishedAbi = fontBakerAbi;

test('the published and generated TypeScript ABI contracts are identical', async () => {
  const module = await WebAssembly.compile(wasm);
  assert.deepEqual(WebAssembly.Module.imports(module), []);
  assert.equal(fontBakerAbi.versions.binaryen, '129.0.0');
  assert.deepEqual(fontBakerAbi, publishedAbi);
  assert.equal(
    WebAssembly.Module.exports(module).some(({ name }) => name.includes('abi_')),
    false,
  );
});

test('the TypeScript wrapper returns structured Rust errors', async () => {
  const baker = await createFontBaker(wasm);
  assert.throws(
    () =>
      baker.bake({
        source: new Uint8Array([0, 1, 2, 3]),
        descriptor: { formatVersion: 0, fontFaceIndex: 0 },
      }),
    (error) => error instanceof FontBakeError && error.reason === 'INVALID_FONT',
  );
});

test('JavaScript uses the MurmurHash3 x86 128 wire format', () => {
  const encoder = new TextEncoder();
  assert.equal(fingerprint128(new Uint8Array(), 0), '00000000000000000000000000000000');
  assert.equal(fingerprint128(encoder.encode('foo'), 0), '251b7c576525b6606525b6606525b660');
});

test('a subset grows its buffer for a source table of 16 MiB', async () => {
  // Inter with a 16 MiB `glyf`: glyphs 1 to 50 have one contour of 65,535 points and the others are empty. The kept
  // outlines outgrow the estimate, which goes by the number of glyphs.
  const inter = await readFile(
    new URL('../../../../../benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf', import.meta.url),
  );
  const points = 65_535;
  const outline = Buffer.alloc((14 + points * 5 + 3) & ~3);
  outline.writeInt16BE(1, 0);
  outline.writeUInt16BE(points - 1, 10);
  outline.fill(1, 14, 14 + points);
  const glyf = Buffer.alloc(1 << 24);
  for (let glyph = 0; glyph < 50; glyph += 1) outline.copy(glyf, glyph * outline.length);
  const tables = Array.from({ length: inter.readUInt16BE(4) }, (_, index) => {
    const at = 12 + 16 * index;
    const offset = inter.readUInt32BE(at + 8);
    return [inter.toString('latin1', at, at + 4), inter.subarray(offset, offset + inter.readUInt32BE(at + 12))];
  });
  const table = new Map(tables);
  const loca = Buffer.alloc((table.get('maxp').readUInt16BE(4) + 1) * 4);
  for (let glyph = 0; glyph < loca.length / 4; glyph += 1) {
    loca.writeUInt32BE(Math.min(Math.max(glyph - 1, 0), 50) * outline.length, glyph * 4);
  }
  const head = Buffer.from(table.get('head'));
  head.writeInt16BE(1, 50);
  const kept = ['OS/2', 'cmap', 'hhea', 'hmtx', 'maxp', 'name', 'post'].map((tag) => [tag, table.get(tag)]);
  const directory = [...kept, ['glyf', glyf], ['head', head], ['loca', loca]].sort(([a], [b]) => (a < b ? -1 : 1));
  const header = Buffer.alloc(12 + 16 * directory.length);
  header.writeUInt32BE(0x10000, 0);
  header.writeUInt16BE(directory.length, 4);
  const parts = [header];
  let offset = header.length;
  for (const [index, [tag, bytes]] of directory.entries()) {
    const at = 12 + 16 * index;
    header.write(tag, at, 'latin1');
    header.writeUInt32BE(offset, at + 8);
    header.writeUInt32BE(bytes.length, at + 12);
    parts.push(bytes, Buffer.alloc(-bytes.length & 3));
    offset += (bytes.length + 3) & ~3;
  }

  const baker = await createFontBaker(wasm);
  const prepared = baker.prepare({
    source: Buffer.concat(parts),
    selection: { formatVersion: 0, fontFaceIndex: 0, unicodeRanges: [{ start: 0xc0, end: 0xc5 }] },
  });
  assert.ok(prepared.bytes.byteLength > 6 * outline.length, `kept ${prepared.bytes.byteLength} bytes`);
});

test('prepares and inspects one reusable subset through the packaged Wasm API', async () => {
  const source = await readFile(
    new URL('../../../../../benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf', import.meta.url),
  );
  const baker = await createFontBaker(wasm);
  const prepared = baker.prepare({
    source,
    selection: {
      formatVersion: 0,
      fontFaceIndex: 0,
      unicodeRanges: [{ start: 0x20, end: 0x7e }],
    },
  });

  assert.equal(prepared.report.sourceBytes, source.byteLength);
  assert.equal(prepared.report.preparedBytes, prepared.bytes.byteLength);
  assert.ok(prepared.bytes.byteLength < source.byteLength);
  const inspection = baker.inspect({
    source: prepared.bytes,
    descriptor: { formatVersion: 0, fontFaceIndex: 0 },
  });
  assert.equal(inspection.glyphNameSource, 'none');
  assert.ok(inspection.glyphs.some(({ codePoint }) => codePoint === 0x41));
  assert.ok(!inspection.glyphs.some(({ codePoint }) => codePoint === 0xe9));
  assert.doesNotThrow(() =>
    baker.bake({
      source: prepared.bytes,
      descriptor: { formatVersion: 0, fontFaceIndex: 0 },
    }),
  );
});

test('the direct-memory shim releases earlier allocations when a later copy fails', () => {
  const released = [];
  let allocations = 0;
  const instance = fakeFontBakerInstance({
    allocate: () => (++allocations === 1 ? 4096 : 0),
    deallocate: (pointer, length) => released.push([pointer, length]),
  });
  const baker = createFontBakerFromInstance(instance);

  assert.throws(
    () =>
      baker.bake({
        source: new Uint8Array(8),
        descriptor: { formatVersion: 0, fontFaceIndex: 0 },
      }),
    /allocation failed/,
  );
  assert.deepEqual(released, [[4096, 8]]);
});

test('the direct-memory shim releases an allocation whose memory copy fails', () => {
  const released = [];
  let allocations = 0;
  const baker = createFontBakerFromInstance(
    fakeFontBakerInstance({
      allocate: () => (++allocations === 1 ? 4096 : 65_535),
      deallocate: (pointer, length) => released.push([pointer, length]),
    }),
  );

  assert.throws(() =>
    baker.bake({
      source: new Uint8Array(8),
      descriptor: { formatVersion: 0, fontFaceIndex: 0 },
    }),
  );
  assert.deepEqual(
    released.map(([pointer]) => pointer),
    [65_535, 4096],
  );
});

test('the response decoder rejects metadata that does not prove the public result', () => {
  const response = fontBakerResponse({
    artifacts: [{ role: 'font', id: 'fixture', fingerprint: '0'.repeat(32) }],
    report: {},
    warnings: [],
  });
  let nextPointer = 4096;
  const baker = createFontBakerFromInstance(
    fakeFontBakerInstance({
      allocate: () => {
        const pointer = nextPointer;
        nextPointer += 4096;
        return pointer;
      },
      response,
    }),
  );
  assert.throws(
    () =>
      baker.bake({
        source: new Uint8Array(8),
        descriptor: { formatVersion: 0, fontFaceIndex: 0 },
      }),
    /invalid result metadata/,
  );
});

test('direct-memory allocations reject forged releases and recover after invalid requests', async () => {
  const module = await WebAssembly.compile(wasm);
  const instance = await WebAssembly.instantiate(module, {});
  const { memory, pmndrs_font_baker_alloc: allocate, pmndrs_font_baker_dealloc: deallocate } = instance.exports;
  const bake = instance.exports.pmndrs_font_baker_bake;
  const resultLength = instance.exports.pmndrs_font_baker_result_len;
  assert.ok(memory instanceof WebAssembly.Memory);
  assert.equal(typeof allocate, 'function');
  assert.equal(typeof deallocate, 'function');
  assert.equal(typeof bake, 'function');
  assert.equal(typeof resultLength, 'function');

  assert.equal(allocate(64 * 1024 * 1024 + 1), 0);
  const pointer = allocate(8);
  assert.notEqual(pointer, 0);
  new Uint8Array(memory.buffer, pointer, 8).fill(0x20);
  deallocate(pointer + 1, 7);
  deallocate(pointer, 7);
  const response = bake(pointer, 8, pointer, 8);
  const responseLength = resultLength();
  assert.notEqual(response, 0);
  assert.ok(responseLength > 0);
  deallocate(pointer, 8);
  deallocate(pointer, 8);
  deallocate(response, responseLength - 1);
  assert.equal(resultLength(), responseLength);
  deallocate(response, responseLength);
  assert.equal(resultLength(), 0);

  const recovered = allocate(8);
  assert.notEqual(recovered, 0);
  deallocate(recovered, 8);
});

function fakeFontBakerInstance({ allocate = () => 0, deallocate = () => undefined, response } = {}) {
  const memory = new WebAssembly.Memory({ initial: 1 });
  const responsePointer = 16_384;
  if (response !== undefined) {
    new Uint8Array(memory.buffer, responsePointer, response.byteLength).set(response);
  }
  return {
    exports: {
      memory,
      pmndrs_font_baker_alloc: allocate,
      pmndrs_font_baker_dealloc: deallocate,
      pmndrs_font_baker_bake: () => (response === undefined ? 0 : responsePointer),
      pmndrs_font_baker_prepare: () => (response === undefined ? 0 : responsePointer),
      pmndrs_font_baker_inspect: () => (response === undefined ? 0 : responsePointer),
      pmndrs_font_baker_result_len: () => response?.byteLength ?? 0,
    },
  };
}

function fontBakerResponse(metadata) {
  const metadataBytes = new TextEncoder().encode(JSON.stringify(metadata));
  const response = new Uint8Array(publishedAbi.response.payloadOffset + metadataBytes.byteLength);
  response.set(new TextEncoder().encode(publishedAbi.response.magic));
  const view = new DataView(response.buffer);
  view.setUint32(publishedAbi.response.statusOffset, publishedAbi.response.successStatus, true);
  view.setUint32(publishedAbi.response.metadataByteLengthOffset, metadataBytes.byteLength, true);
  view.setUint32(publishedAbi.response.artifactByteLengthOffset, 0, true);
  response.set(metadataBytes, publishedAbi.response.payloadOffset);
  return response;
}
