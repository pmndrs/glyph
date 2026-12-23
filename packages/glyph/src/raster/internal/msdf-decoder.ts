import { MSDF_RGBA8 } from '../../internal/msdf-atlas.js';
import { inflateRaster } from '../../internal/raster-inflate.js';
import { readPayloadStorage } from '../../internal/raster-storage.js';
import { mergeBytes, unfilterRows } from '../../internal/raster-unfilter.js';
import type { RasterDecodeFont } from '../../font.js';
import {
  MSDF_EXTENSION,
  MSDF_FILTERED_ENCODING,
  MSDF_FORMAT_VERSION,
  MSDF_KIND,
  MSDF_MAX_EM_SIZE,
  MSDF_MAX_PIXEL_RANGE,
  msdfRasterKey,
} from '../../internal/msdf-contract.js';
import {
  DENSE_GLYPH_RECORD_STRIDE,
  readEmbeddedLosslessAtlasPage,
  decodeNativeAtlasPage,
  jsonArray,
  jsonObject,
  nonnegativeSafeInteger,
  validateDenseGlyphRecords,
} from '../../internal/raster-atlas.js';
import { decodeRasterCoverage } from '../../internal/raster-coverage-artifact.js';
import type { JsonValue, RasterDecodeArtifact } from '../../raster.js';
import { defineRasterResourceId } from '../../config/raster-format.js';
import type { MsdfData, MsdfPageData } from '../msdf.js';
import { compatibilityFingerprint } from '../../internal/raster-identity.js';
import { GlyphFontError } from '../../loader.js';

const RECORD_STRIDE = DENSE_GLYPH_RECORD_STRIDE;
const MAX_RUNTIME_TEXTURE_BYTES = 256 * 1024 * 1024;

