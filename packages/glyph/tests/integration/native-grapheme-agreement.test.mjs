// The micro lane's `Intl.Segmenter` boundaries against the shipped engine's, on a real Wasm build.
//
// The engine segments in Rust (`rust/shaper/src/unicode.rs`) and an application reads its graphemes only
// through a prepared `Text`. Both sides are checked against the official Unicode 17 vectors, so a
// disagreement names which side left the standard.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { findNativeGraphemeBoundaries } from '../../dist/internal/native-graphemes.js';
import { loadFont } from '../../dist/loader.js';
import { findEngineGraphemeBoundaries } from '../support/engine-graphemes.mjs';
import { GRAPHEME_BREAK_VECTOR_COUNT, graphemeBreakVectors } from '../support/grapheme-break-vectors.mjs';
import { createThreeTestHandle } from '../support/three-handle.mjs';

test('Intl.Segmenter and the engine agree on every Unicode 17 extended-grapheme vector', async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await loadFont(
    {
      baked: {
        bytes: await readFile(
          new URL('../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb', import.meta.url),
        ),
      },
    },
    bitmap({ strikes: [16] }),
  );
  t.after(() => font.dispose());
  const group = three.createTextGroup();
  const text = three.createText({ font, style: { fontSize: 16 }, text: '' });
  group.add(text);
  t.after(() => {
    text.dispose();
    group.dispose();
  });

  const cases = await graphemeBreakVectors();
  assert.equal(cases.length, GRAPHEME_BREAK_VECTOR_COUNT);
  for (const entry of cases) {
    text.text = entry.text;
    const engine = findEngineGraphemeBoundaries(text, entry.text.length);
    assert.deepEqual(engine, entry.boundaries, `engine, GraphemeBreakTest line ${entry.line}`);
    assert.deepEqual(
      [...findNativeGraphemeBoundaries(entry.text)],
      engine,
      `Intl.Segmenter against the engine, GraphemeBreakTest line ${entry.line}`,
    );
  }
});
