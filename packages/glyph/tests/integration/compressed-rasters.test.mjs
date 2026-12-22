import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { deflateSync } from 'node:zlib';

import { bitmap, glyph, slug } from '@pmndrs/glyph';
import { bakeFont } from '@pmndrs/glyph/bake';
import { bitmapBaker } from '@pmndrs/glyph/bakers/bitmap';
import { slugBaker } from '@pmndrs/glyph/bakers/slug';
import { defineThreeConfig } from '@pmndrs/glyph/three';
import { BitmapArtifactValidationError, validateBitmapArtifact } from '../../dist/bakers/bitmap-validator.js';
import { SlugArtifactValidationError, validateSlugArtifact } from '../../dist/bakers/slug-validator.js';
import { encodeGlb } from '../../dist/internal/compose-bake.js';
import { fingerprint128, fingerprintDomain } from '../../dist/internal/content-digest.js';
import { resolveRasterBakePlan } from '../../dist/internal/raster-bake-plan.js';
import { compressRasterPlans } from '../../dist/node/raster-deflate.js';
import { boundTextFont } from '../../dist/three/text.js';

const fontPath = fileURLToPath(
  new URL('../../../../benches/fixtures/fonts/noto-sans-cjk-showcase-v0/NotoSansCJKjp-Showcase.otf', import.meta.url),
);
const GLYPHS = 155;

await glyph.init();

/** One built-in raster's compressed format: where each of its streams lives and what its document declares. */
const formats = [
  {
    format: slug,
    baker: slugBaker,
    options: undefined,
    request: () => slug,
    extension: 'PMNDRS_font_slug',
    validate: validateSlugArtifact,
    ValidationError: SlugArtifactValidationError,
    streams: [
      ['curve', (raster) => raster.pages[0].curve.variants[0].source, (raster) => curveBytes(raster.pages[0])],
      ['header', (raster) => raster.pages[0].headerResource.source, (raster) => headerBytes(raster.pages[0])],
      ['reference', (raster) => raster.pages[0].referenceResource.source, (raster) => referenceBytes(raster.pages[0])],
      ['records', (raster) => ({ bufferView: raster.recordBufferView }), () => GLYPHS * 40],
    ],
    mismatches: [
      ['VARIANT_CONTRACT', (raster, other) => (raster.pages[0].curve.variants[0].container = other.container)],
      ['RESOURCE_ENCODING', (raster, other) => assignEncoding(raster.pages[0].headerResource, other.header)],
      ['RESOURCE_ENCODING', (raster, other) => assignEncoding(raster.pages[0].referenceResource, other.reference)],
    ],
    plain: { container: 'ktx2', header: undefined, reference: undefined },
    compressed: {
      container: 'xy-delta-split-deflate',
      header: 'delta-split-deflate',
      reference: 'zigzag-delta-split-deflate',
    },
    enlarge: (raster) => Object.assign(raster.pages[0].curve, { width: 16_384, height: 16_384 }),
  },
  {
    format: bitmap,
    baker: bitmapBaker,
    options: { strikes: [16, 32] },
    request: () => bitmap({ strikes: [16, 32] }),
    extension: 'PMNDRS_font_bitmap',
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
    mismatches: [
      ['VARIANT_CONTRACT', (raster, other) => (raster.strikes[0].pages[0].variants[0].container = other.container)],
    ],
    plain: { container: 'ktx2' },
    compressed: { container: 'deflate' },
    enlarge: (raster) => Object.assign(raster.strikes[0].pages[0], { width: 16_384, height: 16_384 }),
  },
];

