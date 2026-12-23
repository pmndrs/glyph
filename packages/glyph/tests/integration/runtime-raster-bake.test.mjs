import assert from 'node:assert/strict';
import test from 'node:test';

import bitmapBaker from '@pmndrs/glyph/bakers/bitmap';
import msdfBaker from '@pmndrs/glyph/bakers/msdf';
import slugBaker from '@pmndrs/glyph/bakers/slug';
import { bitmap, msdf } from '@pmndrs/glyph';
import { normalizeBitmapOptions, bitmapDescriptor, bitmapRasterKey } from '../../dist/internal/bitmap-contract.js';
import { normalizeMsdfOptions, msdfDescriptor, msdfRasterKey } from '../../dist/internal/msdf-contract.js';
import { normalizeSlugOptions, slugDescriptor, slugDescriptorRasterKey } from '../../dist/internal/slug-contract.js';
import { startRasterBakeWorker } from '../../dist/internal/raster-bake-worker-entry.js';
import { interShapingFingerprint, interSourceFingerprint, readInterPrepared } from '../support/inter-identity.mjs';
const sourceFingerprint = '0'.repeat(32);
const shapingFingerprint = '1'.repeat(32);
const rasterKey = '2'.repeat(32);

test('Bitmap and MSDF runtime bakers execute through lazy module Workers', async (t) => {
  const workerWarning = { code: 'MSDF_THIN_FEATURES', message: 'thin', path: '/glyphs/0' };
  const originalWorker = globalThis.Worker;
  const workers = [];
  const requests = [];
  let terminations = 0;

  class FixtureWorker {
    listeners = new Map();

    constructor(url, options) {
      workers.push({ url: String(url), options });
    }

    addEventListener(type, listener) {
      this.listeners.set(type, listener);
    }

    postMessage(value, transfer) {
      assert.deepEqual(transfer, [value.source]);
      const received = structuredClone(value, { transfer });
      requests.push(received);
      assert.equal(value.source.byteLength, 0);
      const bytes = Uint8Array.from([received.id, 2, 3, 4]).buffer;
      const bitmapRequest = Array.isArray(received.options?.strikes);
      queueMicrotask(() => {
        this.listeners.get('message')?.({
          data: {
            type: 'bake-raster-result-v0',
            id: received.id,
            ok: true,
            rasterKey: received.rasterKey,
            kind: bitmapRequest ? 'bitmap' : 'msdf',
            extension: bitmapRequest ? 'PMNDRS_font_bitmap' : 'PMNDRS_font_distance_field',
            version: 0,
            artifacts: [
              {
                role: 'raster',
                id: 'fixture.font.glb',
                bytes,
                fingerprint: '3'.repeat(32),
              },
            ],
            report: {
              metadataBytes: 20,
              serializedBytes: bytes.byteLength,
              gpuBytes: 4,
              pages: [
                {
                  width: 1,
                  height: 1,
                  format: bitmapRequest ? 'r8unorm' : 'rgba8unorm',
                  gpuBytes: 4,
                  source: 'embedded',
                  encodedBytes: bytes.byteLength,
                },
              ],
            },
            ...(bitmapRequest ? {} : { warnings: [workerWarning] }),
          },
        });
      });
    }

    terminate() {
      terminations += 1;
    }
  }

  globalThis.Worker = FixtureWorker;
  t.after(() => {
    globalThis.Worker = originalWorker;
  });

  const font = { glyphCount: 7, shapingFingerprint };
  const source = Uint8Array.from([9, 8, 7]);
  const bitmapModule = bitmap;
  const runtimeBitmapBaker = await bitmapModule.runtimeBaker();
  const bitmapResult = await runtimeBitmapBaker.default.bake({
    source,
    sourceFingerprint,
    font,
    fontFaceIndex: 0,
    rasterKey,
    options: { strikes: [16], coverage: { glyphIds: [3, 1] } },
  });
  const runtimeMsdfBaker = await msdf.runtimeBaker();
  const msdfResult = await runtimeMsdfBaker.default.bake({
    source,
    sourceFingerprint,
    font,
    fontFaceIndex: 0,
    rasterKey,
  });
  const configuredMsdfResult = await runtimeMsdfBaker.default.bake({
    source,
    sourceFingerprint,
    font,
    fontFaceIndex: 0,
    rasterKey,
    options: { emSize: 32, pixelRange: 6 },
  });

  assert.deepEqual(bitmapResult.artifacts[0].bytes, Uint8Array.from([1, 2, 3, 4]));
  assert.deepEqual(msdfResult.artifacts[0].bytes, Uint8Array.from([1, 2, 3, 4]));
  assert.deepEqual(configuredMsdfResult.artifacts[0].bytes, Uint8Array.from([2, 2, 3, 4]));
  // What the Worker's baker warned about crosses the Worker boundary with the artifact.
  assert.equal(bitmapResult.warnings, undefined);
  assert.deepEqual(msdfResult.warnings, [workerWarning]);
  assert.deepEqual(
    requests.map(({ options }) => options),
    [{ strikes: [16], coverage: { glyphIds: [3, 1] } }, undefined, { emSize: 32, pixelRange: 6 }],
  );
  assert.deepEqual(source, Uint8Array.from([9, 8, 7]));
  assert.equal(terminations, 3);
  assert.deepEqual(workers, [
    {
      url: new URL('../../dist/runtime-bakers/bitmap-worker.js', import.meta.url).href,
      options: { name: 'pmndrs-glyph-bitmap-baker', type: 'module' },
    },
    {
      url: new URL('../../dist/runtime-bakers/msdf-worker.js', import.meta.url).href,
      options: { name: 'pmndrs-glyph-mtsdf-baker', type: 'module' },
    },
    {
      url: new URL('../../dist/runtime-bakers/msdf-worker.js', import.meta.url).href,
      options: { name: 'pmndrs-glyph-mtsdf-baker', type: 'module' },
    },
  ]);
});

