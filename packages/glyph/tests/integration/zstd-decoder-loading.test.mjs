import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { constants, zstdCompressSync } from 'node:zlib';

import { bitmap, glyph, GlyphFontError } from '@pmndrs/glyph';
import { bakeFont } from '@pmndrs/glyph/bake';
import { bitmapBaker } from '@pmndrs/glyph/bakers/bitmap';
import { loadPackagedWasm } from '../../dist/internal/compile-wasm-response.js';
import { unzstdRaster } from '../../dist/internal/raster-unzstd.js';

const inter = fileURLToPath(
  new URL('../../../../benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf', import.meta.url),
);
const decoder = new URL('../../dist/zstd-decoder.wasm', import.meta.url).href;

setFlagsFromString('--expose-gc');
const collect = runInNewContext('gc');

test('the Zstandard decoder is fetched for the first zstd font, again after a failure, and holds no memory', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-zstd-loading-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bakes = {};
  for (const compression of ['none', 'deflate', 'zstd']) {
    const output = join(root, `${compression}.font.glb`);
    await bakeFont({
      input: inter,
      output,
      font: { fontFaceIndex: 0 },
      unicodeRanges: [{ start: 65, end: 90 }],
      rasters: [{ baker: bitmapBaker, packaging: { artifact: 'embedded' }, options: { strikes: [16] } }],
      compression,
    });
    bakes[compression] = await readFile(output);
  }

  // Without Node's file system the package fetches its Wasm, as it does in a browser.
  const { getBuiltinModule } = process;
  const originalFetch = globalThis.fetch;
  t.after(() => {
    process.getBuiltinModule = getBuiltinModule;
    globalThis.fetch = originalFetch;
  });
  process.getBuiltinModule = undefined;
  const requests = [];
  let answer = (bytes) => new Response(bytes, { headers: { 'content-type': 'application/wasm' } });
  globalThis.fetch = async (input) => {
    const url = String(input?.url ?? input);
    requests.push(url);
    const bytes = await readFile(new URL(url));
    return url === decoder ? answer(bytes) : new Response(bytes, { headers: { 'content-type': 'application/wasm' } });
  };
  const decoderRequests = () => requests.filter((url) => url === decoder).length;
  let faces = 0;
  const load = async (compression) => {
    faces += 1;
    const face = glyph.fontFace(new Blob([bakes[compression]]), {
      format: bitmap({ strikes: [16] }),
      family: `ZstdLoading${faces}`,
    });
    t.after(() => face.dispose());
    await face.bitmap.load();
    return face;
  };

  await load('none');
  await load('deflate');
  assert.equal(decoderRequests(), 0);

  const good = answer;
  for (const [failure, message] of [
    [() => new Response('', { status: 503 }), /Zstandard decoder Wasm request failed with HTTP 503/],
    [
      () => {
        throw new TypeError('no network');
      },
      /no network/,
    ],
    [() => new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } }), /WebAssembly/],
  ]) {
    answer = failure;
    const before = decoderRequests();
    // A provider's `errorFallback` renders font errors only.
    await assert.rejects(load('zstd'), (error) => {
      assert.ok(error instanceof GlyphFontError);
      assert.match(error.message, message);
      return true;
    });
    assert.equal(decoderRequests(), before + 1, 'a failed load is not repeated by itself');
  }
  answer = good;

  const memories = [];
  const { instantiate } = WebAssembly;
  t.after(() => (WebAssembly.instantiate = instantiate));
  WebAssembly.instantiate = async (...args) => {
    const instance = await instantiate.apply(WebAssembly, args);
    memories.push(new WeakRef(instance.exports.memory));
    return instance;
  };
  const failed = decoderRequests();
  await load('zstd');
  await load('zstd');
  assert.equal(decoderRequests(), failed + 1);
  // Every request was for a file of the package, so a policy without `data:` and `blob:` allows them all.
  for (const url of requests) assert.match(url, /\/dist\/[\w-]+\.wasm$/);

  // The memory a payload was decompressed in goes with it, while the font stays loaded.
  assert.equal(memories.length, 2, 'one for the records and one for the page');
  await new Promise((resolve) => setImmediate(resolve));
  collect();
  assert.deepEqual(
    memories.map((memory) => memory.deref()),
    [undefined, undefined],
  );
});

test('a decoder that a bundler inlined compiles without a request', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => (globalThis.fetch = originalFetch));
  // What `default-src 'self'` does to a `data:` URL.
  globalThis.fetch = async () => {
    throw new TypeError('Failed to fetch');
  };
  const bytes = await readFile(new URL(decoder));
  const module = await loadPackagedWasm(new URL(`data:application/wasm;base64,${bytes.toString('base64')}`), 'inlined');
  assert.deepEqual(
    WebAssembly.Module.exports(module).map(({ name }) => name),
    ['memory', 'decode'],
  );
});

test('other tasks run between the payloads of a font', async () => {
  const payload = Buffer.alloc(1 << 16, 'glyph');
  const frame = zstdCompressSync(payload, { params: { [constants.ZSTD_c_checksumFlag]: 1 } });
  await unzstdRaster(frame, payload.length, 'first, which also loads the decoder');
  const events = [];
  const channel = new MessageChannel();
  channel.port1.onmessage = () => events.push('task');
  for (let index = 0; index < 3; index += 1) {
    channel.port2.postMessage(index);
    await unzstdRaster(frame, payload.length, 'page');
    events.push('payload');
  }
  channel.port1.close();
  assert.deepEqual(events, ['task', 'payload', 'task', 'payload', 'task', 'payload']);
});