for (const spec of formats) {
  const { kind } = spec.baker;

  test(`compressed ${kind} payloads decode to the plain bake's data and reject damage`, async (t) => {
    const source = new Uint8Array(await readFile(fontPath));
    const font = {
      sourceFingerprint: fingerprint128(source, fingerprintDomain.source),
      shapingFingerprint: '0e83f1eecef0d421fa6c592495eb46f5',
      glyphCount: GLYPHS,
    };
    const packaging = { artifact: 'external' };
    const plan = await resolveRasterBakePlan({ baker: spec.baker, packaging, options: spec.options });
    const [compressedPlan] = compressRasterPlans([plan], 'default');
    assert.equal(compressedPlan.rasterKey, plan.rasterKey);
    assert.equal(compressedPlan.baker.version, 1);
    const request = {
      font: { ...font, source, fontFaceIndex: 0 },
      packaging,
      descriptor: plan.descriptor,
      rasterKey: plan.rasterKey,
    };
    const plain = await plan.baker.bake(request);
    const compressed = await compressedPlan.baker.bake(request);
    const artifact = compressed.artifacts[0];
    assert.equal(compressed.version, 1);
    assert.equal(compressed.rasterKey, plain.rasterKey);
    assert.equal(compressed.report.gpuBytes, plain.report.gpuBytes);
    assert.equal(compressed.report.serializedBytes, artifact.bytes.byteLength);
    assert.ok(artifact.bytes.byteLength < plain.artifacts[0].bytes.byteLength);
    assert.equal(artifact.fingerprint, fingerprint128(artifact.bytes, fingerprintDomain.artifact));

    const context = { ...font, glyphIdWidth: 16, descriptor: plan.descriptor, rasterKey: plan.rasterKey };
    await spec.validate(plain.artifacts[0].bytes, context);
    await spec.validate(artifact.bytes, context);
    const rejectsValidation = (bytes, code, message = '', overrides = {}) =>
      assert.rejects(
        spec.validate(bytes, { ...context, ...overrides }),
        (error) =>
          error instanceof spec.ValidationError &&
          error.issues.some((issue) => issue.code === code && issue.message.includes(message)),
      );

    async function decode(bytes, version = glb(bytes).document.extensions[spec.extension].version) {
      const { document, views } = glb(bytes);
      const data = await spec.format.decode(
        { handle: 7, ...font },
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
      );
      t.after(() => spec.format.dispose(data));
      return data;
    }

    assert.deepEqual(await decode(artifact.bytes), await decode(plain.artifacts[0].bytes));

    const extension = glb(artifact.bytes).document.extensions[spec.extension];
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
        [(stream) => stream.subarray(0, stream.length - 8), 'invalid compressed'],
        [() => deflateSync(new Uint8Array(expected + 1)), 'inflates past its declared size'],
        [() => deflateSync(new Uint8Array(expected - 1)), 'ends short of its declared size'],
      ];
      for (const [edit, message] of damages) {
        const bytes = rewrite(artifact.bytes, (_, views) => (views[view] = edit(new Uint8Array(views[view]))));
        await assert.rejects(decode(bytes), new RegExp(message), name);
        await rejectsValidation(bytes, 'DEFLATE_INVALID', message);
      }
    }

    // Each version stores one encoding of each payload.
    for (const [bytes, other] of [
      [artifact.bytes, spec.plain],
      [plain.artifacts[0].bytes, spec.compressed],
    ]) {
      for (const [code, apply] of spec.mismatches) {
        const mismatched = rewrite(bytes, (document) => apply(document.extensions[spec.extension], other));
        await rejectsValidation(mismatched, code);
        await assert.rejects(decode(mismatched), TypeError);
      }
    }
    await assert.rejects(
      decode(artifact.bytes, 0),
      /identity does not match|does not match the fixed runtime contract/,
    );

    // The budget is checked before anything is inflated: a damaged stream is never reached.
    const [, select] = spec.streams[0];
    const damaged = rewrite(artifact.bytes, (_, views) => (views[select(extension).bufferView] = new Uint8Array(4)));
    await rejectsValidation(damaged, 'GPU_BUDGET', '', { limits: { maxGpuBytes: 1 } });
    const oversized = rewrite(damaged, (document) => spec.enlarge(document.extensions[spec.extension]));
    await assert.rejects(decode(oversized), /memory limit/);
  });

  test(`a FontFace loads a ${kind} font in either raster version and clones the compressed one`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), `pmndrs-glyph-${kind}-versions-`));
    t.after(() => rm(root, { recursive: true, force: true }));
    const handle = glyph.handle(`three:font-face-${kind}-versions`, defineThreeConfig({ defaultFontFormat: kind }));
    t.after(() => handle.dispose());
    const loaded = [];
    for (const compress of [false, true]) {
      const output = join(root, `${compress}.font.glb`);
      await bakeFont({
        input: fontPath,
        output,
        font: { fontFaceIndex: 0 },
        rasters: [{ baker: spec.baker, packaging: { artifact: 'embedded' }, options: spec.options }],
        compress,
      });
      const baked = await readFile(output);
      // Declaring no format discovers it from the version the file advertises.
      const discovered = glyph.fontFace(new Blob([baked]), { family: `${kind}Version-${compress}` });
      t.after(() => discovered.dispose());
      await discovered.load();
      const format = spec.request();
      const source = glyph.fontFace(new Blob([baked]), { format });
      t.after(() => source.dispose());
      await source[kind].load();
      const text = handle.createText({ font: source[kind], text: 'A' });
      t.after(() => text.dispose());
      const data = boundTextFont(text).variant().data;
      loaded.push(data);
      if (compress) {
        const [snapshot, transfer] = await source[kind].clone();
        assert.equal(snapshot.rasters[0].version, 1);
        const received = glyph.fontFace(structuredClone(snapshot, { transfer }), { format });
        t.after(() => received.dispose());
        await received[kind].load();
        const copy = handle.createText({ font: received[kind], text: 'A' });
        t.after(() => copy.dispose());
        assert.deepEqual(boundTextFont(copy).variant().data, data);
      }
    }
    assert.deepEqual(loaded[1], loaded[0]);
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

function assignEncoding(resource, encoding) {
  if (encoding === undefined) delete resource.encoding;
  else resource.encoding = encoding;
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
