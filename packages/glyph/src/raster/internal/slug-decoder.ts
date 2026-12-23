import {
  KHR_DF_CHANNEL_RGBSDA_ALPHA,
  KHR_DF_CHANNEL_RGBSDA_BLUE,
  KHR_DF_CHANNEL_RGBSDA_GREEN,
  KHR_DF_CHANNEL_RGBSDA_RED,
  VK_FORMAT_R16G16B16A16_SFLOAT,
} from '../../internal/ktx2-constants.js';

import type { RasterDecodeFont } from '../../font.js';
import { jsonArray, jsonObject, nonnegativeSafeInteger, positiveSafeInteger } from '../../internal/raster-atlas.js';
import { validateNativeKtx2 } from '../../internal/raster-ktx.js';
import { inflateRaster } from '../../internal/raster-inflate.js';
import { readPayloadStorage } from '../../internal/raster-storage.js';
import { mergeBytes, undoDeltas, undoXyDeltas, undoZigzagDeltas } from '../../internal/raster-unfilter.js';
import { GlyphFontError } from '../../loader.js';
import {
  SLUG_EXTENSION,
  SLUG_FILTERED_ENCODING,
  SLUG_FORMAT_VERSION,
  SLUG_GLYPH_RECORD_STRIDE,
  SLUG_KIND,
  SLUG_PLANE_UNITS_PER_EM,
} from '../../internal/slug-contract.js';
import type { JsonValue, RasterDecodeArtifact, RasterResourceSource } from '../../raster.js';
import { defineRasterResourceId } from '../../config/raster-format.js';
import type { SlugData, SlugPageData } from '../slug.js';
import { compatibilityFingerprint } from '../../internal/raster-identity.js';

const ABSENT_PAGE = 0xffff;
const MAX_TEXTURE_DIMENSION = 16_384;
const MAX_RUNTIME_RESOURCE_BYTES = 256 * 1024 * 1024;

export async function decodeSlugData(
  font: RasterDecodeFont,
  raster: RasterDecodeArtifact,
  signal?: AbortSignal,
): Promise<SlugData> {
  if (raster.kind !== SLUG_KIND || raster.extension !== SLUG_EXTENSION || raster.version !== SLUG_FORMAT_VERSION) {
    throw new TypeError('Slug raster is not bound to the supplied font');
  }
  const extension = jsonObject(raster.extensionData, 'Slug extension');
  if (
    extension.version !== raster.version ||
    extension.rasterKey !== raster.rasterKey ||
    extension.fingerprint !==
      compatibilityFingerprint({
        glyphCount: font.glyphCount,
        glyphIdWidth: 16,
        kind: 'slug',
        rasterKey: raster.rasterKey,
        shaping: font.shapingFingerprint,
        source: font.sourceFingerprint,
        version: raster.version,
      }) ||
    extension.planeUnitsPerEm !== SLUG_PLANE_UNITS_PER_EM ||
    extension.recordStride !== SLUG_GLYPH_RECORD_STRIDE
  ) {
    throw new TypeError('Slug extension does not match the fixed runtime contract');
  }
  const storage = readPayloadStorage(extension, SLUG_FILTERED_ENCODING, 'Slug');
  if ('problem' in storage) {
    if (storage.unknown) throw new GlyphFontError('BAKED_FONT_INCOMPATIBLE', storage.problem);
    throw new TypeError(storage.problem);
  }
  const { compressed } = storage;
  const recordView = raster.view(nonnegativeSafeInteger(extension.recordBufferView, 'Slug recordBufferView'));
  const records = compressed
    ? mergeBytes(
        await inflateRaster(recordView, font.glyphCount * SLUG_GLYPH_RECORD_STRIDE, 'Slug records'),
        SLUG_GLYPH_RECORD_STRIDE,
      )
    : recordView;
  if (records.byteLength !== font.glyphCount * SLUG_GLYPH_RECORD_STRIDE) {
    throw new TypeError('Slug record table does not match the registered glyph count');
  }
  const pageValues = jsonArray(extension.pages, 'Slug pages');
  if (pageValues.length === 0 || pageValues.length > 65_535) {
    throw new TypeError('Slug raster must contain 1..=65535 pages');
  }
  // Every page's declared size is checked against the budget before the first payload is read or inflated.
  const declarations = pageValues.map((value, index) => readSlugPage(value, index, compressed));
  declarations.reduce(
    (total, page) =>
      checkedBytes(
        total,
        page.curveWidth * page.curveHeight * 8 + page.headerCapacity * 4 + page.referenceCapacity * 2,
      ),
    0,
  );
  const pages: SlugPageData[] = [];
  for (const [pageIndex, declaration] of declarations.entries()) {
    pages.push(await decodeSlugPage(font, raster, declaration, pageIndex, compressed, signal));
  }
  validateSlugRecordTable(records, pages, font.glyphCount);
  return { planeUnitsPerEm: SLUG_PLANE_UNITS_PER_EM, records, pages };
}

