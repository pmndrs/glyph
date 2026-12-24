// Found by `scripts/check-lines.mts`. Two reasons why a word that is too wide is not broken where it is full:
// - Inter gives a sign another form or height beside a capital or a digit. The line then does not end between the two.
// - A letter 32 letters away changes how far a line goes, though nothing on the line depends on it.
// Chromium, Firefox and WebKit give the lines below.
import { deepStrictEqual } from 'node:assert/strict';
import { test } from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

for (const [text, width, wrap, expected] of [
  ['+T', 17, 'word', ['+', 'T']],
  ['A–v', 16, 'word', ['A', '–', 'v']],
  [':7', 13, 'word', [':', '7']],
  ['xo4+v', 24, 'character', ['xo', '4+', 'v']],
  [`AVAVAVA)-${'xo'.repeat(30)}`, 25, 'word', ['AV', 'AV', 'AV', 'A)-', ...Array.from({ length: 30 }, () => 'xo')]],
]) {
  test(`${JSON.stringify(text)} fills its lines at ${width} px, wrap ${wrap}`, async () => {
    const font = await face('inter-bitmap-16-32.font.glb', bitmap({ strikes: [16, 32] }));
    const scene = createScene();
    const constraints = { width: { mode: 'exact', size: width } };
    const { lineTextStarts, lineTextEnds } = scene
      .add({ font, text, style: { fontSize: 16 }, layout: { wrap }, constraints })
      .glyphs();
    const lines = [...lineTextStarts].map((start, line) => text.slice(start, lineTextEnds[line]));
    scene.dispose();
    deepStrictEqual(lines, expected);
  });
}
