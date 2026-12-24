// A namespace, because importing a missing name fails and Node before 22.15 has no `zstdCompressSync`.
import * as zlib from 'node:zlib';

import type { RasterBakeArtifact, RasterBakeRequest } from '../bake.js';
import type { JsonValue } from '../raster.js';
import { align4, encodeGlb } from '../internal/compose-bake.js';
import { fingerprint128, fingerprintDomain } from '../internal/content-digest.js';
import { readBufferViews } from '../internal/font-artifact-reader.js';
import { readGlb } from '../internal/glb-reader.js';
import { MSDF_RGBA8 } from '../internal/msdf-atlas.js';
import { MSDF_EXTENSION, MSDF_FILTERED_ENCODING } from '../internal/msdf-contract.js';
import { NodeBakeError } from '../internal/node-bake-error.js';
import { asArray, asInteger, requireNonArrayObject } from '../internal/raster-artifact-validation.js';
import type { ResolvedRasterBakePlan } from '../internal/raster-bake-plan.js';
import { validateNativeKtx2 } from '../internal/raster-ktx.js';
import { RASTER_DECOMPRESSORS, type Compression, type PayloadEncoding } from '../internal/raster-storage.js';
import { SLUG_EXTENSION, SLUG_FILTERED_ENCODING, SLUG_GLYPH_RECORD_STRIDE } from '../internal/slug-contract.js';
import { BITMAP_EXTENSION, BITMAP_FILTERED_ENCODING } from '../internal/bitmap-contract.js';
import {
  KHR_DF_CHANNEL_RGBSDA_ALPHA,
  KHR_DF_CHANNEL_RGBSDA_BLUE,
  KHR_DF_CHANNEL_RGBSDA_GREEN,
  KHR_DF_CHANNEL_RGBSDA_RED,
  VK_FORMAT_R16G16B16A16_SFLOAT,
  VK_FORMAT_R8_UNORM,
} from '../internal/ktx2-constants.js';
import { DENSE_GLYPH_RECORD_STRIDE } from '../internal/raster-records.js';

export type { Compression };

const COMPRESSIONS: readonly Compression[] = ['deflate', 'zstd', 'none'];
/** Compresses one payload. A deflate stream always ends in a checksum; a Zstandard frame has to be asked for one. */
export const COMPRESS: Readonly<Record<Exclude<Compression, 'none'>, (bytes: Uint8Array) => Uint8Array>> = {
  deflate: (bytes) => zlib.deflateSync(bytes, { level: zlib.constants.Z_BEST_COMPRESSION }),
  zstd: (bytes) =>
    zlib.zstdCompressSync(bytes, {
      // More than any frame needs. Node writes a second, empty frame after one that exactly fills its output chunk.
      chunkSize: bytes.byteLength + (bytes.byteLength >> 8) + 1024,
      params: { [zlib.constants.ZSTD_c_compressionLevel]: 19, [zlib.constants.ZSTD_c_checksumFlag]: 1 },
    }),
};
const R8_FORMAT = {
  vkFormat: VK_FORMAT_R8_UNORM,
  blockWidth: 1,
  blockHeight: 1,
  bytesPerBlock: 1,
  uncompressedChannelTypes: [KHR_DF_CHANNEL_RGBSDA_RED],
} as const;
const CURVE_FORMAT = {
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
} as const;
/** Bounds `--check`, which decompresses a file the caller named: the runtime's own raster-memory limit. */
const MAX_DECOMPRESSED_BYTES = 256 * 1024 * 1024;

export function compressionNamed(name: unknown): Compression | undefined {
  return COMPRESSIONS.find((compression) => compression === name);
}

/** Reads the caller's `compression` value once; everything after reads the result. */
export function normalizeCompression(value: unknown): Compression {
  if (value === undefined) return 'deflate';
  const named = compressionNamed(value);
  if (named === 'zstd' && typeof zlib.zstdCompressSync !== 'function') {
    throw new NodeBakeError(
      'COMPRESSION_UNAVAILABLE',
      `compression "zstd" needs Node 22.15 or newer (23.8 or newer for Node 23), and this is Node ${process.versions.node}; update Node or use "deflate"`,
    );
  }
  if (named !== undefined) return named;
  throw new NodeBakeError(
    'UNKNOWN_COMPRESSION',
    `unknown compression ${JSON.stringify(value)}; accepted: "deflate" (the default), "zstd" and "none" (uncompressed)`,
  );
}

