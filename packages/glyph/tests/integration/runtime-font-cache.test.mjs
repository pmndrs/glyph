import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { createCache } from '../../dist/internal/runtime-font-cache.js';

test('runtime GLB cache returns exact bytes and honors the source response expiration', async () => {
  const storage = new MemoryCacheStorage();
  let now = 1_000;
  const cache = createCache(storage, 'https://assets.test', () => now);
  const artifact = {
    id: 'font-fixture',
    bytes: new Uint8Array([4, 5, 6]),
    fingerprint: '3'.repeat(32),
  };
  await cache.put('fixture', artifact, 2_000);
  assert.deepEqual(await cache.match('fixture'), artifact);

  now = 2_000;
  assert.equal(await cache.match('fixture'), undefined);

  await cache.put('already-expired', artifact, now);
  assert.equal(await cache.match('already-expired'), undefined);
  assert.equal(storage.cache.responses.size, 0);
});

test('a font baked by another baker build is not used', async () => {
  const storage = new MemoryCacheStorage();
  const open = (...bakerBuild) => createCache(storage, 'https://assets.test', () => 1_000, ...bakerBuild);
  const request = { type: 'bake-font-v0', id: 1, source: new ArrayBuffer(0), font: { fontFaceIndex: 0 } };
  const artifact = { id: 'font-fixture', bytes: new Uint8Array([4, 5, 6]), fingerprint: '3'.repeat(32) };
  const source = '1'.repeat(32);

  const earlier = open('a'.repeat(32));
  await earlier.put(earlier.key(source, request), artifact, 2_000);
  assert.deepEqual(await earlier.match(open('a'.repeat(32)).key(source, request)), artifact);

  // The build names its own bakers by the bytes it ships.
  const digest = createHash('sha256');
  for (const name of ['font', 'bitmap', 'mtsdf', 'slug']) {
    digest.update(await readFile(new URL(`../../dist/${name}-baker.wasm`, import.meta.url)));
  }
  const current = open();
  assert.equal(await current.match(current.key(source, request)), undefined);
  assert.equal(current.key(source, request), open(digest.digest('hex').slice(0, 32)).key(source, request));
});

test('runtime GLB cache failure remains a transparent miss', async () => {
  const cache = createCache(new ThrowingCacheStorage(), 'https://assets.test', () => 1_000);
  assert.equal(await cache.match('fixture'), undefined);
  await assert.doesNotReject(
    cache.put('fixture', { id: 'font-fixture', bytes: new Uint8Array([1]), fingerprint: 'b'.repeat(32) }, 2_000),
  );
});

class MemoryCacheStorage {
  cache = new MemoryCache();

  async open() {
    return this.cache;
  }
}

class ThrowingCacheStorage {
  async open() {
    throw new DOMException('quota', 'QuotaExceededError');
  }
}

class MemoryCache {
  responses = new Map();

  async match(request) {
    return this.responses.get(request.url)?.clone();
  }

  async put(request, response) {
    this.responses.set(request.url, response.clone());
  }

  async delete(request) {
    return this.responses.delete(request.url);
  }

  async keys() {
    return [...this.responses.keys()].map((url) => new Request(url));
  }
}
