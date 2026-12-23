/**
 * How a built-in raster's payloads are stored: `payloadEncoding` names their arrangement and `compression` the
 * algorithm applied to each. They are written in pairs, and a file with neither predates them: KTX2 data, uncompressed.
 */

export type Compression = 'deflate' | 'none';

/** `ktx2` is the plain arrangement of every format; each of the others is one format's filtered arrangement. */
export type PayloadEncoding = 'ktx2' | 'rows-up' | 'delta-split' | 'split';

export type PayloadStorage =
  | { readonly compressed: boolean }
  /** `unknown` marks a value this version does not know, as opposed to a file that contradicts itself. */
  | { readonly problem: string; readonly unknown: boolean };

const INCONSISTENT = 'this font declares its compression inconsistently';

export function readPayloadStorage(
  extension: Readonly<Record<string, unknown>>,
  filtered: PayloadEncoding,
  label: string,
): PayloadStorage {
  const { payloadEncoding, compression } = extension;
  if (payloadEncoding === undefined && compression === undefined) return { compressed: false };
  for (const [field, value, known] of [
    ['payloadEncoding', payloadEncoding, ['ktx2', filtered]],
    ['compression', compression, ['none', 'deflate']],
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
  const compressed = compression === 'deflate';
  if ((payloadEncoding === filtered) !== compressed) {
    return {
      problem: `${INCONSISTENT} (${label} payloadEncoding ${JSON.stringify(payloadEncoding)} with compression ${JSON.stringify(compression)})`,
      unknown: false,
    };
  }
  return { compressed };
}
