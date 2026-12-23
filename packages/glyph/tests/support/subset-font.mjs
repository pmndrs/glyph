import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { createFontBaker } from '@pmndrs/glyph/bake';

export const interPath = fileURLToPath(
  new URL('../../../../benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf', import.meta.url),
);

/**
 * Inter cut down to A-Z. An MSDF bake of these 27 glyphs takes a tenth of a second, so a test about containers,
 * compression or delivery bakes this and leaves whole-font behaviour to the one full Inter bake.
 */
export const LATIN_CAPITALS = Object.freeze([Object.freeze({ start: 0x41, end: 0x5a })]);

let capitals;

/** The subset as font bytes, for a baker that takes its source prepared. */
export function latinCapitalsFont() {
  capitals ??= (async () => {
    const baker = await createFontBaker(await readFile(new URL('../../dist/font-baker.wasm', import.meta.url)));
    const prepared = baker.prepare({
      source: await readFile(interPath),
      selection: { formatVersion: 0, fontFaceIndex: 0, unicodeRanges: LATIN_CAPITALS },
    });
    return { bytes: prepared.bytes, glyphCount: prepared.report.glyphCount };
  })();
  return capitals;
}