/** One view that compression rewrites. */
interface Payload {
  readonly view: number;
  /** The filtered bytes to compress, from the plain view. */
  filter(plain: Uint8Array): Uint8Array;
  /** The page variant whose KTX2 container the filtered bytes no longer have. */
  readonly variant?: Record<string, unknown>;
}

interface RasterCompressor {
  readonly extension: string;
  /** The `payloadEncoding` that `filter` produces. */
  readonly encoding: PayloadEncoding;
  /** Every view to compress, grouped as the bake report's pages are, then the views no page reports. */
  payloads(extension: Record<string, unknown>): {
    readonly pages: readonly (readonly Payload[])[];
    readonly records: readonly Payload[];
  };
}

const COMPRESSORS: readonly RasterCompressor[] = [
  {
    extension: MSDF_EXTENSION,
    encoding: MSDF_FILTERED_ENCODING,
    payloads: (msdf) => ({
      pages: asArray(msdf.pages, 'pages').map((value) => {
        const { variant, view, width, height } = texturePage(value);
        return [
          {
            view,
            variant,
            filter: (plain) => filterRows(validateNativeKtx2(plain, width, height, MSDF_RGBA8), width),
          },
        ];
      }),
      records: [recordPayload(msdf.recordBufferView, DENSE_GLYPH_RECORD_STRIDE)],
    }),
  },
  {
    extension: SLUG_EXTENSION,
    encoding: SLUG_FILTERED_ENCODING,
    payloads: (slug) => ({
      pages: asArray(slug.pages, 'pages').map(slugPage),
      records: [recordPayload(slug.recordBufferView, SLUG_GLYPH_RECORD_STRIDE)],
    }),
  },
  {
    extension: BITMAP_EXTENSION,
    encoding: BITMAP_FILTERED_ENCODING,
    payloads: (bitmap) => {
      const strikes = asArray(bitmap.strikes, 'strikes').map((value) => requireNonArrayObject(value, 'strike'));
      return {
        pages: strikes.flatMap((strike) => asArray(strike.pages, 'pages').map(bitmapPage)),
        records: strikes.map((strike) => recordPayload(strike.recordBufferView, DENSE_GLYPH_RECORD_STRIDE)),
      };
    },
  },
];

function compressorFor({ baker }: ResolvedRasterBakePlan): RasterCompressor | undefined {
  return COMPRESSORS.find(({ extension }) => baker.extension === extension && baker.version === 0);
}

/**
 * The storage fields a plan's raster declares when baked with `compression`; `undefined` for a third-party raster,
 * which is left as it is.
 */
export function plannedStorage(
  plan: ResolvedRasterBakePlan,
  compression: Compression,
): { readonly payloadEncoding: PayloadEncoding; readonly compression: Compression } | undefined {
  const compressor = compressorFor(plan);
  if (compressor === undefined) return undefined;
  return { payloadEncoding: compression === 'none' ? 'ktx2' : compressor.encoding, compression };
}

/**
 * Turns each built-in plan into one that writes compressed payloads. Only the payloads and the two storage fields
 * change: the data, its raster key and its compatibility fingerprint are the same.
 */
export function compressRasterPlans(
  plans: readonly ResolvedRasterBakePlan[],
  compression: Compression,
): readonly ResolvedRasterBakePlan[] {
  if (compression === 'none') return plans;
  return plans.map((plan) => {
    const compressor = compressorFor(plan);
    if (compressor === undefined) return plan;
    return {
      ...plan,
      baker: {
        ...plan.baker,
        bake: async (request: RasterBakeRequest<JsonValue>) =>
          compressBake(compressor, compression, await plan.baker.bake(request)),
      },
    };
  });
}

