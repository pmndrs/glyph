import { KHR_DF_CHANNEL_RGBSDA_RED, VK_FORMAT_R8_UNORM } from '../../internal/ktx2-constants.js';

import type { RasterDecodeFont } from '../../font.js';
import { inflateRaster } from '../../internal/raster-inflate.js';
import { readPayloadStorage } from '../../internal/raster-storage.js';
import { mergeBytes } from '../../internal/raster-unfilter.js';
import { GlyphFontError } from '../../loader.js';
import {
  BITMAP_EXTENSION,
  BITMAP_FILTERED_ENCODING,
  BITMAP_FORMAT_VERSION,
  BITMAP_KIND,
  bitmapDescriptorRasterKey,
  canonicalizeBitmapDescriptor,
} from '../../internal/bitmap-contract.js';
import {
  DENSE_GLYPH_RECORD_STRIDE,
  readEmbeddedLosslessAtlasPage,
  decodeNativeAtlasPage,
  jsonArray,
  jsonObject,
  nonnegativeSafeInteger,
  positiveSafeInteger,
} from '../../internal/raster-atlas.js';
import { decodeRasterCoverage } from '../../internal/raster-coverage-artifact.js';
import type { RasterDecodeArtifact } from '../../raster.js';
import { defineRasterResourceId } from '../../config/raster-format.js';
import type { BitmapData, BitmapPageData, BitmapStrikeData } from '../bitmap.js';
import { compatibilityFingerprint } from '../../internal/raster-identity.js';

const RECORD_STRIDE = DENSE_GLYPH_RECORD_STRIDE;
const MAX_RUNTIME_TEXTURE_BYTES = 256 * 1024 * 1024;

export async function decodeBitmapData(
  font: RasterDecodeFont,
  raster: RasterDecodeArtifact,
  signal?: AbortSignal,
): Promise<BitmapData> {
  if (
    raster.kind !== BITMAP_KIND ||
    raster.extension !== BITMAP_EXTENSION ||
    raster.version !== BITMAP_FORMAT_VERSION
  ) {
    throw new TypeError('bitmap raster is not bound to the supplied font');
  }
  const extension = jsonObject(raster.extensionData, 'bitmap extension');
  if (
    extension.version !== raster.version ||
    extension.rasterKey !== raster.rasterKey ||
    extension.fingerprint !==
      compatibilityFingerprint({
        glyphCount: font.glyphCount,
        glyphIdWidth: 16,
        kind: 'bitmap',
        rasterKey: raster.rasterKey,
        shaping: font.shapingFingerprint,
        source: font.sourceFingerprint,
        version: raster.version,
      })
  ) {
    throw new TypeError('bitmap extension identity does not match its registered font and raster');
  }
  const storage = readPayloadStorage(extension, BITMAP_FILTERED_ENCODING, 'bitmap');
  if ('problem' in storage) {
    if (storage.unknown) throw new GlyphFontError('BAKED_FONT_INCOMPATIBLE', storage.problem);
    throw new TypeError(storage.problem);
  }
  const { compressed } = storage;
  const coverage = decodeRasterCoverage(extension, font.glyphCount, (view) => raster.view(view), 'bitmap');
  const strikeValues = jsonArray(extension.strikes, 'bitmap strikes');
  if (strikeValues.length === 0) throw new TypeError('bitmap raster must contain at least one strike');
  const strikesPpem = strikeValues.map((value, index) => {
    const strike = jsonObject(value, `bitmap strike ${index}`);
    const ppem = positiveSafeInteger(strike.ppemX, `bitmap strike ${index} ppemX`);
    if (strike.ppemY !== ppem) throw new TypeError('bitmap runtime requires square strikes');
    return ppem;
  });
  if (
    raster.rasterKey !==
    (await bitmapDescriptorRasterKey(canonicalizeBitmapDescriptor(strikesPpem, coverage?.descriptor)))
  ) {
    throw new TypeError('bitmap raster key does not match its generation descriptor');
  }
  // Every page's declared size is checked against the budget before the first page is read as texels or inflated.
  let retainedBytes = 0;
  const declarations = strikeValues.map((value, strikeIndex) => {
    const strikeValue = jsonObject(value, `bitmap strike ${strikeIndex}`);
    const ppem = strikesPpem[strikeIndex]!;
    const planeUnitsPerEm = positiveSafeInteger(
      strikeValue.planeUnitsPerEm,
      `bitmap strike ${strikeIndex} planeUnitsPerEm`,
    );
    if (strikeValue.recordStride !== RECORD_STRIDE) {
      throw new TypeError(`bitmap records must use ${RECORD_STRIDE}-byte stride`);
    }
    const recordView = raster.view(
      nonnegativeSafeInteger(strikeValue.recordBufferView, `bitmap strike ${strikeIndex} recordBufferView`),
    );
    const pages = jsonArray(strikeValue.pages, `bitmap strike ${strikeIndex} pages`).map((pageValue, pageIndex) => {
      const path = `bitmap strike ${strikeIndex} page ${pageIndex}`;
      const page = readEmbeddedLosslessAtlasPage(raster, pageValue, path, 'r8unorm');
      retainedBytes += page.width * page.height;
      if (!Number.isSafeInteger(retainedBytes) || retainedBytes > MAX_RUNTIME_TEXTURE_BYTES) {
        throw new RangeError('bitmap pages exceed the runtime texture-memory limit');
      }
      return page;
    });
    return { ppem, planeUnitsPerEm, recordView, pages };
  });
  const strikes: BitmapStrikeData[] = [];
  for (const [strikeIndex, { ppem, planeUnitsPerEm, recordView, pages: declared }] of declarations.entries()) {
    signal?.throwIfAborted();
    const records = compressed
      ? mergeBytes(await inflateRaster(recordView, font.glyphCount * RECORD_STRIDE, 'bitmap records'), RECORD_STRIDE)
      : recordView;
    if (records.byteLength !== font.glyphCount * RECORD_STRIDE) {
      throw new TypeError('bitmap record table does not match the registered glyph count');
    }
    const pages: BitmapPageData[] = [];
    for (const [pageIndex, page] of declared.entries()) {
      signal?.throwIfAborted();
      const path = `bitmap strike ${strikeIndex} page ${pageIndex}`;
      if (page.container !== (compressed ? undefined : 'ktx2')) {
        throw new TypeError(
          `this font declares its compression inconsistently (${path} container against payloadEncoding)`,
        );
      }
      const { width, height } = page;
      const decoded = compressed
        ? { width, height, bytes: await inflateRaster(page.bytes, width * height, path) }
        : decodeNativeAtlasPage(page, path, {
            vkFormat: VK_FORMAT_R8_UNORM,
            blockWidth: 1,
            blockHeight: 1,
            bytesPerBlock: 1,
            uncompressedChannelTypes: [KHR_DF_CHANNEL_RGBSDA_RED],
          });
      pages.push({
        ...decoded,
        format: 'r8unorm',
        resource: defineRasterResourceId(
          `pmndrs.bitmap/${font.shapingFingerprint}/${raster.rasterKey}/${strikeIndex}/${pageIndex}`,
        ),
      });
    }
    strikes.push({ ppem, planeUnitsPerEm, records, pages });
  }
  return { strikes, ...(coverage === undefined ? {} : { coverage: coverage.bits }) };
}
