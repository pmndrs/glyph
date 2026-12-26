import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { bitmap, glyph } from '@pmndrs/glyph';
import { defineThreeConfig } from '@pmndrs/glyph/three';

import { loadFont } from '../../dist/loader.js';

// CrossSpace2 substitutes `hyphen' k -> hyphen.alt`: the context crosses a break after a hyphen. A line may end there
// as in browsers, and then draws the hyphen as it is without the "k".
const fixture = new URL('../../../../benches/fixtures/rendering/cross-space-2-bitmap-16.font.glb', import.meta.url);
const HYPHEN_ALT = 1466;
const text = 'a well-known half-knit sweater and the bad-kick snow-kitten at the dark-king lake';

test('a hyphen that the next letter changes ends a line in its plain form', async (t) => {
  await glyph.init();
  const font = await loadFont({ baked: { bytes: await readFile(fixture) } }, bitmap({ strikes: [16] }));
  const root = glyph.handle('three:integration:unsafe-line-end', defineThreeConfig());
  t.after(() => {
    root.dispose();
    font.dispose();
  });
  let ends = 0;
  let inside = 0;
  for (const width of [100, 140, 180, 220, 260, 300]) {
    const paragraph = root.createText({
      font,
      text,
      style: { fontSize: 24, ligatures: 'normal' },
      layout: { wrap: 'word' },
      constraints: { width: { mode: 'exact', size: width } },
    });
    t.after(() => paragraph.dispose());
    const glyphs = paragraph.glyphs();
    for (const line of glyphs.lineTextStarts.keys()) {
      const end = glyphs.lineTextEnds[line];
      const first = glyphs.lineGlyphStarts[line];
      const ids = Array.from(glyphs.glyphIds.slice(first, first + glyphs.lineGlyphCounts[line]));
      if (text.slice(end - 1, end + 1) === '-k') {
        ends += 1;
        assert.notEqual(ids.at(-1), HYPHEN_ALT, `width ${width}, line ${line}`);
      }
      inside += ids.filter((id) => id === HYPHEN_ALT).length;
    }
  }
  assert.equal(ends > 0, true, 'a line ends at such a hyphen');
  assert.equal(inside > 0, true, 'the fixture keeps the substituted hyphen inside its lines');
});
