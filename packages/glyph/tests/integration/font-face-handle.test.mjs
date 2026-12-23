import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { Scene } from 'three/webgpu';

import {
  GlyphFontError,
  GlyphInputError,
  createFontStack,
  glyph,
  bitmap as portableBitmap,
  bitmap,
  msdf,
  slug,
  span,
  txt,
} from '@pmndrs/glyph';
import { bakeFont } from '@pmndrs/glyph/bake';
import msdfBaker from '@pmndrs/glyph/bakers/msdf';
import {
  id,
  defineGlyphConfig,
  defineGlyphSchema,
  resourceLease,
  createRasterCodecProgram,
  defineCodecBuffers,
  bitmapCodec,
} from '@pmndrs/glyph/core';
import { defineThreeConfig, ThreeConfig } from '@pmndrs/glyph/three';
import { acquireThreeHandleFont } from '../../dist/three/internal/handle-access.js';
import { boundTextFont } from '../../dist/three/text.js';
import { immutableFontVariantIdentity } from '../../dist/loaded-font.js';

const fontUrl = new URL('../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb', import.meta.url);
const bytes = await readFile(fontUrl);
const multiFormatBytes = await readFile(
  new URL('../../../../apps/r3f-hello-world/assets/inter-latin.font.glb', import.meta.url),
);
const iconSlugBytes = gunzipSync(
  await readFile(
    new URL('../../../../benches/fixtures/rendering/font-awesome-free-6.7.2-slug.font.glb.gz', import.meta.url),
  ),
);
const globe = '\uf0ac';
const portableCapabilities = Object.freeze({
  capabilities: Object.freeze(['storage-buffers', 'alias-vec2', 'alias-vec4', 'ordered-direct']),
  maxBufferBytes: 1024 * 1024,
  updateAlignment: 4,
  coalesceGapBytes: 64,
  rangeCallPenaltyBytes: 128,
  maxBuffersPerDraw: 8,
  maxResourcesPerDraw: 4,
  maxIndirectDraws: 0,
  fragmentationBudget: 4,
  wholeBufferThresholdBasisPoints: 7_500,
});
const portableSystemBuffers = defineCodecBuffers({
  stableGlyphId: {
    id: id.buffer('test.font-face-portable-config/stable-glyph'),
    scalar: 'u32',
    lanes: ['stableGlyphId'],
  },
  placementSlot: {
    id: id.buffer('test.font-face-portable-config/placement-slot'),
    scalar: 'u32',
    lanes: ['placementSlot'],
  },
});
await glyph.init();

function defineFontAwareConfig() {
  const schema = defineGlyphSchema({
    program: () => ({}),
    buffer: () => ({}),
    material: () => ({}),
    transform: () => ({}),
    batch: () => ({}),
    instance: () => ({}),
    instanceSpan: () => ({}),
  });
  return defineGlyphConfig({
    schema,
    fonts: { default: 'bitmap', formats: { bitmap: portableBitmap } },
    encode: ({ ids }) => ({
      descriptor: {
        capabilitySets: [portableCapabilities],
        programs: [
          createRasterCodecProgram(bitmapCodec, {
            namespace: 'font-face-test',
            system: portableSystemBuffers,
            capabilitySet: portableCapabilities,
            transformMode: 'direct',
            ids,
          }),
        ],
      },
    }),
    resolve: ({ payload }) => resourceLease({ payload }, () => undefined),
    renderer: () => ({
      decode: () => ({ result: undefined, commit: () => undefined, discard: () => undefined }),
      syncTransforms: () => undefined,
      dispose: () => undefined,
    }),
    root: {
      create: (context) => {
        assert.ok(context.fonts, 'a config with font formats receives its runtime-owned font store');
        const createText = (selection, options) => {
          const font = context.fonts.acquire(selection);
          const transform = {};
          let state = { ...options, font, transform };
          let controller;
          let disposed = false;
          try {
            controller = context.services.createText(state);
          } catch (error) {
            font.dispose();
            throw error;
          }
          return {
            update(update) {
              if (disposed) throw new Error('portable test text is disposed');
              const next = { ...state, ...update, font, transform };
              controller.update(next);
              state = next;
            },
            measure() {
              if (disposed) throw new Error('portable test text is disposed');
              return controller.measure();
            },
            dispose() {
              if (disposed) return;
              disposed = true;
              try {
                controller.dispose();
              } finally {
                font.dispose();
              }
            },
          };
        };
        return context.create(
          { acquireFont: (selection) => context.fonts.acquire(selection), createText },
          { boundary: undefined },
        );
      },
    },
  });
}

