// Found by the Bombadil suite. Unicode 17 (UAX #29) puts a caret stop at each of these places. `caret()` accepts each
// one, but `move()` passes over it where the shaper joins the two sides: beside an invisible character the font has no
// glyph for, between a tab and the mark after it, and after a stray virama. Backspace then deletes both.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

for (const [name, file, text, stops] of [
  ['a mark before a letter, Inter', 'inter', '\u200fa', [0, 1, 2]],
  ['a mark between CJK letters, Inter', 'inter', '字\u200e字', [0, 1, 2, 3]],
  ['a mark between CJK letters, Noto Sans CJK', 'noto-sans-cjk-showcase', '字\u200e字', [0, 1, 2, 3]],
  ['a joiner before an emoji, Inter', 'inter', '\u200d👍', [0, 1, 3]],
  ['a joiner between a CJK letter and an emoji, Inter', 'inter', '点\u200d👍', [0, 2, 4]],
  ['a joiner between an icon and an emoji, Inter', 'inter', '\uf015\u200d👍', [0, 2, 4]],
  ['a mark after a tab, Inter', 'inter', 'a\t\u0301', [0, 1, 2, 3]],
  ['a mark after a tab, Amiri', 'amiri', '\t\u064e', [0, 1, 2]],
  ['a stray virama and joiner, Noto Sans Devanagari', 'noto-sans-devanagari', '\u094d\u200dकि', [0, 2, 4]],
]) {
  test(`caret stops around ${name}`, async () => {
    const font = await face(`${file}-bitmap-16-32.font.glb`, bitmap({ strikes: [16, 32] }));
    const scene = createScene();
    const object = scene.add({ font, text });
    for (const offset of stops) object.caret({ offset, affinity: 'downstream' });
    const found = [0];
    for (;;) {
      const from = { offset: found.at(-1), affinity: 'downstream' };
      const { offset } = object.move(from, 'forward', 'grapheme').position;
      if (offset === from.offset) break;
      found.push(offset);
    }
    assert.deepEqual(found, stops);
    scene.dispose();
  });
}