function readSlugPage(value: JsonValue, pageIndex: number, compressed: boolean) {
  const path = `Slug page ${pageIndex}`;
  const page = jsonObject(value, path);
  const curve = jsonObject(page.curve, `${path} curve`);
  const curveWidth = textureDimension(curve.width, `${path} curve width`);
  const curveHeight = textureDimension(curve.height, `${path} curve height`);
  if (curve.mipLevelCount !== 1 || curve.colorSpace !== 'linear') {
    throw new TypeError(`${path} curve must be a single-level linear texture`);
  }
  const variants = jsonArray(curve.variants, `${path} curve variants`);
  if (variants.length !== 1) throw new TypeError(`${path} must contain one curve variant`);
  const variant = jsonObject(variants[0], `${path} curve variant`);
  if (variant.container !== (compressed ? undefined : 'ktx2')) {
    throw new TypeError(
      `this font declares its compression inconsistently (${path} curve container against payloadEncoding)`,
    );
  }
  if (variant.gpuFormat !== 'rgba16float' || variant.quality !== 'lossless' || variant.requiredFeature !== undefined) {
    throw new TypeError(`${path} curve does not match the lossless RGBA16F baseline`);
  }

  const headerWidth = textureDimension(page.headerWidth, `${path} header width`);
  const headerHeight = textureDimension(page.headerHeight, `${path} header height`);
  const headerCapacity = checkedProduct(headerWidth, headerHeight, `${path} header dimensions`);
  const headerCount = boundedCount(page.headerCount, headerCapacity, `${path} header count`);
  const headerResource = jsonObject(page.headerResource, `${path} header resource`);
  const referenceWidth = textureDimension(page.referenceWidth, `${path} reference width`);
  const referenceHeight = textureDimension(page.referenceHeight, `${path} reference height`);
  const referenceCapacity = checkedProduct(referenceWidth, referenceHeight, `${path} reference dimensions`);
  const referenceCount = boundedCount(page.referenceCount, referenceCapacity, `${path} reference count`);
  const referenceResource = jsonObject(page.referenceResource, `${path} reference resource`);
  return {
    curveWidth,
    curveHeight,
    curveSource: variant.source,
    headerCount,
    headerWidth,
    headerHeight,
    headerCapacity,
    headerSource: headerResource.source,
    referenceCount,
    referenceWidth,
    referenceHeight,
    referenceCapacity,
    referenceSource: referenceResource.source,
  };
}

