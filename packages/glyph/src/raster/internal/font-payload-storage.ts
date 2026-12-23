import { readPayloadStorage, type DecompressRaster, type PayloadEncoding } from '../../internal/raster-storage.js';
import { GlyphFontError } from '../../loader.js';

/**
 * How a loading font's payloads are decompressed; `undefined` when they are not compressed. A payload that cannot be is
 * a font that cannot be loaded, whether it is damaged or its decoder could not be fetched, so both are font errors.
 */
export function fontDecompressor(
  extension: Readonly<Record<string, unknown>>,
  filtered: PayloadEncoding,
  label: string,
): DecompressRaster | undefined {
  const storage = readPayloadStorage(extension, filtered, label);
  if ('problem' in storage) {
    if (storage.unknown) throw new GlyphFontError('BAKED_FONT_INCOMPATIBLE', storage.problem);
    throw new TypeError(storage.problem);
  }
  const { decompress } = storage;
  if (decompress === undefined) return undefined;
  return async (bytes, length, payload) => {
    try {
      return await decompress(bytes, length, payload);
    } catch (cause) {
      throw new GlyphFontError('RASTER_DECOMPRESSION', cause instanceof Error ? cause.message : String(cause), {
        cause,
      });
    }
  };
}
