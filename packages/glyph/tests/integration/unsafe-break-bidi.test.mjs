import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { bitmap, glyph } from '@pmndrs/glyph';
import { defineThreeConfig } from '@pmndrs/glyph/three';

import { loadFont } from '../../dist/loader.js';

// CrossSpace substitutes `space a' -> a.init`: a line that starts at `a` has the width of the `a` it draws alone.
// A paragraph with an RTL run breaks there too, at the same places and with the same widths.
const fixtureUrl = new URL('../../../../benches/fixtures/rendering/cross-space-bitmap-16.font.glb', import.meta.url);
const text = 'the apple ate a banana while the eagle and the ape made a cake at the lake; a bee came and ate a pear';
const WIDTHS = [200, 240, 280, 320, 360, 400];

test('a paragraph with an RTL run breaks at a boundary whose width needs the line shaped alone', async (t) => {
  await glyph.init();
  const font = await loadFont({ baked: { bytes: await readFile(fixtureUrl) } }, bitmap({ strikes: [16] }));
  const root = glyph.handle('three:integration:unsafe-break-bidi', defineThreeConfig());
  t.after(() => {
    root.dispose();
    font.dispose();
  });
  const lines = (tail, width) => {
    const paragraph = root.createText({
      font,
      text: text + tail,
      style: { fontSize: 24, ligatures: 'normal' },
      layout: { wrap: 'word' },
      constraints: { width: { mode: 'exact', size: width } },
    });
    const glyphs = paragraph.glyphs();
    // The last line of the plain text is the one that the tail joins.
    const found = Array.from(glyphs.lineTextStarts, (start, line) => [start, glyphs.lineAdvances[line]]);
    paragraph.dispose();
    return found;
  };
  let startsAtA = 0;
  for (const width of WIDTHS) {
    const plain = lines('', width).slice(0, -1);
    startsAtA += plain.filter(([start]) => start > 0 && text[start] === 'a').length;
    assert.deepEqual(lines(' אב', width).slice(0, plain.length), plain, `width ${width}`);
  }
  assert.equal(startsAtA > 0, true, 'a line starts at an `a` that is drawn shaped alone');
});
