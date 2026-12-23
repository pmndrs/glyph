import { inflateRaster } from './raster-inflate.js';
import { unzstdRaster } from './raster-unzstd.js';

/**
 * How a built-in raster's payloads are stored: `payloadEncoding` names their arrangement and `compression` the
 * algorithm applied to each. They are written in pairs, and a file with neither predates them: KTX2 data, uncompressed.
 */

export type Compression = 'deflate' | 'zstd' | 'none';

/** Decompresses one payload to exactly `length` bytes, or rejects it as invalid. */
export type DecompressRaster = (bytes: Uint8Array, length: number, label: string) => Promise<Uint8Array>;

export const RASTER_DECOMPRESSORS: Readonly<Record<Exclude<Compression, 'none'>, DecompressRaster>> = {
  deflate: inflateRaster,
  zstd: unzstdRaster,
};

/** `ktx2` is the plain arrangement of every format; each of the others is one format's filtered arrangement. */
export type PayloadEncoding = 'ktx2' | 'rows-up' | 'delta-split' | 'split';

export type PayloadStorage =
  /** `decompress` reads its compressed payloads; an uncompressed raster has none. */
  | { readonly decompress: DecompressRaster | undefined }
  /** `unknown` marks a value this version does not know, as opposed to a file that contradicts itself. */
  | { readonly problem: string; readonly unknown: boolean };

const INCONSISTENT = 'this font declares its compression inconsistently';

export function readPayloadStorage(
  extension: Readonly<Record<string, unknown>>,
  filtered: PayloadEncoding,
  label: string,
): PayloadStorage {
  const { payloadEncoding, compression } = extension;
  if (payloadEncoding === undefined && compression === undefined) return { decompress: undefined };
  for (const [field, value, known] of [
    ['payloadEncoding', payloadEncoding, ['ktx2', filtered]],
    ['compression', compression, ['none', 'deflate', 'zstd']],
  ] as const) {
    if (value === undefined) {
      return { problem: `${INCONSISTENT} (${label} declares no ${field})`, unknown: false };
    }
    if (!(known as readonly unknown[]).includes(value)) {
      return {
        problem: `this Glyph version cannot read this font's compression (${label} ${field} ${JSON.stringify(value)})`,
        unknown: true,
      };
    }
  }
  const decompress = compression === 'none' ? undefined : RASTER_DECOMPRESSORS[compression as 'deflate' | 'zstd'];
  if ((payloadEncoding === filtered) !== (decompress !== undefined)) {
    return {
      problem: `${INCONSISTENT} (${label} payloadEncoding ${JSON.stringify(payloadEncoding)} with compression ${JSON.stringify(compression)})`,
      unknown: false,
    };
  }
  return { decompress };
}
