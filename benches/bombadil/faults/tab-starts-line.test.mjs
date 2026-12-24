// Found by `scripts/check-lines.mts`. A tab or an ideographic space hangs at every line end, as a space does; see the decision
// spaces-hang-at-line-ends. Right after a space it starts the next line where nothing else lets the line break: before a closing
// mark, or behind a word that is wider than its line.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

for (const [name, space] of [
  ['a space', ' '],
  ['a tab', '\t'],
  ['an ideographic space', '\u3000'],
]) {
  for (const [place, word, after, width] of [
    ['before a closing mark', 'aaaaaa', ')', 56],
    ['after a letter wider than its line', 'M', '', 10],
  ]) {
    test(`${name} after a space ${place} does not start a line`, async () => {
      const font = await face('inter-bitmap-16-32.font.glb', bitmap({ strikes: [16, 32] }));
      const scene = createScene();
      const text = `${word} ${space}${after}`;
      const constraints = { width: { mode: 'exact', size: width } };
      const { lines } = scene.add({ font, text, style: { fontSize: 16 }, constraints }).glyphs();
      scene.dispose();
      const starts = lines.map(({ textStart }) => textStart);
      assert.deepEqual(starts, after === '' ? [0] : [0, word.length + 2]);
    });
  }
}