test('bounded runtime cancellation replaces the active Worker and recovers the serial queue', async (t) => {
  const originalWorker = globalThis.Worker;
  const workers = [];
  let terminations = 0;

  class RecoveryWorker {
    listeners = new Map();

    constructor() {
      workers.push(this);
    }

    addEventListener(type, listener) {
      this.listeners.set(type, listener);
    }

    postMessage(value) {
      this.request = structuredClone(value);
      if (workers.length !== 2) return;
      queueMicrotask(() => {
        const bytes = Uint8Array.of(1, 2, 3, 4).buffer;
        this.listeners.get('message')?.({
          data: {
            type: 'bake-raster-result-v0',
            id: value.id,
            ok: true,
            rasterKey: value.rasterKey,
            kind: 'bitmap',
            extension: 'PMNDRS_font_bitmap',
            version: 0,
            artifacts: [{ role: 'raster', id: 'bounded.glb', bytes, fingerprint: '3'.repeat(32) }],
            report: {
              metadataBytes: 20,
              serializedBytes: 4,
              gpuBytes: 4,
              pages: [
                {
                  width: 1,
                  height: 1,
                  format: 'r8unorm',
                  gpuBytes: 4,
                  source: 'embedded',
                  encodedBytes: 4,
                },
              ],
            },
          },
        });
      });
    }

    terminate() {
      terminations += 1;
    }
  }

  globalThis.Worker = RecoveryWorker;
  t.after(() => {
    globalThis.Worker = originalWorker;
  });

  const source = Uint8Array.of(9, 8, 7);
  const font = { glyphCount: 7, shapingFingerprint };
  const options = { strikes: [16], coverage: { glyphIds: [1, 3] } };
  const baker = (await bitmap.runtimeBaker()).default;
  const controller = new AbortController();
  const cancelled = baker.bake({
    source,
    sourceFingerprint,
    font,
    fontFaceIndex: 0,
    rasterKey,
    options,
    signal: controller.signal,
  });
  const recovered = baker.bake({ source, sourceFingerprint, font, fontFaceIndex: 0, rasterKey, options });
  controller.abort(new Error('cancel bounded raster'));

  await assert.rejects(cancelled, /cancel bounded raster/);
  assert.deepEqual((await recovered).artifacts[0].bytes, Uint8Array.of(1, 2, 3, 4));
  assert.equal(workers.length, 2);
  assert.equal(terminations, 2);
  assert.deepEqual(
    workers.map((worker) => worker.request.options),
    [options, options],
  );
});