async function decodeSlugPage(
  font: RasterDecodeFont,
  raster: RasterDecodeArtifact,
  page: ReturnType<typeof readSlugPage>,
  pageIndex: number,
  compressed: boolean,
  signal?: AbortSignal,
): Promise<SlugPageData> {
  const path = `Slug page ${pageIndex}`;
  const { curveWidth, curveHeight, headerCount, headerWidth, headerHeight, headerCapacity } = page;
  const { referenceCount, referenceWidth, referenceHeight, referenceCapacity } = page;
  const curveSource = await rasterResourceBytes(raster, page.curveSource, `${path} curve source`, signal);
  const curveBytes = compressed
    ? undoXyDeltas(await inflateRaster(curveSource, curveWidth * curveHeight * 8, `${path} curve`))
    : validateNativeKtx2(curveSource, curveWidth, curveHeight, {
        vkFormat: VK_FORMAT_R16G16B16A16_SFLOAT,
        typeSize: 2,
        blockWidth: 1,
        blockHeight: 1,
        bytesPerBlock: 8,
        float16ChannelTypes: [
          KHR_DF_CHANNEL_RGBSDA_RED,
          KHR_DF_CHANNEL_RGBSDA_GREEN,
          KHR_DF_CHANNEL_RGBSDA_BLUE,
          KHR_DF_CHANNEL_RGBSDA_ALPHA,
        ],
      }).slice();

  const headerSource = await rasterResourceBytes(raster, page.headerSource, `${path} header source`, signal);
  const headerBytes = compressed
    ? undoDeltas(await inflateRaster(headerSource, headerCapacity * 4, `${path} header`))
    : headerSource.slice();
  assertGridLength(headerBytes, headerCapacity, 4, `${path} header`);

  const referenceSource = await rasterResourceBytes(raster, page.referenceSource, `${path} reference source`, signal);
  const referenceBytes = compressed
    ? undoZigzagDeltas(await inflateRaster(referenceSource, referenceCapacity * 2, `${path} reference`))
    : referenceSource.slice();
  assertGridLength(referenceBytes, referenceCapacity, 2, `${path} reference`);

  return {
    resource: defineRasterResourceId(`pmndrs.slug/${font.shapingFingerprint}/${raster.rasterKey}/${pageIndex}`),
    curveWidth,
    curveHeight,
    curveBytes,
    headerCount,
    headerWidth,
    headerHeight,
    headerBytes,
    referenceCount,
    referenceWidth,
    referenceHeight,
    referenceBytes,
  };
}

async function rasterResourceBytes(
  raster: RasterDecodeArtifact,
  value: JsonValue | undefined,
  path: string,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const source = jsonObject(value, path);
  if (source.type !== 'bufferView') throw new TypeError(`${path} must be a bufferView`);
  const resource: RasterResourceSource = {
    type: 'bufferView',
    bufferView: nonnegativeSafeInteger(source.bufferView, `${path} bufferView`),
  };
  return raster.resource(resource, signal);
}

function validateSlugRecordTable(records: Uint8Array, pages: readonly SlugPageData[], glyphCount: number): void {
  const view = new DataView(records.buffer, records.byteOffset, records.byteLength);
  for (let glyphId = 0; glyphId < glyphCount; glyphId += 1) {
    const offset = glyphId * SLUG_GLYPH_RECORD_STRIDE;
    const pageIndex = view.getUint16(offset + 8, true);
    if (pageIndex === ABSENT_PAGE) {
      if (!absentRecordIsCanonical(records, offset)) {
        throw new TypeError(`Slug glyph ${glyphId} has non-canonical absent data`);
      }
      continue;
    }
    const page = pages[pageIndex];
    if (page === undefined) throw new TypeError(`Slug glyph ${glyphId} references a missing page`);
    const left = view.getInt16(offset, true);
    const bottom = view.getInt16(offset + 2, true);
    const right = view.getInt16(offset + 4, true);
    const top = view.getInt16(offset + 6, true);
    const horizontalBands = view.getUint16(offset + 10, true);
    const verticalBands = view.getUint16(offset + 12, true);
    if (
      left >= right ||
      bottom >= top ||
      horizontalBands === 0 ||
      verticalBands === 0 ||
      view.getUint16(offset + 14, true) !== 0
    ) {
      throw new TypeError(`Slug glyph ${glyphId} has invalid bounds, bands, or flags`);
    }
    const curveBase = view.getUint32(offset + 16, true);
    const curveSpan = view.getUint32(offset + 20, true);
    assertAddressRange(curveBase, curveSpan, page.curveWidth * page.curveHeight, `Slug glyph ${glyphId} curve`);
    restoreRowEndPoints(page, curveBase, curveSpan);
    assertAddressRange(
      view.getUint32(offset + 24, true),
      horizontalBands,
      page.headerCount,
      `Slug glyph ${glyphId} horizontal headers`,
    );
    assertAddressRange(
      view.getUint32(offset + 28, true),
      verticalBands,
      page.headerCount,
      `Slug glyph ${glyphId} vertical headers`,
    );
    assertAddressRange(
      view.getUint32(offset + 32, true),
      view.getUint32(offset + 36, true),
      page.referenceCount,
      `Slug glyph ${glyphId} references`,
    );
  }
}

