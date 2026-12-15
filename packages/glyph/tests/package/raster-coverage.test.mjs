import assert from 'node:assert/strict';
import test from 'node:test';

import { normalizeRasterCoverage, RasterCoverageError } from '../../dist/raster-coverage.js';
import { normalizeBitmapOptions } from '../../dist/internal/bitmap-contract.js';
import { assertRasterCoverage } from '../../dist/internal/raster-coverage-artifact.js';

const authored = {
  unicodeRanges: [
    { start: 0x61, end: 0x7a },
    { start: 0x41, end: 0x5a },
  ],
  text: 'AB',
  glyphIds: [7, 3],
};

test('normalizes the complete Bitmap Worker option boundary without dropping coverage', () => {
  assert.deepEqual(normalizeBitmapOptions({ strikes: [32, 16], coverage: authored }), {
    strikes: [16, 32],
    coverage: normalizeRasterCoverage(authored),
  });
  assert.throws(() => normalizeBitmapOptions({ strikes: [16], unknown: true }), /unknown property/);
});

test('rejects ambiguous, unbounded, and non-scalar coverage input', () => {
  for (const coverage of [
    {},
    { glyphIds: [3, 3] },
    { glyphIds: [-1] },
    { glyphIds: [65_536] },
    {
      unicodeRanges: [
        { start: 65, end: 90 },
        { start: 70, end: 80 },
      ],
    },
    { unicodeRanges: [{ start: 0xd7ff, end: 0xe000 }] },
    { text: '\ud800' },
    { unknown: true },
  ]) {
    assert.throws(() => normalizeRasterCoverage(coverage));
  }
});

test('checks shaped font-local glyphs before publishing a bounded raster batch', () => {
  const layout = {
    glyphIds: Uint16Array.of(3, 7, 9),
    glyphFontSlots: Uint16Array.of(0, 1, 0),
  };
  const selected = Uint8Array.of((1 << 3) | (1 << 7), 1 << 1);
  assert.doesNotThrow(() => assertRasterCoverage(layout, 0, selected, 'bitmap'));
  assert.throws(
    () => assertRasterCoverage(layout, 1, Uint8Array.of(1 << 3, 0), 'bitmap'),
    (error) => error instanceof RasterCoverageError && error.missingGlyphIds.join(',') === '7',
  );
});
