import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { constants, deflateSync, zstdCompressSync } from 'node:zlib';
import * as fc from 'fast-check';

import { bitmap, glyph, GlyphFontError, msdf, slug } from '@pmndrs/glyph';
import { bakeFont } from '@pmndrs/glyph/bake';
import { bitmapBaker } from '@pmndrs/glyph/bakers/bitmap';
import { slugBaker } from '@pmndrs/glyph/bakers/slug';
import { msdfBaker } from '@pmndrs/glyph/bakers/msdf';
import { defineThreeConfig } from '@pmndrs/glyph/three';
import { BitmapArtifactValidationError, validateBitmapArtifact } from '../../dist/bakers/bitmap-validator.js';
import { MsdfArtifactValidationError, validateMsdfArtifact } from '../../dist/bakers/msdf-validator.js';
import { SlugArtifactValidationError, validateSlugArtifact } from '../../dist/bakers/slug-validator.js';
import { encodeGlb } from '../../dist/internal/compose-bake.js';
import { fingerprint128, fingerprintDomain } from '../../dist/internal/content-digest.js';
import { RASTER_DECOMPRESSORS } from '../../dist/internal/raster-storage.js';
import { resolveRasterBakePlan } from '../../dist/internal/raster-bake-plan.js';
import { COMPRESS, compressRasterPlans } from '../../dist/node/raster-compress.js';
import { boundTextFont } from '../../dist/three/text.js';
import { interPath, LATIN_CAPITALS, latinCapitals } from '../support/subset-font.mjs';

const capitals = await latinCapitals();
const identity = {
  sourceFingerprint: capitals.sourceFingerprint,
  shapingFingerprint: capitals.shapingFingerprint,
  glyphCount: capitals.glyphCount,
};
const GLYPHS = capitals.glyphCount;
const external = { artifact: 'external' };
const COMPRESSIONS = ['none', 'deflate', 'zstd'];

await glyph.init();

/** One built-in raster's compressed data: where each of its streams lives and what its document declares. */
const formats = [
  {
    format: msdf,
    baker: msdfBaker,
    options: { emSize: 16 },
    request: () => msdf({ emSize: 16 }),
    extension: 'PMNDRS_font_distance_field',
    encoding: 'rows-up',
    validate: validateMsdfArtifact,
    ValidationError: MsdfArtifactValidationError,
    variant: (raster) => raster.pages[0].variants[0],
    streams: [
      [
        'page',
        (raster) => raster.pages[0].variants[0].source,
        (raster) => raster.pages[0].width * raster.pages[0].height * 4,
      ],
      ['records', (raster) => ({ bufferView: raster.recordBufferView }), () => GLYPHS * 20],
    ],
    pageStreams: (raster) => raster.pages.map((page) => [page.variants[0].source]),
    enlarge: (raster) => Object.assign(raster.pages[0], { width: 16_384, height: 16_384 }),
  },
  {
    format: slug,
    baker: slugBaker,
    options: undefined,
    request: () => slug,
    extension: 'PMNDRS_font_slug',
    encoding: 'delta-split',
    variant: (raster) => raster.pages[0].curve.variants[0],
    validate: validateSlugArtifact,
    ValidationError: SlugArtifactValidationError,
    streams: [
      ['curve', (raster) => raster.pages[0].curve.variants[0].source, (raster) => curveBytes(raster.pages[0])],
      ['header', (raster) => raster.pages[0].headerResource.source, (raster) => headerBytes(raster.pages[0])],
      ['reference', (raster) => raster.pages[0].referenceResource.source, (raster) => referenceBytes(raster.pages[0])],
      ['records', (raster) => ({ bufferView: raster.recordBufferView }), () => GLYPHS * 40],
    ],
    pageStreams: (raster) =>
      raster.pages.map((page) => [
        page.curve.variants[0].source,
        page.headerResource.source,
        page.referenceResource.source,
      ]),
    enlarge: (raster) => Object.assign(raster.pages[0].curve, { width: 16_384, height: 16_384 }),
  },
  {
    format: bitmap,
    baker: bitmapBaker,
    options: { strikes: [16, 32] },
    request: () => bitmap({ strikes: [16, 32] }),
    extension: 'PMNDRS_font_bitmap',
    encoding: 'split',
    variant: (raster) => raster.strikes[0].pages[0].variants[0],
    validate: validateBitmapArtifact,
    ValidationError: BitmapArtifactValidationError,
    streams: [
      [
        'page',
        (raster) => raster.strikes[0].pages[0].variants[0].source,
        (raster) => raster.strikes[0].pages[0].width * raster.strikes[0].pages[0].height,
      ],
      ['records', (raster) => ({ bufferView: raster.strikes[0].recordBufferView }), () => GLYPHS * 20],
    ],
    pageStreams: (raster) => raster.strikes.flatMap((strike) => strike.pages.map((page) => [page.variants[0].source])),
    enlarge: (raster) => Object.assign(raster.strikes[0].pages[0], { width: 16_384, height: 16_384 }),
  },
];