test('FontFace rejects legacy loader and unowned source/config forms at its public boundary', () => {
  assert.throws(() => glyph.fontFace({ baked: '/fonts/legacy.font.glb' }), {
    name: 'TypeError',
    message: /FontFace source must be a URL, Blob, or SerializedFontFace/,
  });
  assert.throws(
    () => glyph.fontFace(new Request('https://glyph.invalid/legacy.font.glb')),
    /FontFace source must be a URL, Blob, or SerializedFontFace/,
  );
  assert.throws(() => glyph.fontFace(new ArrayBuffer(0)), /FontFace source must be a URL, Blob, or SerializedFontFace/);
  assert.throws(
    () => glyph.fontFace('/fonts/config.font.glb', { src: '/fonts/other.font.glb' }),
    /FontFace config only accepts family and format/,
  );
  assert.throws(
    () => glyph.fontFace('/fonts/no-formats.font.glb', { format: [] }),
    /FontFace format array must not be empty/,
  );
  assert.throws(
    () =>
      glyph.fontFace('/fonts/forged-format.font.glb', {
        format: { raster: bitmap, options: { strikes: [16] } },
      }),
    /package-created raster-format request/,
  );
});

test('disposing a pending FontFace aborts its load and immediately releases its family alias', async () => {
  const originalFetch = globalThis.fetch;
  const started = Promise.withResolvers();
  let requestSignal;
  globalThis.fetch = async (_input, init) => {
    requestSignal = init?.signal;
    started.resolve();
    return new Promise((_resolve, reject) => {
      requestSignal.addEventListener('abort', () => reject(requestSignal.reason), { once: true });
    });
  };
  const source = new URL('https://glyph.invalid/pending-font-face.font.glb');
  const face = glyph.fontFace(source, {
    family: 'PendingFontFace',
    format: bitmap({ strikes: [16] }),
  });
  try {
    const pending = face.bitmap.load();
    await started.promise;
    face.dispose();
    assert.equal(requestSignal.aborted, true);
    await assert.rejects(pending, (error) => error instanceof DOMException && error.name === 'AbortError');
    const replacement = glyph.fontFace(source, {
      family: 'PendingFontFace',
      format: bitmap({ strikes: [16] }),
    });
    replacement.dispose();
  } finally {
    face.dispose();
    globalThis.fetch = originalFetch;
  }
});