export async function decodeMsdfData(
  font: RasterDecodeFont,
  raster: RasterDecodeArtifact,
  signal?: AbortSignal,
): Promise<MsdfData> {
  if (raster.kind !== MSDF_KIND || raster.extension !== MSDF_EXTENSION || raster.version !== MSDF_FORMAT_VERSION) {
    throw new TypeError('MSDF raster is not bound to the supplied font');
  }
  const extension = jsonObject(raster.extensionData, 'MSDF extension');
  if (
    extension.version !== raster.version ||
    extension.rasterKey !== raster.rasterKey ||
    extension.fingerprint !==
      compatibilityFingerprint({
        glyphCount: font.glyphCount,
        glyphIdWidth: 16,
        kind: 'msdf',
        rasterKey: raster.rasterKey,
        shaping: font.shapingFingerprint,
        source: font.sourceFingerprint,
        version: raster.version,
      }) ||
    extension.encoding !== 'mtsdf' ||
    extension.recordStride !== RECORD_STRIDE
  ) {
    throw new TypeError('MSDF extension does not match the runtime contract');
  }
  const emSize = configuredInteger(extension.emSize, 'MSDF emSize', MSDF_MAX_EM_SIZE);
  const pixelRange = configuredInteger(extension.pixelRange, 'MSDF pixelRange', MSDF_MAX_PIXEL_RANGE);
  const planeUnitsPerEm = configuredInteger(extension.planeUnitsPerEm, 'MSDF planeUnitsPerEm', MSDF_MAX_EM_SIZE);
  if (planeUnitsPerEm !== emSize) throw new TypeError('MSDF planeUnitsPerEm must equal emSize');
  const coverage = decodeRasterCoverage(extension, font.glyphCount, (view) => raster.view(view), 'MSDF');
  if (
    raster.rasterKey !==
    msdfRasterKey({
      emSize,
      pixelRange,
      ...(coverage === undefined ? {} : { coverage: coverage.descriptor }),
    })
  ) {
    // The key covers the generator version, so a raster an earlier baker wrote under its own key lands here. The font
    // file is the caller's, and so is the remedy: it reaches them as the font error every other load failure is.
    throw new GlyphFontError(
      'RASTER_REBAKE_REQUIRED',
      'MSDF raster key does not match its generation descriptor; a font baked by an earlier Glyph has to be baked again',
    );
  }
  const storage = readPayloadStorage(extension, MSDF_FILTERED_ENCODING, 'MSDF');
  if ('problem' in storage) {
    if (storage.unknown) throw new GlyphFontError('BAKED_FONT_INCOMPATIBLE', storage.problem);
    throw new TypeError(storage.problem);
  }
  const { compressed } = storage;
  const recordView = raster.view(nonnegativeSafeInteger(extension.recordBufferView, 'MSDF recordBufferView'));
  const records = compressed
    ? mergeBytes(await inflateRaster(recordView, font.glyphCount * RECORD_STRIDE, 'MSDF records'), RECORD_STRIDE)
    : recordView;
  if (records.byteLength !== font.glyphCount * RECORD_STRIDE) {
    throw new TypeError('MSDF record table does not match the registered glyph count');
  }
  const pageValues = jsonArray(extension.pages, 'MSDF pages');
  if (pageValues.length === 0) throw new TypeError('MSDF raster must contain at least one page');
  if (pageValues.length > 65_535) throw new RangeError('MSDF raster contains too many pages');
  const encoded = pageValues.map((value, index) => {
    validateMsdfPageDirectory(value, index);
    const page = readEmbeddedLosslessAtlasPage(raster, value, `MSDF page ${index}`, 'rgba8unorm');
    if (page.container !== (compressed ? undefined : 'ktx2')) {
      throw new TypeError(
        `this font declares its compression inconsistently (MSDF page ${index} container against payloadEncoding)`,
      );
    }
    return page;
  });
  validateDenseGlyphRecords(records, encoded, 'MSDF', true);
  const width = Math.max(...encoded.map((page) => page.width));
  const height = Math.max(...encoded.map((page) => page.height));
  const paddedBytes = width * height * encoded.length * 4;
  if (!Number.isSafeInteger(paddedBytes) || paddedBytes > MAX_RUNTIME_TEXTURE_BYTES) {
    throw new RangeError('MSDF pages exceed the runtime texture-memory limit');
  }
  // Check the entire padded array before allocating the first decompressed page.
  const pages: MsdfPageData[] = [];
  for (const [index, page] of encoded.entries()) {
    signal?.throwIfAborted();
    const bytes = compressed
      ? unfilterRows(
          await inflateRaster(page.bytes, page.width * page.height * 4, 'MSDF page'),
          page.width,
          page.height,
        )
      : decodeNativeAtlasPage(page, `MSDF page ${index}`, MSDF_RGBA8).bytes;
    pages.push({ width: page.width, height: page.height, bytes, format: 'rgba8unorm' });
  }
  const binding = Object.freeze({ width, height, layers: pages.length });
  return {
    resource: defineRasterResourceId(`pmndrs.msdf/${font.shapingFingerprint}/${raster.rasterKey}`),
    binding,
    emSize,
    pixelRange,
    planeUnitsPerEm,
    records,
    ...(coverage === undefined ? {} : { coverage: coverage.bits }),
    pages,
  };
}

function configuredInteger(value: unknown, label: string, maximum: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new TypeError(`${label} must be an integer in 1..=${maximum}`);
  }
  return value;
}

function validateMsdfPageDirectory(value: JsonValue, pageIndex: number): void {
  const page = jsonObject(value, `MSDF page ${pageIndex}`);
  const variants = jsonArray(page.variants, `MSDF page ${pageIndex} variants`);
  if (variants.length !== 1) throw new TypeError('MSDF pages must contain exactly one lossless RGBA8 variant');
  const variant = jsonObject(variants[0], `MSDF page ${pageIndex} variant`);
  if (variant.gpuFormat !== 'rgba8unorm') {
    throw new TypeError('MSDF pages accept only the lossless rgba8unorm baseline');
  }
}