/** Each algorithm: one stream a bake could write, the loader's words for a damaged one, and the call that starts it. */
const algorithms = [
  {
    compression: 'deflate',
    compress: deflateSync,
    long: 'inflates past its declared size',
    short: 'ends short of its declared size',
    decoder: [globalThis, 'DecompressionStream'],
  },
  {
    compression: 'zstd',
    compress: (bytes) => zstdCompressSync(bytes, { params: { [constants.ZSTD_c_checksumFlag]: 1 } }),
    long: 'does not hold',
    short: 'does not hold',
    decoder: [WebAssembly, 'instantiate'],
  },
];

const bakeRoot = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-storage-'));
after(() => rm(bakeRoot, { recursive: true, force: true }));
const bakes = new Map();
/** Each distinct bake runs once; its readers copy before they edit. */
function once(key, bake) {
  if (!bakes.has(key)) bakes.set(key, bake());
  return bakes.get(key);
}

/** The raster baker's own artifact, plain or compressed. */
function rasterBake(spec, compression) {
  return once(`raster ${spec.baker.kind} ${compression}`, async () => {
    const plan = await resolveRasterBakePlan({ baker: spec.baker, packaging: external, options: spec.options });
    const [chosen] = compressRasterPlans([plan], compression);
    const request = {
      font: capitals,
      packaging: external,
      descriptor: plan.descriptor,
      rasterKey: plan.rasterKey,
    };
    return { plan, compressedPlan: chosen, result: await chosen.baker.bake(request) };
  });
}

/** A whole baked font: the core file, and the companion when the raster is external. */
function fontBake(spec, artifact, compression) {
  const name = `${spec.baker.kind}-${artifact}-${compression}`;
  return once(name, async () => {
    const report = await bakeFont({
      input: interPath,
      output: join(bakeRoot, name, 'font.font.glb'),
      font: { fontFaceIndex: 0 },
      unicodeRanges: LATIN_CAPITALS,
      rasters: [{ baker: spec.baker, packaging: { artifact }, options: spec.options }],
      compression,
    });
    const files = report.execution.outputs;
    const companion = files.find(({ role }) => role === 'raster');
    return {
      core: await readFile(files.find(({ role }) => role !== 'raster').file),
      raster: companion && (await readFile(companion.file)),
    };
  });
}

