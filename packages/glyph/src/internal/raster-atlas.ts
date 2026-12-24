import { RasterKtxValidationError, validateNativeKtx2, type NativeKtx2Format } from './raster-ktx.js';
import { DENSE_GLYPH_RECORD_STRIDE, DenseGlyphRecordError, validateDenseGlyphRecordTable } from './raster-records.js';
import type { JsonValue, RasterDecodeArtifact } from '../raster.js';

export { DENSE_GLYPH_RECORD_STRIDE } from './raster-records.js';

export interface RasterAtlasPage {
  readonly width: number;
  readonly height: number;
  readonly bytes: Uint8Array;
}

interface EmbeddedAtlasPage extends RasterAtlasPage {
  /** Absent for a filtered `payloadEncoding`. */
  readonly container: string | undefined;
}

export function readEmbeddedLosslessAtlasPage(
  raster: RasterDecodeArtifact,
  value: JsonValue,
  path: string,
  gpuFormat: string,
): EmbeddedAtlasPage {
  const page = jsonObject(value, path);
  const width = positiveSafeInteger(page.width, `${path} width`);
  const height = positiveSafeInteger(page.height, `${path} height`);
  if (width > 16_384 || height > 16_384) {
    throw new RangeError(`${path} exceeds the 16384-pixel runtime texture limit`);
  }
  if (page.mipLevelCount !== 1 || page.colorSpace !== 'linear') {
    throw new TypeError(`${path} must be a single-level linear texture resource`);
  }
  const baseline = jsonArray(page.variants, `${path} variants`).find((variantValue) => {
    const variant = jsonObject(variantValue, `${path} variant`);
    return variant.gpuFormat === gpuFormat;
  });
  if (baseline === undefined) {
    throw new TypeError(`${path} has no lossless ${gpuFormat} variant`);
  }
  const variant = jsonObject(baseline, `${path} ${gpuFormat} variant`);
  if (!['string', 'undefined'].includes(typeof variant.container) || variant.quality !== 'lossless') {
    throw new TypeError(`${path} ${gpuFormat} variant must be lossless`);
  }
  if (variant.requiredFeature !== undefined) {
    throw new TypeError(`${path} lossless baseline must not require an optional GPU feature`);
  }
  const source = jsonObject(variant.source, `${path} ${gpuFormat} source`);
  if (source.type !== 'bufferView') {
    throw new TypeError(`${path} uses an external page; lazy page residency is not available yet`);
  }
  const bytes = raster.view(nonnegativeSafeInteger(source.bufferView, `${path} bufferView`));
  return { width, height, bytes, container: variant.container as string | undefined };
}

export function decodeNativeAtlasPage(
  { width, height, bytes, container }: EmbeddedAtlasPage,
  path: string,
  format: NativeKtx2Format,
): RasterAtlasPage {
  if (container !== 'ktx2') throw new TypeError(`${path} requires a lossless KTX2 baseline`);
  let levelData: Uint8Array;
  try {
    levelData = validateNativeKtx2(bytes, width, height, format);
  } catch (error) {
    if (error instanceof RasterKtxValidationError) {
      throw new TypeError(`${path} contains invalid KTX2: ${error.message}`, { cause: error });
    }
    throw error;
  }
  // A view of the loaded artifact: the font retains those bytes for as long as its decoded data, and nothing
  // writes to a page. Copying here cost one full atlas per load.
  return { width, height, bytes: levelData };
}

export function validateDenseGlyphRecords(
  records: Uint8Array,
  pages: readonly Pick<RasterAtlasPage, 'width' | 'height'>[],
  label: string,
  requireNonEmptyPlaneSpans = false,
): void {
  try {
    validateDenseGlyphRecordTable(
      records,
      pages,
      records.byteLength / DENSE_GLYPH_RECORD_STRIDE,
      requireNonEmptyPlaneSpans,
    );
  } catch (error) {
    if (error instanceof DenseGlyphRecordError) {
      throw new TypeError(`${label} record ${error.message}`, { cause: error });
    }
    throw error;
  }
}

export function jsonObject(value: JsonValue | undefined, path: string): Readonly<Record<string, JsonValue>> {
  if (typeof value !== 'object' || value === null || isJsonArray(value)) {
    throw new TypeError(`${path} must be an object`);
  }
  return value;
}

export function jsonArray(value: JsonValue | undefined, path: string): readonly JsonValue[] {
  if (!isJsonArray(value)) throw new TypeError(`${path} must be an array`);
  return value;
}

export function positiveSafeInteger(value: JsonValue | undefined, path: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new TypeError(`${path} must be a positive integer`);
  }
  return value;
}

export function nonnegativeSafeInteger(value: JsonValue | undefined, path: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`${path} must be a non-negative integer`);
  }
  return value;
}

function isJsonArray(value: JsonValue | undefined): value is readonly JsonValue[] {
  return Array.isArray(value);
}