test('a failed Blob read is evicted so the same FontFace can retry its source', async () => {
  let reads = 0;
  class RetryBlob extends Blob {
    arrayBuffer() {
      reads += 1;
      if (reads === 1) return Promise.reject(new Error('transient Blob read failure'));
      return Promise.resolve(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    }
  }
  const face = glyph.fontFace(new RetryBlob([], { type: 'model/gltf-binary' }), {
    family: 'RetryBlobFontFace',
    format: bitmap({ strikes: [16] }),
  });
  try {
    const failed = face.bitmap.load();
    await assert.rejects(failed, /transient Blob read failure/);
    const retry = face.bitmap.load();
    assert.notEqual(retry, failed);
    assert.equal(await retry, face.bitmap);
    assert.equal(reads, 2);
  } finally {
    face.dispose();
  }
});

test('a configured adapter snapshots nested text records at the shared controller seam', async () => {
  const handle = glyph.handle('font-face:portable-nested-state', defineFontAwareConfig());
  const face = glyph.fontFace(new Blob([bytes], { type: 'model/gltf-binary' }), {
    family: 'FontFacePortableNestedState',
    format: portableBitmap({ strikes: [16] }),
  });
  try {
    await face.load();
    const width = { mode: 'exact', size: 200 };
    const text = handle.createText(face, {
      text: 'A deliberately long line that must wrap after its exact width changes.',
      constraints: { width },
      layout: { wrap: 'word' },
    });
    const before = text.measure();
    assert.equal(before.width, 200);

    width.size = 40;
    text.update({ constraints: { width } });
    const after = text.measure();
    assert.equal(after.width, 40);
    assert.ok(after.lineCount > before.lineCount);
    text.dispose();
  } finally {
    face.dispose();
    handle.dispose();
  }
});

test('a structural GlyphConfig honors spread overrides and releases a handle created before failure', () => {
  const base = defineFontAwareConfig();
  let releases = 0;
  const failing = {
    ...base,
    root: {
      create(context) {
        context.create({}, { boundary: undefined, dispose: () => (releases += 1) });
        throw new Error('intentional config construction failure');
      },
    },
  };

  assert.throws(() => glyph.handle('font-face:factory-failure', failing), /intentional config construction failure/);
  assert.equal(releases, 1, 'the root operation releases partially constructed handle state exactly once');

  const reused = glyph.handle('font-face:factory-failure', base);
  reused.dispose();
});

test('configured renderer disposal preserves a first thrown undefined while completing later cleanup', async () => {
  const face = glyph.fontFace(new Blob([bytes], { type: 'model/gltf-binary' }), {
    family: 'ConfiguredRendererRawDisposal',
    format: portableBitmap({ strikes: [16] }),
  });
  await face.load();

  try {
    for (const [index, laterFailure] of [undefined, false].entries()) {
      const base = defineFontAwareConfig();
      const rootName = `raw-disposal-${String(index)}`;
      let configuredDisposals = 0;
      let defaultDisposals = 0;
      let projectorReleases = 0;
      const defaultRenderer = {
        decode: () => ({ result: undefined, commit: () => undefined, discard: () => undefined }),
        syncTransforms: () => undefined,
        dispose: () => {
          defaultDisposals += 1;
          if (laterFailure !== undefined) throw laterFailure;
        },
      };
      const config = {
        ...base,
        resolve: ({ payload }) => resourceLease({ payload }, () => (projectorReleases += 1)),
        renderer: ({ boundary }) => ({
          decode: () => ({ result: undefined, commit: () => undefined, discard: () => undefined }),
          syncTransforms: () => undefined,
          dispose: () => {
            if (boundary !== rootName) return;
            configuredDisposals += 1;
            throw undefined;
          },
        }),
        root: {
          create(context) {
            return base.root.create({
              ...context,
              create(extension, options) {
                return context.create(extension, {
                  ...options,
                  boundary: context.name,
                  ...(context.name === rootName ? { defaultRenderer } : {}),
                });
              },
            });
          },
        },
      };
      const handle = glyph.handle(`font-face:raw-disposal:${String(index)}`, config);
      const root = handle(rootName);
      const text = root.createText(face, { text: `raw disposal ${String(index)}` });
      try {
        glyph.shape();
        assert.ok(projectorReleases === 0, 'the accepted projector retains its resource before root disposal');
        let caught = false;
        let caughtValue;
        try {
          root.dispose();
        } catch (error) {
          caught = true;
          caughtValue = error;
        }
        assert.equal(caught, true, `case ${String(index)} rethrows the configured renderer failure`);
        assert.equal(Object.is(caughtValue, undefined), true, `case ${String(index)} preserves first raw identity`);
        assert.equal(configuredDisposals, 1, `case ${String(index)} disposes the configured renderer once`);
        assert.equal(defaultDisposals, 1, `case ${String(index)} continues through default-renderer cleanup`);
        assert.ok(projectorReleases > 0, `case ${String(index)} continues through projector resource cleanup`);
        const releases = projectorReleases;
        root.dispose();
        assert.deepEqual(
          [configuredDisposals, defaultDisposals, projectorReleases],
          [1, 1, releases],
          `case ${String(index)} repeated public disposal is terminal and idempotent`,
        );
      } finally {
        text.dispose();
        handle.dispose();
      }
    }
  } finally {
    face.dispose();
  }
});

test('a loaded FontFace constructs an imperative Three Text and owns its hidden Font lease', async () => {
  const handle = glyph.handle('three:font-face-imperative', ThreeConfig);
  const face = glyph.fontFace(new Blob([bytes], { type: 'model/gltf-binary' }), {
    family: 'FontFaceImperative',
    format: bitmap({ strikes: [16] }),
  });
  try {
    assert.equal(face.default, face);
    assert.notEqual(face.bitmap, face, 'the aggregate face and exact format selection have distinct load scopes');
    assert.equal(face.bitmap, face.bitmap, 'declared format members have stable identity');
    assert.equal(face.isLoaded(), false);
    assert.equal(face.bitmap.isLoaded(), false);
    assert.throws(
      () => handle.createText({ font: face, text: 'too early' }),
      (error) => error instanceof GlyphFontError && error.reason === 'FONT_FACE_FORMAT_NOT_LOADED',
    );

    const load = face.load();
    assert.equal(face.load(), load, 'concurrent callers share one FontFace load operation');
    assert.equal(await load, face);
    assert.equal(face.load(), load, 'a loaded FontFace keeps the same settled promise');
    assert.equal(face.isLoaded(), true);
    assert.equal(face.bitmap.isLoaded(), true);
    const text = handle.createText({ font: face, text: 'loaded' });
    assert.equal(text.font, face, 'text.font returns the FontFace it was given');
    const mountedFont = boundTextFont(text);
    const scene = new Scene();
    scene.add(text);
    assert.equal(text.parent, scene);
    assert.equal(mountedFont.raster, bitmap);

    face.dispose();
    assert.equal(mountedFont.disposed, false, 'Text retains its independent mounted Font lease');
    text.dispose();
    assert.equal(mountedFont.disposed, true);
  } finally {
    face.dispose();
    handle.dispose();
  }
});

test('an undeclared FontFace load discovers every authoritative format for different handle defaults', async () => {
  const msdfHandle = glyph.handle('three:font-face-default-msdf', ThreeConfig);
  const slugHandle = glyph.handle('three:font-face-default-slug', defineThreeConfig({ defaultFontFormat: 'slug' }));
  const face = glyph.fontFace(new Blob([multiFormatBytes], { type: 'model/gltf-binary' }), {
    family: 'FontFaceHandleDefaults',
  });
  let msdfText;
  let slugText;
  try {
    assert.equal(face.isLoaded(), false);
    const load = face.load();
    assert.equal(face.load(), load);
    assert.equal(await load, face);
    assert.equal(face.isLoaded(), true);
    msdfText = msdfHandle.createText({ font: face, text: 'MSDF default' });
    slugText = slugHandle.createText({ font: face, text: 'Slug default' });
    assert.equal(boundTextFont(msdfText).raster, msdf);
    assert.equal(boundTextFont(slugText).raster, slug);
  } finally {
    msdfText?.dispose();
    slugText?.dispose();
    face.dispose();
    msdfHandle.dispose();
    slugHandle.dispose();
  }
});

test('formats() retries after failed main-font inspection', async () => {
  const originalFetch = globalThis.fetch;
  const source = new URL(`https://glyph.invalid/font-face-formats-${Date.now()}.font.glb`);
  let requests = 0;
  globalThis.fetch = async (input) => {
    assert.equal(new URL(input instanceof Request ? input.url : input).href, source.href);
    requests += 1;
    return new Response(requests === 1 ? new Uint8Array([0, 1, 2, 3]) : multiFormatBytes);
  };
  const face = glyph.fontFace(source, { family: 'FontFaceFormatInspectionRetry' });
  try {
    const failed = face.formats();
    assert.equal(face.formats(), failed);
    await assert.rejects(failed);
    const retry = face.formats();
    assert.notEqual(retry, failed);
    const formats = await retry;
    assert.deepEqual(formats, ['bitmap', 'msdf', 'slug']);
    assert.equal(face.formats(), retry);
    assert.equal(await face.formats(), formats);
    assert.equal(requests, 2);
  } finally {
    face.dispose();
    globalThis.fetch = originalFetch;
  }
});

test('FontFace family aliases reject collisions and Blob declarations load through the shared library', async () => {
  const handle = glyph.handle('three:font-face-blob', ThreeConfig);
  const first = glyph.fontFace(new Blob([bytes], { type: 'model/gltf-binary' }), {
    family: 'FontFaceBlob',
    format: bitmap({ strikes: [16] }),
  });
  try {
    assert.throws(() => glyph.fontFace('/other.font.glb', { family: 'FontFaceBlob' }), /already exists/);
    await first.load();
    const text = handle.createText({ font: 'FontFaceBlob', text: 'blob' });
    assert.equal(text.font, first, 'a family name reads as the FontFace it names');
    assert.equal(boundTextFont(text).raster, bitmap);
    text.dispose();
  } finally {
    first.dispose();
    handle.dispose();
  }
});

test('an explicit FontFace clone transfers one selected format without invalidating its source', async () => {
  const source = glyph.fontFace(new Blob([multiFormatBytes], { type: 'model/gltf-binary' }), {
    family: 'FontFaceTransferSource',
    format: [msdf, slug],
  });
  let serialized;
  try {
    const [snapshot, transfer] = await source.slug.clone();
    serialized = structuredClone(snapshot, { transfer });

    assert.equal(source.slug.isLoaded(), true);
    assert.equal(source.msdf.isLoaded(), false, 'an exact clone does not load sibling formats');
    assert.deepEqual(
      snapshot.rasters.map(({ kind }) => kind),
      ['slug'],
    );
    assert.equal(snapshot.data.byteLength, 0, 'posting the copied snapshot detaches only its transfer buffers');
    assert.equal(source.slug.isLoaded(), true, 'transferring the clone leaves the originating FontFace intact');
  } finally {
    source.dispose();
  }

  const receivedMainData = serialized.data;
  const received = glyph.fontFace(serialized, {
    family: 'FontFaceTransferReceiver',
    format: slug,
  });
  const handle = glyph.handle('three:font-face-transfer', defineThreeConfig({ defaultFontFormat: 'slug' }));
  let text;
  try {
    assert.equal(receivedMainData.byteLength, 0, 'glyph.fontFace() claims the received buffers into private ownership');
    assert.equal(await received.slug.load(), received.slug);
    text = handle.createText({ font: received.slug, text: 'transferred' });
    assert.equal(boundTextFont(text).raster, slug);
  } finally {
    text?.dispose();
    received.dispose();
    handle.dispose();
  }
});

test('a declared format rejects when the authoritative font does not implement it', async () => {
  const face = glyph.fontFace(new Blob([bytes], { type: 'model/gltf-binary' }), {
    family: 'FontFaceMissingDeclaredTechnique',
    format: slug,
  });
  try {
    await assert.rejects(
      face.slug.load(),
      (error) =>
        error instanceof GlyphFontError &&
        error.reason === 'FONT_FACE_FORMAT_UNAVAILABLE' &&
        /does not implement the declared/.test(error.message),
    );
    assert.equal(face.slug.isLoaded(), false);
    assert.equal(face.isLoaded(), false);
  } finally {
    face.dispose();
  }
});

/** An MSDF Latin face and a Slug icon face, the stack Issue 15 asks plain Three to build without hooks. */
function latinAndIconFaces(prefix) {
  const latin = glyph.fontFace(new Blob([multiFormatBytes], { type: 'model/gltf-binary' }), {
    family: `${prefix}Latin`,
    format: msdf,
  });
  const icons = glyph.fontFace(new Blob([iconSlugBytes], { type: 'model/gltf-binary' }), {
    family: `${prefix}Icons`,
    format: slug,
  });
  return { latin, icons };
}

/** The shaped columns two texts must share to be the same layout. */
function shapedColumns(text) {
  const glyphs = text.glyphs();
  const count = glyphs.glyphCount;
  return {
    glyphCount: count,
    glyphIds: Array.from(glyphs.glyphIds.subarray(0, count)),
    glyphFontSlots: Array.from(glyphs.glyphFontSlots.subarray(0, count)),
    x: Array.from(glyphs.x.subarray(0, count)),
    width: text.measure().width,
  };
}

/** Leases held on the immutable variant behind a loaded face's Font on one handle. */
function variantLeases(handle, face) {
  const font = acquireThreeHandleFont(handle, face);
  try {
    return immutableFontVariantIdentity(font).leases - 1;
  } finally {
    font.dispose();
  }
}

test('a font stack of FontFace selections shapes like one built from their Fonts in plain Three', async () => {
  const handle = glyph.handle('three:font-face-stack', ThreeConfig);
  const { latin, icons } = latinAndIconFaces('FaceStack');
  const fonts = [];
  const texts = [];
  try {
    await Promise.all([latin.load(), icons.load()]);
    fonts.push(acquireThreeHandleFont(handle, latin), acquireThreeHandleFont(handle, icons));
    const fromFaces = handle.createText({ font: createFontStack(latin, icons), text: `Hello ${globe}` });
    const fromFonts = handle.createText({ font: createFontStack(fonts[0], fonts[1]), text: `Hello ${globe}` });
    texts.push(fromFaces, fromFonts);

    const shaped = shapedColumns(fromFaces);
    assert.deepEqual(shaped, shapedColumns(fromFonts));
    assert.equal(new Set(shaped.glyphFontSlots).size, 2, 'the icon falls back to the Slug face');
    assert.deepEqual(
      boundTextFont(fromFaces).fonts.map((font) => font.raster),
      [msdf, slug],
      'the text binds the Fonts it leased, in stack order',
    );

    const mixed = handle.createText({ font: createFontStack(latin, fonts[1]), text: `Hello ${globe}` });
    texts.push(mixed);
    assert.deepEqual(shapedColumns(mixed), shaped, 'a stack may mix a FontFace with a Font');
    assert.equal(
      boundTextFont(mixed).fonts[1],
      fonts[1],
      'a Font named in the stack is bound as given, not leased again',
    );
  } finally {
    for (const text of texts) text.dispose();
    for (const font of fonts) font.dispose();
    latin.dispose();
    icons.dispose();
    handle.dispose();
  }
});

test('a text releases the Font leases of a face stack on font change and dispose, never the faces', async () => {
  const handle = glyph.handle('three:font-face-stack-leases', ThreeConfig);
  const { latin, icons } = latinAndIconFaces('FaceStackLeases');
  try {
    await Promise.all([latin.load(), icons.load()]);
    const stack = createFontStack(latin, icons);
    const text = handle.createText({ font: stack, text: `Hello ${globe}` });
    assert.equal(text.font, stack, 'text.font returns the stack it was given');
    const leased = boundTextFont(text).fonts;
    assert.ok(
      leased.every((font) => !font.disposed),
      'the text leases one Font for each face',
    );

    text.font = stack;
    assert.equal(boundTextFont(text).fonts, leased, 'naming the same stack again keeps its leases');
    text.set({ style: { fontSize: 20 } });
    assert.equal(boundTextFont(text).fonts, leased, 'an update that leaves the font alone keeps its leases');

    text.font = latin;
    assert.ok(
      leased.every((font) => font.disposed),
      'a font change releases every lease the stack took',
    );
    assert.equal(text.font, latin);
    const single = boundTextFont(text);
    assert.equal(single.raster, msdf);

    text.font = stack;
    assert.equal(single.disposed, true, 'the single-face lease is released on font change too');
    const relet = boundTextFont(text).fonts;
    text.dispose();
    assert.ok(
      relet.every((font) => font.disposed),
      'dispose releases the stack leases',
    );
    assert.equal(latin.disposed, false, 'a text never disposes the faces it names');
    assert.equal(icons.disposed, false);
    assert.equal(icons.isLoaded(), true);
  } finally {
    latin.dispose();
    icons.dispose();
    handle.dispose();
  }
});

test('text.font returns the font as given, so no lease a text owns reaches the caller', async () => {
  const handle = glyph.handle('three:font-face-read-back', ThreeConfig);
  const { latin, icons } = latinAndIconFaces('ReadBack');
  const other = glyph.fontFace(new Blob([multiFormatBytes], { type: 'model/gltf-binary' }), {
    family: 'ReadBackOther',
    format: msdf,
  });
  const texts = [];
  try {
    await Promise.all([latin.load(), icons.load(), other.load()]);
    const first = handle.createText({ font: latin, text: 'first' });
    const second = handle.createText({ font: first.font, text: 'second' });
    texts.push(first, second);
    assert.equal(second.font, latin, 'a font read from one text and given to another is the caller-owned face');

    first.font = other;
    assert.equal(boundTextFont(second).disposed, false, "another text's font change leaves this text's lease alone");
    second.set({ style: { fontSize: 20 } });
    first.dispose();
    second.set({ style: { fontSize: 24 } });
    assert.equal(boundTextFont(second).disposed, false, "another text's dispose leaves this text's lease alone");

    const stack = createFontStack(latin, icons);
    const stacked = handle.createText({ font: stack, text: 'stacked' });
    texts.push(stacked);
    assert.equal(stacked.font, stack);
    const leased = boundTextFont(stacked).fonts;
    latin.dispose();
    stacked.set({ style: { fontSize: 20 } });
    second.set({ style: { fontSize: 28 } });
    assert.ok(
      leased.every((font) => !font.disposed),
      'disposing the face text.font returned leaves every text drawing from its own lease',
    );
  } finally {
    for (const text of texts) if (!text.disposed) text.dispose();
    latin.dispose();
    icons.dispose();
    other.dispose();
    handle.dispose();
  }
});

test('a span names a FontFace selection or a face stack and leases its Font while the text names it', async () => {
  const handle = glyph.handle('three:font-face-span', ThreeConfig);
  const { latin, icons } = latinAndIconFaces('FaceSpan');
  const texts = [];
  let iconFont;
  try {
    await Promise.all([latin.load(), icons.load()]);
    iconFont = acquireThreeHandleFont(handle, icons);
    const fromFace = handle.createText({ font: latin, text: txt`plain ${span(icons)`${globe}`}` });
    const fromStack = handle.createText({
      font: latin,
      text: txt`plain ${span(createFontStack(icons, latin), { fontSize: 24 })`${globe}`}`,
    });
    const fromFont = handle.createText({ font: createFontStack(latin, icons), text: `plain ${globe}` });
    texts.push(fromFace, fromStack, fromFont);
    assert.deepEqual(shapedColumns(fromFace).glyphIds, shapedColumns(fromFont).glyphIds);
    assert.equal(new Set(shapedColumns(fromFace).glyphFontSlots).size, 2);
    assert.equal(new Set(shapedColumns(fromStack).glyphFontSlots).size, 2);

    // A twin naming the icon's Font holds every lease the engine takes, and none for a face.
    const twin = handle.createText({ font: latin, text: txt`plain ${span(iconFont)`${globe}`}` });
    texts.push(twin);
    const withSpans = variantLeases(handle, icons);
    twin.text = 'plain';
    const engineReleased = withSpans - variantLeases(handle, icons);
    fromFace.text = 'plain';
    assert.equal(
      withSpans - variantLeases(handle, icons),
      2 * engineReleased + 1,
      'replacing the text releases the span lease as well',
    );
    const beforeDispose = variantLeases(handle, icons);
    twin.dispose();
    const twinDisposed = beforeDispose - variantLeases(handle, icons);
    fromStack.dispose();
    assert.equal(
      beforeDispose - variantLeases(handle, icons),
      2 * twinDisposed + 1,
      'dispose releases the span stack lease as well',
    );
  } finally {
    for (const text of texts) text.dispose();
    iconFont?.dispose();
    latin.dispose();
    icons.dispose();
    handle.dispose();
  }
});

test('a face stack refuses an unloaded face, a duplicate, and a face from no glyph runtime', async () => {
  const handle = glyph.handle('three:font-face-stack-errors', ThreeConfig);
  const { latin, icons } = latinAndIconFaces('FaceStackErrors');
  const unloaded = glyph.fontFace(new Blob([bytes], { type: 'model/gltf-binary' }), {
    family: 'FaceStackErrorsUnloaded',
    format: bitmap({ strikes: [16] }),
  });
  let latinFont;
  try {
    await Promise.all([latin.load(), icons.load()]);
    latinFont = acquireThreeHandleFont(handle, latin);
    const before = variantLeases(handle, icons);

    assert.throws(
      () => handle.createText({ font: createFontStack(icons, unloaded), text: 'not loaded' }),
      (error) => error instanceof GlyphFontError && error.reason === 'FONT_FACE_FORMAT_NOT_LOADED',
    );
    assert.equal(variantLeases(handle, icons), before, 'a refused stack releases the leases it took');
    assert.throws(
      () => handle.createText({ font: latin, text: txt`${span(unloaded)`late`}` }),
      (error) => error instanceof GlyphFontError && error.reason === 'FONT_FACE_FORMAT_NOT_LOADED',
    );

    assert.throws(() => createFontStack(latin, icons, latin), {
      name: 'TypeError',
      message: /same font more than once/,
    });
    assert.throws(
      () => handle.createText({ font: createFontStack(latin, latinFont), text: 'duplicate' }),
      (error) =>
        error instanceof GlyphInputError &&
        error.path.join('.') === 'font' &&
        /same font more than once on this handle/.test(error.message),
      'a face and a Font loaded from it are one font',
    );
    assert.throws(
      () => handle.createText({ font: latin, text: txt`${span(createFontStack(latinFont, latin))`twice`}` }),
      (error) => error instanceof GlyphInputError && error.path.join('.') === 'text.spans.0.font',
    );

    const forged = Object.freeze({ family: 'Forged', format: msdf, face: undefined, load: () => undefined });
    assert.throws(() => createFontStack(latin, forged), { name: 'TypeError', message: /not created by this package/ });

    const stale = glyph.fontFace(new Blob([multiFormatBytes], { type: 'model/gltf-binary' }), { format: msdf });
    await stale.load();
    const staleStack = createFontStack(stale, icons);
    stale.dispose();
    assert.throws(() => createFontStack(stale), { name: 'TypeError', message: /has been disposed/ });
    assert.throws(
      () => handle.createText({ font: staleStack, text: 'stale' }),
      (error) =>
        error instanceof GlyphInputError && error.path.join('.') === 'font' && /has been disposed/.test(error.message),
    );
    assert.equal(variantLeases(handle, icons), before);

    const text = handle.createText({ font: latin, text: 'kept' });
    const kept = boundTextFont(text);
    assert.throws(
      () => text.set({ font: staleStack }),
      (error) => error instanceof GlyphInputError && error.path.join('.') === 'font',
    );
    assert.equal(text.font, latin, 'a refused font leaves text.font as it was');
    assert.equal(boundTextFont(text), kept, 'a refused font keeps the text and its lease');
    assert.equal(kept.disposed, false);
    text.dispose();
  } finally {
    latinFont?.dispose();
    unloaded.dispose();
    latin.dispose();
    icons.dispose();
    handle.dispose();
  }
});

test('a FontFace loads an MSDF font with either compression and clones the compressed one', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-msdf-storage-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = fileURLToPath(
    new URL('../../../../benches/fixtures/fonts/noto-sans-cjk-showcase-v0/NotoSansCJKjp-Showcase.otf', import.meta.url),
  );
  const handle = glyph.handle('three:font-face-msdf-storage', defineThreeConfig({ defaultFontFormat: 'msdf' }));
  t.after(() => handle.dispose());
  const pages = [];
  for (const compression of ['none', 'deflate']) {
    const output = join(root, `${compression}.font.glb`);
    await bakeFont({
      input,
      output,
      font: { fontFaceIndex: 0 },
      rasters: [{ baker: msdfBaker, packaging: { artifact: 'embedded' }, options: { emSize: 32, pixelRange: 4 } }],
      compression,
    });
    const baked = await readFile(output);
    // Declaring no format discovers it from what the file advertises.
    const face = glyph.fontFace(new Blob([baked]), { family: `MsdfStorage-${compression}` });
    try {
      await face.load();
      const format = msdf({ emSize: 32, pixelRange: 4 });
      const source = glyph.fontFace(new Blob([baked]), { format });
      await source.msdf.load();
      const text = handle.createText({ font: source.msdf, text: 'A' });
      const font = boundTextFont(text);
      assert.equal(font.raster, msdf);
      pages.push(font.variant().data.pages);
      if (compression === 'deflate') {
        const [snapshot, transfer] = await source.msdf.clone();
        assert.equal(snapshot.rasters[0].version, 0);
        const received = glyph.fontFace(structuredClone(snapshot, { transfer }), { format });
        try {
          await received.msdf.load();
          const copy = handle.createText({ font: received.msdf, text: 'A' });
          assert.deepEqual(boundTextFont(copy).variant().data.pages, font.variant().data.pages);
          copy.dispose();
        } finally {
          received.dispose();
        }
      }
      text.dispose();
      // Other options miss the key. The carried raster is decoded before that is reported, with either compression, so a
      // readable one reports the generation failure and an unreadable one reports why it cannot be read.
      for (const [carried, cause] of [
        [baked, /runtime generation requires retained source bytes/],
        [damageFirstPage(baked), /invalid KTX2|invalid compressed MSDF page/],
      ]) {
        const other = glyph.fontFace(new Blob([carried]), { format: msdf({ emSize: 48 }) });
        await assert.rejects(other.msdf.load(), (error) => cause.test(`${error.message} ${error.cause?.message}`));
        other.dispose();
      }
      source.dispose();
    } finally {
      face.dispose();
    }
  }
  assert.deepEqual(pages[1], pages[0]);
});

/** Flips the first byte of the first MSDF page: the KTX2 identifier, or the zlib header. */
function damageFirstPage(baked) {
  const damaged = new Uint8Array(baked);
  const jsonLength = new DataView(damaged.buffer).getUint32(12, true);
  const document = JSON.parse(new TextDecoder().decode(damaged.subarray(20, 20 + jsonLength)));
  const [page] = document.extensions.PMNDRS_font_distance_field.pages;
  const view = document.bufferViews[page.variants[0].source.bufferView];
  damaged[20 + jsonLength + 8 + view.byteOffset] ^= 0xff;
  return damaged;
}