for (const [spec, algorithm] of formats.flatMap((format) => algorithms.map((each) => [format, each]))) {
  const { kind } = spec.baker;
  const { compression, compress } = algorithm;

  test(`${compression} ${kind} payloads decode to the plain bake's data and reject damage`, async (t) => {
    const { plan, result: plain } = await rasterBake(spec, 'none');
    const { compressedPlan, result: compressed } = await rasterBake(spec, compression);
    assert.equal(compressedPlan.rasterKey, plan.rasterKey);
    assert.equal(compressedPlan.baker.version, 0);
    assert.deepEqual(compressRasterPlans([plan], 'none'), [plan]);
    const artifact = compressed.artifacts[0];
    assert.equal(compressed.version, 0);
    assert.equal(compressed.rasterKey, plain.rasterKey);
    assert.equal(compressed.report.gpuBytes, plain.report.gpuBytes);
    assert.equal(compressed.report.serializedBytes, artifact.bytes.byteLength);
    assert.ok(artifact.bytes.byteLength < plain.artifacts[0].bytes.byteLength);
    assert.equal(artifact.fingerprint, fingerprint128(artifact.bytes, fingerprintDomain.artifact));

    const context = { ...identity, glyphIdWidth: 16, descriptor: plan.descriptor, rasterKey: plan.rasterKey };
    await spec.validate(plain.artifacts[0].bytes, context);
    await spec.validate(artifact.bytes, context);
    const rejectsValidation = (bytes, code, message = '', overrides = {}) =>
      assert.rejects(
        spec.validate(bytes, { ...context, ...overrides }),
        (error) =>
          error instanceof spec.ValidationError &&
          error.issues.some((issue) => issue.code === code && issue.message.includes(message)),
      );

    async function decode(bytes, version = 0, signal) {
      const { document, views } = glb(bytes);
      const data = await spec.format.decode(
        { handle: 7, ...identity },
        {
          font: 7,
          handle: 11,
          kind,
          extension: spec.extension,
          version,
          rasterKey: plan.rasterKey,
          extensionData: document.extensions[spec.extension],
          view: (index) => views[index],
          resource: async (resource) => views[resource.bufferView],
          dispose() {},
        },
        signal,
      );
      t.after(() => spec.format.dispose(data));
      return data;
    }

    assert.deepEqual(await decode(artifact.bytes), await decode(plain.artifacts[0].bytes));

    const extension = glb(artifact.bytes).document.extensions[spec.extension];
    const { views: streams } = glb(artifact.bytes);
    assert.deepEqual(
      compressed.report.pages.map(({ encodedBytes }) => encodedBytes),
      spec
        .pageStreams(extension)
        .map((page) => page.reduce((total, { bufferView }) => total + streams[bufferView].length, 0)),
    );
    for (const [name, select, length] of spec.streams) {
      const view = select(extension).bufferView;
      const expected = length(extension);
      const damages = [
        [
          (stream) => {
            stream[stream.length >> 1] ^= 1;
            return stream;
          },
          'invalid compressed',
        ],
        [(stream) => Buffer.concat([stream, stream]), 'invalid compressed'],
        [() => compress(new Uint8Array(expected + 1)), algorithm.long],
        [() => compress(new Uint8Array(expected - 1)), algorithm.short],
      ];
      for (const [edit, message] of damages) {
        const bytes = rewrite(artifact.bytes, (_, views) => (views[view] = edit(new Uint8Array(views[view]))));
        await assert.rejects(decode(bytes), (error) => {
          assert.ok(error instanceof GlyphFontError, name);
          assert.match(error.message, new RegExp(message), name);
          return true;
        });
        await rejectsValidation(bytes, 'COMPRESSED_PAYLOAD', message);
      }
    }

    // Cutting any compressed stream anywhere is refused, by the loader and by the validator.
    await fc.assert(
      fc.asyncProperty(
        fc.nat({ max: spec.streams.length - 1 }),
        fc.double({ min: 0, max: 1, maxExcluded: true, noNaN: true }),
        async (stream, at) => {
          const [, select] = spec.streams[stream];
          const view = select(extension).bufferView;
          const cut = rewrite(artifact.bytes, (_, views) => {
            // At least one byte stays: an empty buffer view is invalid glTF and never reaches the payload check.
            views[view] = views[view].subarray(0, 1 + Math.floor(at * (views[view].length - 1)));
          });
          await assert.rejects(
            decode(cut),
            (error) => error instanceof GlyphFontError && error.message.includes('invalid compressed'),
          );
          await rejectsValidation(cut, 'COMPRESSED_PAYLOAD', 'invalid compressed');
        },
      ),
      // One byte left, and one byte short of whole.
      {
        seed: 0x504d4e44,
        numRuns: 24,
        examples: [
          [0, 0],
          [0, 1 - Number.EPSILON],
        ],
      },
    );

    // The two ids differ in nothing but the two storage fields, the page container and the payloads.
    const declared = (bytes) => glb(bytes).document.extensions[spec.extension];
    assert.deepEqual(
      [declared(plain.artifacts[0].bytes), declared(artifact.bytes)].map((raster) => [
        raster.payloadEncoding,
        raster.compression,
        raster.fingerprint,
      ]),
      [
        ['ktx2', 'none', extension.fingerprint],
        [spec.encoding, compression, extension.fingerprint],
      ],
    );

    const edit = (bytes, change) => rewrite(bytes, (document) => change(document.extensions[spec.extension]));
    const inconsistent = [TypeError, /declares its compression inconsistently/];
    const unreadable = (field, value) => [
      GlyphFontError,
      new RegExp(`^this Glyph version cannot read this font's compression \\(\\w+ ${field} ${value}\\)$`),
    ];
    /** Each edit of a well-formed artifact, the validator's code for it and the loader's error. */
    const cases = [
      ...[plain.artifacts[0].bytes, artifact.bytes].flatMap((bytes) => [
        [edit(bytes, (raster) => delete raster.payloadEncoding), 'PAYLOAD_STORAGE', ...inconsistent],
        [edit(bytes, (raster) => delete raster.compression), 'PAYLOAD_STORAGE', ...inconsistent],
        [
          edit(bytes, (raster) => (raster.compression = 'brotli')),
          'PAYLOAD_STORAGE',
          ...unreadable('compression', '"brotli"'),
        ],
        [edit(bytes, (raster) => (raster.compression = 1)), 'PAYLOAD_STORAGE', ...unreadable('compression', '1')],
        [
          edit(bytes, (raster) => (raster.payloadEncoding = 'rle')),
          'PAYLOAD_STORAGE',
          ...unreadable('payloadEncoding', '"rle"'),
        ],
        [
          edit(bytes, (raster) => (raster.payloadEncoding = null)),
          'PAYLOAD_STORAGE',
          ...unreadable('payloadEncoding', 'null'),
        ],
      ]),
      [
        edit(plain.artifacts[0].bytes, (raster) => (raster.compression = compression)),
        'PAYLOAD_STORAGE',
        ...inconsistent,
      ],
      [
        edit(plain.artifacts[0].bytes, (raster) => (raster.payloadEncoding = spec.encoding)),
        'PAYLOAD_STORAGE',
        ...inconsistent,
      ],
      [edit(artifact.bytes, (raster) => (raster.compression = 'none')), 'PAYLOAD_STORAGE', ...inconsistent],
      [edit(artifact.bytes, (raster) => (raster.payloadEncoding = 'ktx2')), 'PAYLOAD_STORAGE', ...inconsistent],
      // The page container has to agree with the payload encoding.
      [
        edit(plain.artifacts[0].bytes, (raster) => delete spec.variant(raster).container),
        'SCHEMA_REQUIRED',
        ...inconsistent,
      ],
      [edit(artifact.bytes, (raster) => (spec.variant(raster).container = 'ktx2')), 'SCHEMA_NOT', ...inconsistent],
      [edit(artifact.bytes, (raster) => (raster.version = 1)), 'SCHEMA_ENUM', TypeError],
    ];
    for (const [bytes, code, ErrorType, message = /./] of cases) {
      await rejectsValidation(bytes, code);
      await assert.rejects(decode(bytes), (error) => {
        assert.ok(error instanceof ErrorType, String(error));
        assert.match(error.message, message);
        if (ErrorType === GlyphFontError) assert.equal(error.reason, 'BAKED_FONT_INCOMPATIBLE');
        return true;
      });
    }
    await assert.rejects(decode(artifact.bytes, 1), /not bound to the supplied font/);

    // A file without the two fields predates them: the loader reads it as uncompressed KTX2, the schema does not.
    const older = edit(plain.artifacts[0].bytes, (raster) => {
      delete raster.payloadEncoding;
      delete raster.compression;
    });
    assert.deepEqual(await decode(older), await decode(plain.artifacts[0].bytes));
    await rejectsValidation(older, 'SCHEMA_REQUIRED');

    if (kind === 'bitmap') {
      const second = edit(artifact.bytes, (raster) => {
        const [page] = raster.strikes[0].pages;
        page.variants.push({ ...page.variants[0] });
      });
      await rejectsValidation(second, 'VARIANT_COUNT');
    }

    // The budget is checked before anything is inflated: a damaged stream is never reached.
    const [, select] = spec.streams[0];
    const damaged = rewrite(artifact.bytes, (_, views) => (views[select(extension).bufferView] = new Uint8Array(4)));
    await rejectsValidation(damaged, 'GPU_BUDGET', '', { limits: { maxGpuBytes: 1 } });
    const oversized = rewrite(damaged, (document) => spec.enlarge(document.extensions[spec.extension]));
    await assert.rejects(decode(oversized), /memory limit/);
  });

  test(`aborting while a ${compression} ${kind} page is read stops before the next payload`, async (t) => {
    const { plan, result } = await rasterBake(spec, compression);
    // The payload after the first page's texture is not a stream: a second page, or Slug's band headers.
    const { document, views } = glb(result.artifacts[0].bytes);
    const extension = document.extensions[spec.extension];
    const damaged = views.push(new Uint8Array(4)) - 1;
    if (kind === 'slug') {
      extension.pages[0].headerResource.source.bufferView = damaged;
    } else {
      const pages = kind === 'msdf' ? extension.pages : extension.strikes[0].pages;
      const later = structuredClone(pages[0]);
      later.variants[0].source.bufferView = damaged;
      pages.push(later);
    }

    // Every format inflates its records first, then its first page's texture.
    const controller = new AbortController();
    const [owner, name] = algorithm.decoder;
    const original = owner[name];
    t.after(() => (owner[name] = original));
    let streams = 0;
    owner[name] = function (...args) {
      streams += 1;
      if (streams === 2) controller.abort();
      return new.target === undefined ? original.apply(this, args) : new original(...args);
    };
    await assert.rejects(
      spec.format.decode(
        { handle: 7, ...identity },
        {
          font: 7,
          handle: 11,
          kind,
          extension: spec.extension,
          version: 0,
          rasterKey: plan.rasterKey,
          extensionData: extension,
          view: (index) => views[index],
          resource: async (resource, signal) => {
            signal?.throwIfAborted();
            return views[resource.bufferView];
          },
          dispose() {},
        },
        controller.signal,
      ),
      { name: 'AbortError' },
    );
    assert.equal(streams, 2);
  });
}

