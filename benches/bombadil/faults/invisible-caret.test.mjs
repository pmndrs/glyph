// Found by the Bombadil suite. Unicode 17 (UAX #29) puts a caret stop on both sides of these characters. `caret()`
// accepts each stop, but `move()` passes over it when the font draws no glyph for the invisible character, because the
// shaper then joins it to its neighbour. The same text has other stops in another font, and Backspace deletes both.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

for (const [name, file, text, stops] of [
  ['a mark before a letter, Inter', 'inter', '\u200fa', [0, 1, 2]],
  ['a mark between CJK letters, Inter', 'inter', '字\u200e字', [0, 1, 2, 3]],
  ['a mark between CJK letters, Noto Sans CJK', 'noto-sans-cjk-showcase', '字\u200e字', [0, 1, 2, 3]],
  ['a joiner before an emoji, Inter', 'inter', '\u200d👍', [0, 1, 3]],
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
