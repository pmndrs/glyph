import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { validateFontArtifact } from '@pmndrs/glyph/bake';

import { validateBitmapArtifact } from '../../dist/bakers/bitmap-validator.js';
import { validateMsdfArtifact } from '../../dist/bakers/msdf-validator.js';
import { validateSlugArtifact } from '../../dist/bakers/slug-validator.js';
import { fontBindingBytes } from '../../dist/internal/font-binding.js';
import { inflateRaster } from '../../dist/internal/raster-inflate.js';
import { undoXyDeltas } from '../../dist/internal/raster-unfilter.js';
import { bitmap } from '../../dist/raster/bitmap.js';
import { msdf } from '../../dist/raster/msdf.js';
import { slug } from '../../dist/raster/slug.js';
import { defineRasterResourceId } from '../../dist/config/raster-format.js';
import { techniqueProof } from '../../scripts/support/render-technique-proof.mjs';
import { textShaperAbi } from '../../dist/text-shaper-abi.js';
import { immutableTestFont } from '../support/immutable-font.mjs';
import { copyIntoAllocation } from '../support/engine-abi.mjs';
import { bitmapDescriptor } from '../../dist/internal/bitmap-contract.js';
import { msdfDescriptor } from '../../dist/internal/msdf-contract.js';
import { slugDescriptor } from '../../dist/internal/slug-contract.js';

const fixtureRoot = new URL('../../../../benches/fixtures/rendering/', import.meta.url);
const wasmUrl = new URL('../../dist/text-shaper.wasm', import.meta.url);

test('production first-party bindings and benchmark codecs preserve every proven raster lane', async () => {
  const abi = textShaperAbi;
  const wasm = await readFile(wasmUrl);
  const instance = await WebAssembly.instantiate(await WebAssembly.compile(wasm), {});
  const memory = instance.exports[abi.memory];
  const fn = Object.fromEntries(
    Object.entries(abi.functions).map(([name, exported]) => [name, instance.exports[exported]]),
  );
  assert.equal(fn.initialize(), abi.status.ok);
  for (const [index, name] of ['bitmap', 'mtsdf', 'slug'].entries()) {
    const { core, raster, loaded } = await fixture(name);
    const actual = fontBindingBytes(loaded);
    const proof = techniqueProof(abi, name, raster);
    const expected = proof.bindingBytes;
    const strikeRows = core.glyphCount * (name === 'bitmap' ? raster.strikes.length : 1);
    for (const [table, rows] of [
      ['glyphF32', core.glyphCount],
      ['glyphU32', core.glyphCount],
      ['strikeF32', strikeRows],
      ['strikeU32', strikeRows],
      ['resourceF32', resourceCount(actual, abi)],
      ['resourceU32', resourceCount(actual, abi)],
    ]) {
      assert.deepEqual(
        tableBytes(actual, abi, table, rows),
        tableBytes(expected, abi, table, rows),
        `${name} ${table}`,
      );
    }
    const pointer = copyIntoAllocation(memory, fn.allocate, proof.codecBytes);
    assert.equal(fn.registerCodec(index + 1, pointer, proof.codecBytes.byteLength), abi.status.ok, name);
    fn.deallocate(pointer, proof.codecBytes.byteLength);
    if (name === 'slug') {
      assert.equal(proof.outputBytesPerGlyph, 40, 'Slug instances carry rect, color and a glyph-table row');
    }
  }
});

async function curveBytes(page) {
  const length = page.curveWidth * page.curveHeight * 8;
  return { page, curve: undoXyDeltas(await inflateRaster(page.curve.bytes, length, 'Slug curve')) };
}

async function fixture(name) {
  const files = {
    bitmap: 'inter-bitmap-16.font.glb',
    mtsdf: 'inter-mtsdf.font.glb',
    slug: 'inter-slug.font.glb',
  };
  const bytes = await readFile(new URL(files[name], fixtureRoot));
  const core = await validateFontArtifact(bytes);
  const identity = core.document.extensions.PMNDRS_font.rasters[0];
  const context = {
    rasterKey: identity.rasterKey,
    sourceFingerprint: core.sourceFingerprint,
    shapingFingerprint: core.shapingFingerprint,
    glyphCount: core.glyphCount,
    glyphIdWidth: 16,
  };
  if (name === 'bitmap') {
    const raster = await validateBitmapArtifact(bytes, { ...context, descriptor: bitmapDescriptor({ strikes: [16] }) });
    const data = {
      strikes: raster.strikes.map((strike, strikeIndex) => ({
        ...strike,
        pages: strike.pages.map((page, pageIndex) => ({
          ...page,
          format: 'r8unorm',
          resource: defineRasterResourceId(`test.bitmap.${strikeIndex}.${pageIndex}`),
        })),
      })),
    };
    return { core, raster, loaded: immutableTestFont(bitmap, data, core.glyphCount) };
  }
  if (name === 'mtsdf') {
    const raster = await validateMsdfArtifact(bytes, { ...context, descriptor: msdfDescriptor() });
    const extension = raster.document.extensions.PMNDRS_font_distance_field;
    const data = {
      resource: defineRasterResourceId('test.mtsdf'),
      binding: {
        width: Math.max(...raster.pages.map((page) => page.width)),
        height: Math.max(...raster.pages.map((page) => page.height)),
        layers: raster.pages.length,
      },
      emSize: extension.emSize,
      pixelRange: extension.pixelRange,
      planeUnitsPerEm: extension.planeUnitsPerEm,
      records: raster.records,
      pages: raster.pages,
    };
    return { core, raster, loaded: immutableTestFont(msdf, data, core.glyphCount) };
  }
  const raster = await validateSlugArtifact(bytes, { ...context, descriptor: slugDescriptor() });
  const extension = raster.document.extensions.PMNDRS_font_slug;
  const data = {
    planeUnitsPerEm: extension.planeUnitsPerEm,
    records: raster.records,
    // The validator proves a compressed curve page but returns its stored bytes.
    pages: (await Promise.all(raster.pages.map(curveBytes))).map(({ page, curve }, pageIndex) => ({
      resource: defineRasterResourceId(`test.slug.${pageIndex}`),
      curveWidth: page.curveWidth,
      curveHeight: page.curveHeight,
      curveBytes: curve,
      headerCount: page.headerCount,
      headerWidth: page.headerWidth,
      headerHeight: page.headerHeight,
      headerBytes: page.headers.bytes.slice(),
      referenceCount: page.referenceCount,
      referenceWidth: page.referenceWidth,
      referenceHeight: page.referenceHeight,
      referenceBytes: page.references.bytes.slice(),
    })),
  };
  return { core, raster, loaded: immutableTestFont(slug, data, core.glyphCount) };
}

function resourceCount(bytes, abi) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(
    abi.layouts.fontBindingRequest.resourceCount,
    true,
  );
}

function tableBytes(bytes, abi, name, rows) {
  const request = abi.layouts.fontBindingRequest;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint8(request[`${name}FieldCount`]);
  const offset = view.getUint32(request[`${name}Offset`], true);
  return offset === 0 ? new Uint8Array() : bytes.slice(offset, offset + count * rows * 4);
}