for (const spec of formats) {
  const { kind } = spec.baker;

  test(`a FontFace loads a ${kind} font with any compression or from before the fields, and clones it`, async (t) => {
    const handle = glyph.handle(`three:font-face-${kind}-storage`, defineThreeConfig({ defaultFontFormat: kind }));
    t.after(() => handle.dispose());
    const loaded = [];
    const stored = {};
    for (const compression of COMPRESSIONS) stored[compression] = (await fontBake(spec, 'embedded', compression)).core;
    stored.older = rewrite(stored.none, (document) => {
      delete document.extensions[spec.extension].payloadEncoding;
      delete document.extensions[spec.extension].compression;
    });
    for (const [compression, baked] of Object.entries(stored)) {
      // Declaring no format discovers it from what the file advertises.
      const discovered = glyph.fontFace(new Blob([baked]), { family: `${kind}Storage-${compression}` });
      t.after(() => discovered.dispose());
      await discovered.load();
      const format = spec.request();
      const source = glyph.fontFace(new Blob([baked]), { format });
      t.after(() => source.dispose());
      await source[kind].load();
      const text = handle.createText({ font: source[kind], text: 'A' });
      t.after(() => text.dispose());
      assert.equal(boundTextFont(text).raster, spec.format);
      const data = boundTextFont(text).variant().data;
      loaded.push(data);
      if (compression === 'deflate' || compression === 'zstd') {
        const [snapshot, transfer] = await source[kind].clone();
        assert.equal(snapshot.rasters[0].version, 0);
        const received = glyph.fontFace(structuredClone(snapshot, { transfer }), { format });
        t.after(() => received.dispose());
        await received[kind].load();
        const copy = handle.createText({ font: received[kind], text: 'A' });
        t.after(() => copy.dispose());
        assert.deepEqual(boundTextFont(copy).variant().data, data);
      }
    }
    for (const data of loaded) assert.deepEqual(data, loaded[0]);
  });

  for (const stem of ['inter', 'noto-sans-cjk-showcase']) {
    test(`the Zstandard copy of the ${stem} ${kind} fixture is smaller and holds the same data`, async (t) => {
      const suffix = { msdf: 'mtsdf', slug: 'slug', bitmap: 'bitmap-16-32' }[kind];
      const handle = glyph.handle(`three:${stem}-${kind}-zstd`, defineThreeConfig({ defaultFontFormat: kind }));
      t.after(() => handle.dispose());
      const sizes = [];
      const loaded = [];
      for (const [name, compression] of [
        [`${stem}-${suffix}`, 'deflate'],
        [`${stem}-${suffix}-zstd`, 'zstd'],
      ]) {
        const bytes = await readFile(
          new URL(`../../../../benches/fixtures/rendering/${name}.font.glb`, import.meta.url),
        );
        assert.equal(glb(bytes).document.extensions[spec.extension].compression, compression);
        const face = glyph.fontFace(new Blob([bytes]), {
          format: { msdf, slug, bitmap: bitmap({ strikes: [16, 32] }) }[kind],
          family: name,
        });
        t.after(() => face.dispose());
        await face[kind].load();
        const text = handle.createText({ font: face[kind], text: 'A' });
        t.after(() => text.dispose());
        sizes.push(bytes.byteLength);
        loaded.push(boundTextFont(text).variant().data);
      }
      assert.ok(sizes[1] < sizes[0]);
      assert.deepEqual(loaded[1], loaded[0]);
    });
  }

  test(`a split ${kind} core loads beside a companion baked with any compression`, async (t) => {
    const stored = {};
    for (const compression of COMPRESSIONS) stored[compression] = await fontBake(spec, 'external', compression);
    assert.deepEqual(stored.deflate.core, stored.none.core);
    assert.deepEqual(stored.zstd.core, stored.none.core);

    const originalFetch = globalThis.fetch;
    t.after(() => (globalThis.fetch = originalFetch));
    const loaded = [];
    for (const compression of COMPRESSIONS) {
      const served = `https://fonts.test/${kind}/${compression}/`;
      const companions = [];
      globalThis.fetch = async (input) => {
        const url = String(input);
        if (url.endsWith('split.font.glb')) return new Response(stored.none.core);
        companions.push(url);
        return new Response(stored[compression].raster);
      };
      const face = glyph.fontFace(`${served}split.font.glb`, {
        format: spec.request(),
        family: `${kind}Split-${compression}`,
      });
      await face[kind].load();
      const handle = glyph.handle(`three:split-${kind}-${compression}`, defineThreeConfig({ defaultFontFormat: kind }));
      const text = handle.createText({ font: face[kind], text: 'A' });
      loaded.push(structuredClone(boundTextFont(text).variant().data));
      // The registry shares a raster between equal cores while anything holds it: release it before the next.
      text.dispose();
      handle.dispose();
      face.dispose();
      assert.equal(companions.length, 1, `${compression} fetches its own companion`);
      assert.ok(companions[0].startsWith(served));
    }
    for (const data of loaded) assert.deepEqual(data, loaded[0]);
  });
}

