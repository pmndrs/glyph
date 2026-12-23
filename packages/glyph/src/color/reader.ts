import { GlyphError } from '../glyph-error.js';
import type { ColorGlyphSource } from './record.js';

export interface ColorFontRequest {
  readonly source: Uint8Array;
  readonly fontFaceIndex: number;
  readonly glyphCount: number;
  readonly palette: number;
}

/** Reads a font's color glyphs, or answers undefined for a font it has no part in. */
export type ColorFontReader = (request: ColorFontRequest) => ColorGlyphSource | undefined;

const readers = new Set<ColorFontReader>();

/** Adds a way to read color fonts at run time. The last one added is asked first. */
export function registerColorFontReader(reader: ColorFontReader): void {
  readers.add(reader);
}

export function readColorFont(request: ColorFontRequest): ColorGlyphSource {
  for (const reader of [...readers].reverse()) {
    const source = reader(request);
    if (source !== undefined) return source;
  }
  throw new GlyphError(
    'format-unavailable',
    'no registered reader makes color glyphs from this font; bake it, or register a reader for its color tables',
  );
}
