import { constants, deflateSync, inflateSync } from 'node:zlib';

import type { RasterBakeArtifact, RasterBakeRequest } from '../bake.js';
import type { JsonValue } from '../raster.js';
import { align4, encodeGlb } from '../internal/compose-bake.js';
import { fingerprint128, fingerprintDomain } from '../internal/content-digest.js';
import { readBufferViews } from '../internal/font-artifact-reader.js';
import { readGlb } from '../internal/glb-reader.js';
import { MSDF_RGBA8 } from '../internal/msdf-atlas.js';
import {
  MSDF_COMPRESSED_CONTAINER,
  MSDF_COMPRESSED_FORMAT_VERSION,
  MSDF_EXTENSION,
  MSDF_FORMAT_VERSION,
} from '../internal/msdf-contract.js';
import { NodeBakeError } from '../internal/node-bake-error.js';
import { asArray, asInteger, requireNonArrayObject } from '../internal/raster-artifact-validation.js';
import type { ResolvedRasterBakePlan } from '../internal/raster-bake-plan.js';
import { compatibilityFingerprint } from '../internal/raster-identity.js';
import { validateNativeKtx2 } from '../internal/raster-ktx.js';
import { DENSE_GLYPH_RECORD_STRIDE } from '../internal/raster-records.js';

/** The named compressions; `compress: true` and a bare `--compress` mean `'default'`, a row filter and zlib. */
export type Compression = 'default';

const COMPRESSIONS: readonly Compression[] = ['default'];
/** Bounds `--check`, which inflates a file the caller named: the runtime's own raster-memory limit. */
const MAX_INFLATED_BYTES = 256 * 1024 * 1024;

/** Reads the caller's `compress` value once; everything after reads the result. */
export function normalizeCompression(value: unknown): Compression | undefined {
  if (value === undefined || value === false) return undefined;
  if (value === true) return 'default';
  const named = COMPRESSIONS.find((compression) => compression === value);
  if (named !== undefined) return named;
  throw new NodeBakeError(
    'UNKNOWN_COMPRESSION',
    `unknown compression ${JSON.stringify(value)}; accepted: ${COMPRESSIONS.join(', ')}`,
  );
}

/** One view that compression rewrites. */
interface Payload {
  readonly view: number;
  /** The filtered bytes to deflate, from the plain view. */
  filter(plain: Uint8Array): Uint8Array;
  /** Names the encoding where the document declares one. */
  declare(): void;
}

interface RasterCompressor {
  readonly extension: string;
  readonly version: number;
  readonly compressedVersion: number;
  /** Every view to compress, grouped as the bake report's pages are, then the views no page reports. */
  payloads(extension: Record<string, unknown>): {
    readonly pages: readonly (readonly Payload[])[];
    readonly records: readonly Payload[];
  };
}

const COMPRESSORS: readonly RasterCompressor[] = [
  {
    extension: MSDF_EXTENSION,
    version: MSDF_FORMAT_VERSION,
    compressedVersion: MSDF_COMPRESSED_FORMAT_VERSION,
    payloads: (msdf) => ({
      pages: asArray(msdf.pages, 'pages').map((value) => {
        const { variant, view, width, height } = texturePage(value);
        return [
          {
            view,
            filter: (plain) => filterRows(validateNativeKtx2(plain, width, height, MSDF_RGBA8), width),
            declare: () => void (variant.container = MSDF_COMPRESSED_CONTAINER),
          },
        ];
      }),
      records: [recordPayload(msdf.recordBufferView, DENSE_GLYPH_RECORD_STRIDE)],
    }),
  },
];

function compressorFor({ baker }: ResolvedRasterBakePlan): RasterCompressor | undefined {
  return COMPRESSORS.find(({ extension, version }) => baker.extension === extension && baker.version === version);
}

/** Whether a plan writes a built-in raster; a third-party raster is left as it is. */
export function isCompressible(plan: ResolvedRasterBakePlan): boolean {
  return compressorFor(plan) !== undefined;
}