test('another MSDF option set reports why the carried raster cannot serve it', async (t) => {
  const spec = formats.find((each) => each.format === msdf);
  for (const compression of COMPRESSIONS) {
    const { core: baked } = await fontBake(spec, 'embedded', compression);
    // Other options miss the key. The carried raster is decoded before that is reported, so a readable one reports the
    // generation failure and an unreadable one reports why it cannot be read.
    for (const [carried, cause] of [
      [baked, /runtime generation requires retained source bytes/],
      [damageFirstPage(baked), /invalid KTX2|invalid compressed MSDF page/],
    ]) {
      const other = glyph.fontFace(new Blob([carried]), { format: msdf({ emSize: 48 }) });
      t.after(() => other.dispose());
      await assert.rejects(other.msdf.load(), (error) => cause.test(`${error.message} ${error.cause?.message}`));
    }
  }
});

/** A copy with the first byte of the first MSDF page flipped: the KTX2 identifier, or the compression header. */
function damageFirstPage(baked) {
  return rewrite(baked, (document, views) => {
    const [page] = document.extensions.PMNDRS_font_distance_field.pages;
    const view = page.variants[0].source.bufferView;
    views[view] = views[view].map((byte, index) => (index === 0 ? byte ^ 0xff : byte));
  });
}

function curveBytes({ curve }) {
  return curve.width * curve.height * 8;
}

