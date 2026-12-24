import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { createFontBaker } from '@pmndrs/glyph/bake';

import { fingerprint128, fingerprintDomain } from '../../dist/internal/content-digest.js';

function fixture(path) {
  return fileURLToPath(new URL(`../../../../benches/fixtures/fonts/${path}`, import.meta.url));
}

/** TrueType outlines. */
export const interPath = fixture('inter-v4.1/Inter-Regular.ttf');
/** CFF outlines. */
export const dancingScriptPath = fixture('dancing-script-3.000/DancingScript-Regular.otf');

/**
 * A-Z. An MSDF bake of these 27 glyphs takes a tenth of a second, so a test about containers, compression or delivery
 * bakes them and leaves whole-font behaviour to the one full Inter bake.
 */
export const LATIN_CAPITALS = Object.freeze([Object.freeze({ start: 0x41, end: 0x5a })]);

/** A raster bake and its validator only repeat the shaping identity they are given, so any well-formed one serves. */
const SHAPING_FINGERPRINT = '0e83f1eecef0d421fa6c592495eb46f5';

const subsets = new Map();

/** A font file cut to the capitals, as the source a raster baker takes. Read-only: callers copy before editing. */
export function latinCapitals(path = interPath) {
  if (!subsets.has(path)) subsets.set(path, subset(path));
  return subsets.get(path);
}

async function subset(path) {
  const baker = await createFontBaker(await readFile(new URL('../../dist/font-baker.wasm', import.meta.url)));
  const prepared = baker.prepare({
    source: await readFile(path),
    selection: { formatVersion: 0, fontFaceIndex: 0, unicodeRanges: LATIN_CAPITALS },
  });
  return {
    source: prepared.bytes,
    sourceFingerprint: fingerprint128(prepared.bytes, fingerprintDomain.source),
    shapingFingerprint: SHAPING_FINGERPRINT,
    glyphCount: prepared.report.glyphCount,
    fontFaceIndex: 0,
  };
}