test('the raster Worker entry frees its baker result before transferring exact artifact buffers', async (t) => {
  const originalAddEventListener = globalThis.addEventListener;
  const originalPostMessage = globalThis.postMessage;
  let listener;
  let bakerBytes;
  const response = Promise.withResolvers();
  globalThis.addEventListener = (type, value) => {
    if (type === 'message') listener = value;
  };
  globalThis.postMessage = (value, transfer) => {
    if (value.type === 'bake-raster-result-v0') response.resolve({ value, transfer });
  };
  t.after(() => {
    restoreGlobal('addEventListener', originalAddEventListener);
    restoreGlobal('postMessage', originalPostMessage);
  });

  startRasterBakeWorker(
    {
      kind: 'fixture',
      extension: 'PMNDRS_fixture',
      version: 0,
      descriptor: () => ({}),
      async bake(request) {
        bakerBytes = Uint8Array.from([4, 3, 2, 1]);
        return {
          rasterKey: request.rasterKey,
          kind: 'fixture',
          extension: 'PMNDRS_fixture',
          version: 0,
          artifacts: [{ role: 'raster', id: 'fixture.glb', bytes: bakerBytes, fingerprint: '3'.repeat(32) }],
          report: {
            metadataBytes: 1,
            serializedBytes: 4,
            gpuBytes: 4,
            pages: [
              {
                width: 1,
                height: 1,
                format: 'rgba8unorm',
                gpuBytes: 4,
                source: 'embedded',
                encodedBytes: 4,
              },
            ],
          },
        };
      },
    },
    (options) => options,
  );
  listener({
    data: {
      type: 'bake-raster-v0',
      id: 1,
      source: Uint8Array.from([1]).buffer,
      sourceFingerprint,
      fontFaceIndex: 0,
      glyphCount: 1,
      shapingFingerprint,
      rasterKey,
      options: undefined,
    },
  });
  const posted = await response.promise;
  assert.equal(posted.value.ok, true);
  assert.equal(posted.value.artifacts[0].bytes, bakerBytes.buffer);
  assert.deepEqual(posted.transfer, [bakerBytes.buffer]);
});

test('Node and serial Worker entry produce identical Bitmap, MSDF and Slug artifacts', async (t) => {
  const { source } = await readInterPrepared();
  const font = {
    source,
    sourceFingerprint: interSourceFingerprint,
    fontFaceIndex: 0,
    glyphCount: 2937,
    shapingFingerprint: interShapingFingerprint,
  };
  for (const fixture of [
    {
      baker: bitmapBaker,
      normalize: normalizeBitmapOptions,
      options: { strikes: [16], coverage: { glyphIds: [43, 44] } },
      descriptor: bitmapDescriptor({ strikes: [16], coverage: { glyphIds: [43, 44] } }),
      rasterKey: bitmapRasterKey({ strikes: [16], coverage: { glyphIds: [43, 44] } }),
    },
    {
      baker: msdfBaker,
      normalize: normalizeMsdfOptions,
      options: { coverage: { glyphIds: [43, 44] } },
      descriptor: msdfDescriptor({ coverage: { glyphIds: [43, 44] } }),
      rasterKey: msdfRasterKey({ coverage: { glyphIds: [43, 44] } }),
    },
    {
      baker: slugBaker,
      normalize: normalizeSlugOptions,
      options: undefined,
      descriptor: slugDescriptor(),
      rasterKey: slugDescriptorRasterKey(),
    },
  ]) {
    const direct = await fixture.baker.bake({
      font,
      rasterKey: fixture.rasterKey,
      packaging: { artifact: 'embedded' },
      descriptor: fixture.descriptor,
    });
    // A runtime bake writes uncompressed data and says so.
    const json = Buffer.from(direct.artifacts[0].bytes);
    const extension = JSON.parse(json.subarray(20, 20 + json.readUInt32LE(12))).extensions[fixture.baker.extension];
    assert.deepEqual([extension.payloadEncoding, extension.compression], ['ktx2', 'none']);
    const worker = await bakeThroughWorker(t, fixture, source);
    assert.equal(worker.ok, true);
    assert.equal(worker.rasterKey, direct.rasterKey);
    assert.deepEqual(worker.report, direct.report);
    assert.deepEqual(
      worker.artifacts.map(({ role, id, bytes, fingerprint }) => ({
        role,
        id,
        bytes: new Uint8Array(bytes),
        fingerprint,
      })),
      direct.artifacts,
    );
  }
});

async function bakeThroughWorker(t, fixture, source) {
  const originalAddEventListener = globalThis.addEventListener;
  const originalPostMessage = globalThis.postMessage;
  let listener;
  const response = Promise.withResolvers();
  globalThis.addEventListener = (type, value) => {
    if (type === 'message') listener = value;
  };
  globalThis.postMessage = (value) => {
    if (value.type === 'bake-raster-result-v0') response.resolve(value);
  };
  t.after(() => {
    restoreGlobal('addEventListener', originalAddEventListener);
    restoreGlobal('postMessage', originalPostMessage);
  });
  startRasterBakeWorker(fixture.baker, fixture.normalize);
  listener({
    data: {
      type: 'bake-raster-v0',
      id: 1,
      source: source.slice().buffer,
      sourceFingerprint: interSourceFingerprint,
      fontFaceIndex: 0,
      glyphCount: 2937,
      shapingFingerprint: interShapingFingerprint,
      rasterKey: fixture.rasterKey,
      options: fixture.options,
    },
  });
  return response.promise;
}

function restoreGlobal(name, value) {
  if (value === undefined) delete globalThis[name];
  else globalThis[name] = value;
}