function headerBytes(page) {
  return page.headerWidth * page.headerHeight * 4;
}

function referenceBytes(page) {
  return page.referenceWidth * page.referenceHeight * 2;
}

function glb(bytes) {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const jsonLength = data.getUint32(12, true);
  const document = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)));
  const binary = bytes.subarray(28 + jsonLength);
  const views = document.bufferViews.map(({ byteOffset = 0, byteLength }) =>
    binary.slice(byteOffset, byteOffset + byteLength),
  );
  return { document, views };
}

/** The artifact with its document or views edited, packed again. */
function rewrite(source, edit) {
  const { document, views } = glb(source);
  edit(document, views);
  let length = 0;
  for (const [index, view] of views.entries()) {
    length = Math.ceil(length / 4) * 4;
    Object.assign(document.bufferViews[index], { byteOffset: length, byteLength: view.byteLength });
    length += view.byteLength;
  }
  document.buffers[0].byteLength = length;
  const binary = new Uint8Array(length);
  for (const [index, view] of views.entries()) binary.set(view, document.bufferViews[index].byteOffset);
  return encodeGlb(document, binary);
}

test('Slug references survive the zigzag filter across the whole u16 range', async (t) => {
  // Deltas of -1, +1, -32768 and -32767 once read as i16.
  const references = [0, 65_535, 0, 32_768, 1];
  const plan = await resolveRasterBakePlan({ baker: slugBaker, packaging: external, options: undefined });
  // The real baker's artifact with its first references replaced before the filter sees them.
  const patched = {
    ...plan,
    baker: {
      ...plan.baker,
      bake: async (request) => {
        const result = await plan.baker.bake(request);
        const [artifact] = result.artifacts;
        const bytes = rewrite(artifact.bytes, (document, views) => {
          const view = document.extensions.PMNDRS_font_slug.pages[0].referenceResource.source.bufferView;
          new Uint8Array(views[view].buffer).set(new Uint8Array(new Uint16Array(references).buffer));
        });
        return { ...result, artifacts: [{ ...artifact, bytes }] };
      },
    },
  };
  const [compressedPlan] = compressRasterPlans([patched], 'deflate');
  const baked = await compressedPlan.baker.bake({
    font: capitals,
    packaging: external,
    descriptor: plan.descriptor,
    rasterKey: plan.rasterKey,
  });
  const { document, views } = glb(baked.artifacts[0].bytes);
  const data = await slug.decode(
    { handle: 7, ...identity },
    {
      font: 7,
      handle: 11,
      kind: 'slug',
      extension: 'PMNDRS_font_slug',
      version: 0,
      rasterKey: plan.rasterKey,
      extensionData: document.extensions.PMNDRS_font_slug,
      view: (index) => views[index],
      resource: async (resource) => views[resource.bufferView],
      dispose() {},
    },
  );
  t.after(() => slug.dispose(data));
  const decoded = data.pages[0].referenceBytes.slice(0, references.length * 2);
  assert.deepEqual([...new Uint16Array(decoded.buffer)], references);
});

test('a payload whose compressed size fills a whole output chunk of Node is still one stream', async () => {
  // The first is 32,768 bytes as a Zstandard frame, two of Node's default chunks.
  for (const length of [32_754, 32_753, 1]) {
    // Data that does not compress.
    const payload = createHash('shake256', { outputLength: length }).digest();
    for (const [compression, compress] of Object.entries(COMPRESS)) {
      const decompressed = await RASTER_DECOMPRESSORS[compression](compress(payload), length, 'payload');
      assert.equal(Buffer.compare(decompressed, payload), 0, `${compression} ${length}`);
    }
  }
});