/**
 * A curve is the texel a reference names (start and control point) and the first half of the texel after it (its end
 * point), and no curve starts on the last texel of a row. Bakes up to 0.1.0 left that texel zero when a contour
 * continued past it, so the curve before it read (0, 0) as its end. The point is the next curve's start, in the next
 * texel, and is copied back here once so every reader finds it where the layout says it is.
 *
 * Later bakes write the point themselves, and set the unused half of a contour's end texel where it would otherwise
 * be zero in this position. A 0.1.0 contour that ends at exactly (0, 0) on a row's last texel with another contour
 * after it cannot be told from a continued one and takes that contour's start.
 */
function restoreRowEndPoints(page: SlugPageData, curveBase: number, curveSpan: number): void {
  const width = page.curveWidth;
  const curves = page.curveBytes;
  const end = curveBase + curveSpan - 1;
  for (let texel = curveBase - (curveBase % width) + width - 1; texel < end; texel += width) {
    const offset = texel * 8;
    let empty = true;
    for (let byte = 0; byte < 8; byte += 1) empty &&= curves[offset + byte] === 0;
    if (empty) curves.copyWithin(offset, offset + 8, offset + 12);
  }
}

function absentRecordIsCanonical(records: Uint8Array, offset: number): boolean {
  for (let byte = 0; byte < SLUG_GLYPH_RECORD_STRIDE; byte += 1) {
    if (byte === 8 || byte === 9) continue;
    if (records[offset + byte] !== 0) return false;
  }
  return true;
}

function assertAddressRange(base: number, count: number, capacity: number, label: string): void {
  if (count === 0 || base > capacity - count) {
    throw new TypeError(`${label} range is empty or outside its page resource`);
  }
}

function textureDimension(value: JsonValue | undefined, path: string): number {
  const dimension = positiveSafeInteger(value, path);
  if (dimension > MAX_TEXTURE_DIMENSION) throw new RangeError(`${path} exceeds ${MAX_TEXTURE_DIMENSION}`);
  return dimension;
}

function boundedCount(value: JsonValue | undefined, capacity: number, path: string): number {
  const count = positiveSafeInteger(value, path);
  if (count > capacity) throw new TypeError(`${path} exceeds its grid capacity`);
  return count;
}

function assertGridLength(bytes: Uint8Array, texels: number, bytesPerTexel: number, path: string): void {
  const expected = checkedProduct(texels, bytesPerTexel, `${path} byte length`);
  if (bytes.byteLength !== expected) throw new TypeError(`${path} byte length does not match its dimensions`);
}

function checkedProduct(left: number, right: number, path: string): number {
  const product = left * right;
  if (!Number.isSafeInteger(product)) throw new RangeError(`${path} overflow`);
  return product;
}

function checkedBytes(left: number, right: number): number {
  const total = left + right;
  if (!Number.isSafeInteger(total) || total > MAX_RUNTIME_RESOURCE_BYTES) {
    throw new RangeError('Slug pages exceed the runtime resource-memory limit');
  }
  return total;
}