function compressBake(
  compressor: RasterCompressor,
  compression: Exclude<Compression, 'none'>,
  result: RasterBakeArtifact,
): RasterBakeArtifact {
  const artifact = result.artifacts[0]!;
  const { document, views } = readArtifact(artifact.bytes);
  const extension = extensionOf(document, compressor.extension);
  extension.payloadEncoding = compressor.encoding;
  extension.compression = compression;
  const compress = (payload: Payload): number => {
    const stream = COMPRESS[compression](payload.filter(views[payload.view]!));
    views[payload.view] = stream;
    delete payload.variant?.container;
    return stream.byteLength;
  };
  const payloads = compressor.payloads(extension);
  const pages = payloads.pages.map((page, index) => ({
    ...result.report.pages[index]!,
    encodedBytes: page.reduce((total, payload) => total + compress(payload), 0),
  }));
  payloads.records.forEach(compress);
  const bytes = repack(document, views);
  return {
    ...result,
    artifacts: [{ ...artifact, bytes, fingerprint: fingerprint128(bytes, fingerprintDomain.artifact) }],
    report: { ...result.report, pages, serializedBytes: bytes.byteLength },
  };
}

/** Whether every compressed payload of an existing file is one stream the loader accepts. */
export async function payloadsDecompress(bytes: Uint8Array): Promise<boolean> {
  try {
    await decompressArtifact(bytes);
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether two artifacts differ only in how their payloads were compressed, which may vary between Node builds: JSON
 * metadata and filtered bytes must all match. `expected` is a file the caller named, so one that cannot be read this
 * way does not match.
 */
export async function equalDecompressedArtifacts(expected: Uint8Array, actual: Uint8Array): Promise<boolean> {
  let decompressed: Uint8Array;
  try {
    decompressed = await decompressArtifact(expected);
  } catch {
    return false;
  }
  return Buffer.from(decompressed).equals(await decompressArtifact(actual));
}

async function decompressArtifact(bytes: Uint8Array): Promise<Uint8Array> {
  const { document, views } = readArtifact(bytes);
  for (const compressor of COMPRESSORS) {
    const extensions = requireNonArrayObject(document.extensions, '/extensions');
    if (extensions[compressor.extension] === undefined) continue;
    const extension = extensionOf(document, compressor.extension);
    const compression = compressionNamed(extension.compression);
    if (compression === undefined || compression === 'none') continue;
    const { pages, records } = compressor.payloads(extension);
    for (const { view } of [...pages.flat(), ...records]) {
      const stream = views[view]!;
      // Node measures the payload, but it also accepts bytes after a stream and a cut-off frame. The loader's own
      // decompressor settles it.
      const measure = compression === 'zstd' ? zlib.zstdDecompressSync : zlib.inflateSync;
      const { byteLength } = measure(stream, { maxOutputLength: MAX_DECOMPRESSED_BYTES });
      views[view] = await RASTER_DECOMPRESSORS[compression](stream, byteLength, 'payload');
    }
  }
  return repack(document, views);
}

function readArtifact(bytes: Uint8Array) {
  const parsed = readGlb(bytes);
  const views = readBufferViews(parsed).map(({ byteOffset, byteLength }) =>
    parsed.bin.subarray(byteOffset, byteOffset + byteLength),
  );
  return { document: parsed.document as Record<string, unknown>, views };
}

function extensionOf(document: Readonly<Record<string, unknown>>, name: string): Record<string, unknown> {
  return requireNonArrayObject(requireNonArrayObject(document.extensions, '/extensions')[name], name);
}

function viewIndex(value: unknown): number {
  return asInteger(value, 'bufferView', 0, Number.MAX_SAFE_INTEGER);
}

/**
 * A compressed page holds one variant. The built-in bakers write one; a caller's baker under a built-in extension name
 * may write more, and rewriting one of them would leave an invalid file.
 */
function onlyVariant(value: unknown): Record<string, unknown> {
  const variants = asArray(value, 'variants');
  if (variants.length !== 1) {
    throw new NodeBakeError(
      'RASTER_VARIANT_COUNT',
      `a compressed raster page holds one variant and this one has ${variants.length}; bake with compression "none"`,
    );
  }
  return requireNonArrayObject(variants[0], 'variant');
}

function texturePage(value: unknown) {
  const page = requireNonArrayObject(value, 'page');
  const variant = onlyVariant(page.variants);
  const source = requireNonArrayObject(variant.source, 'source');
  return {
    variant,
    view: viewIndex(source.bufferView),
    width: asInteger(page.width, 'width', 1, 16_384),
    height: asInteger(page.height, 'height', 1, 16_384),
  };
}

/** A Bitmap page is compressed as it is: every image filter tried made these coverage texels larger. */
function bitmapPage(value: unknown): readonly Payload[] {
  const { variant, view, width, height } = texturePage(value);
  return [{ view, variant, filter: (plain) => validateNativeKtx2(plain, width, height, R8_FORMAT) }];
}

/** A Slug page's curve texture, band headers and curve references. */
function slugPage(value: unknown): readonly Payload[] {
  const page = requireNonArrayObject(value, 'page');
  const curve = requireNonArrayObject(page.curve, 'curve');
  const variant = onlyVariant(curve.variants);
  const width = asInteger(curve.width, 'width', 1, 16_384);
  const height = asInteger(curve.height, 'height', 1, 16_384);
  const view = (entry: unknown): number =>
    viewIndex(requireNonArrayObject(requireNonArrayObject(entry, 'resource').source, 'source').bufferView);
  return [
    {
      view: view(variant),
      variant,
      filter: (plain) => filterCurves(validateNativeKtx2(plain, width, height, CURVE_FORMAT)),
    },
    { view: view(page.headerResource), filter: filterHeaders },
    { view: view(page.referenceResource), filter: filterReferences },
  ];
}

/** Each u16 minus the one two before it, so x follows x and y follows y, then byte-transposed. */
function filterCurves(plain: Uint8Array): Uint8Array {
  const values = new Uint16Array(new Uint8Array(plain).buffer);
  for (let index = values.length - 1; index >= 2; index -= 1) values[index]! -= values[index - 2]!;
  return splitBytes(new Uint8Array(values.buffer), 2);
}

/** Each u32 minus the one before it, then byte-transposed. */
function filterHeaders(plain: Uint8Array): Uint8Array {
  const values = new Uint32Array(new Uint8Array(plain).buffer);
  for (let index = values.length - 1; index >= 1; index -= 1) values[index]! -= values[index - 1]!;
  return splitBytes(new Uint8Array(values.buffer), 4);
}

/** Each u16 minus the one before it, zigzag-mapped so both signs stay small, then byte-transposed. */
function filterReferences(plain: Uint8Array): Uint8Array {
  const values = new Uint16Array(new Uint8Array(plain).buffer);
  for (let index = values.length - 1; index >= 0; index -= 1) {
    const delta = ((values[index]! - (values[index - 1] ?? 0)) << 16) >> 16;
    values[index] = (delta << 1) ^ (delta >> 15);
  }
  return splitBytes(new Uint8Array(values.buffer), 2);
}

/** Records are byte-transposed by their stride. */
function recordPayload(bufferView: unknown, stride: number): Payload {
  return { view: viewIndex(bufferView), filter: (plain) => splitBytes(plain, stride) };
}

/** Preserve the original view indices, including records and optional coverage. */
function repack(document: Record<string, unknown>, views: readonly Uint8Array[]): Uint8Array {
  let length = 0;
  const directory = asArray(document.bufferViews, 'bufferViews').map((entry, index) => {
    const byteOffset = align4(length);
    const { byteLength } = views[index]!;
    length = byteOffset + byteLength;
    return { ...requireNonArrayObject(entry, 'bufferView'), byteOffset, byteLength };
  });
  const bin = new Uint8Array(length);
  for (const [index, view] of views.entries()) bin.set(view, directory[index]!.byteOffset);
  return encodeGlb({ ...document, buffers: [{ byteLength: length }], bufferViews: directory }, bin);
}

/** Every byte 0 of the `stride`-byte elements, then every byte 1, and so on. */
function splitBytes(bytes: Uint8Array, stride: number): Uint8Array {
  const count = bytes.byteLength / stride;
  const output = new Uint8Array(bytes.byteLength);
  for (let byte = 0; byte < stride; byte += 1) {
    const start = byte * count;
    for (let index = 0; index < count; index += 1) output[start + index] = bytes[index * stride + byte]!;
  }
  return output;
}

/** For each RGBA8 row: its R, G, B and A runs, each byte minus the one above it. */
function filterRows(rgba: Uint8Array, width: number): Uint8Array {
  const stride = width * 4;
  const filtered = new Uint8Array(rgba.byteLength);
  for (let row = 0; row < rgba.byteLength; row += stride) {
    for (let channel = 0; channel < 4; channel += 1) {
      const run = row + channel * width;
      for (let x = 0; x < width; x += 1) {
        const at = row + x * 4 + channel;
        filtered[run + x] = rgba[at]! - (row === 0 ? 0 : rgba[at - stride]!);
      }
    }
  }
  return filtered;
}