/**
 * Turns each built-in plan into one that writes compressed payloads. The raster key is already resolved and stays; the
 * version and the compatibility fingerprint name the written format.
 */
export function compressRasterPlans(
  plans: readonly ResolvedRasterBakePlan[],
  compression: Compression | undefined,
): readonly ResolvedRasterBakePlan[] {
  if (compression === undefined) return plans;
  return plans.map((plan) => {
    const compressor = compressorFor(plan);
    if (compressor === undefined) return plan;
    return {
      ...plan,
      baker: {
        ...plan.baker,
        version: compressor.compressedVersion,
        bake: async (request: RasterBakeRequest<JsonValue>) =>
          compressBake(compressor, request, await plan.baker.bake(request)),
      },
    };
  });
}

function compressBake(
  compressor: RasterCompressor,
  request: RasterBakeRequest<JsonValue>,
  result: RasterBakeArtifact,
): RasterBakeArtifact {
  const artifact = result.artifacts[0]!;
  const { document, views } = readArtifact(artifact.bytes);
  const extension = extensionOf(document, compressor.extension);
  extension.version = compressor.compressedVersion;
  extension.fingerprint = compatibilityFingerprint({
    glyphCount: request.font.glyphCount,
    glyphIdWidth: 16,
    kind: result.kind,
    rasterKey: result.rasterKey,
    shaping: request.font.shapingFingerprint,
    source: request.font.sourceFingerprint,
    version: compressor.compressedVersion,
  });
  const compress = (payload: Payload): number => {
    const stream = deflateSync(payload.filter(views[payload.view]!), { level: constants.Z_BEST_COMPRESSION });
    views[payload.view] = stream;
    payload.declare();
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
    version: compressor.compressedVersion,
    artifacts: [{ ...artifact, bytes, fingerprint: fingerprint128(bytes, fingerprintDomain.artifact) }],
    report: { ...result.report, pages, serializedBytes: bytes.byteLength },
  };
}

/**
 * Whether two artifacts differ only in how their payloads were deflated, which may vary between Node builds: JSON
 * metadata and filtered bytes must all match. `expected` is a file the caller named, so one that cannot be read this
 * way does not match.
 */
export function equalInflatedArtifacts(expected: Uint8Array, actual: Uint8Array): boolean {
  let inflated: Uint8Array;
  try {
    inflated = inflateArtifact(expected);
  } catch {
    return false;
  }
  return Buffer.from(inflated).equals(inflateArtifact(actual));
}

function inflateArtifact(bytes: Uint8Array): Uint8Array {
  const { document, views } = readArtifact(bytes);
  for (const compressor of COMPRESSORS) {
    const extensions = requireNonArrayObject(document.extensions, '/extensions');
    if (extensions[compressor.extension] === undefined) continue;
    const extension = extensionOf(document, compressor.extension);
    if (extension.version !== compressor.compressedVersion) continue;
    const { pages, records } = compressor.payloads(extension);
    for (const { view } of [...pages.flat(), ...records]) {
      views[view] = inflateSync(views[view]!, { maxOutputLength: MAX_INFLATED_BYTES });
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

/** A page's first variant: built-in bakers write one. */
function texturePage(value: unknown) {
  const page = requireNonArrayObject(value, 'page');
  const variant = requireNonArrayObject(asArray(page.variants, 'variants')[0], 'variant');
  const source = requireNonArrayObject(variant.source, 'source');
  return {
    variant,
    view: viewIndex(source.bufferView),
    width: asInteger(page.width, 'width', 1, 16_384),
    height: asInteger(page.height, 'height', 1, 16_384),
  };
}

/** Records are byte-transposed by their stride; the raster version alone names that. */
function recordPayload(bufferView: unknown, stride: number): Payload {
  return { view: viewIndex(bufferView), filter: (plain) => splitBytes(plain, stride), declare: () => {} };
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
