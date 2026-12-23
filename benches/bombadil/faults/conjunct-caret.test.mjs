// Decided for 0.3.0: a caret stop is a grapheme boundary of Unicode 17, except that Kannada and Punjabi conjuncts stay
// whole, as in Apple's text fields and in Chrome. No font here has these letters, which changes nothing about carets.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

for (const [script, text, stops] of [
  ['Kannada', 'ಕ್ಕ', [0, 3]],
  ['Punjabi', 'ਕ੍ਕ', [0, 3]],
  ['Tamil', 'க்ஷ', [0, 2, 3]],
  ['Sinhala', 'ක්\u200dෂ', [0, 3, 4]],
]) {
  test(`caret stops of a ${script} conjunct`, async () => {
    const font = await face('inter-bitmap-16-32.font.glb', bitmap({ strikes: [16, 32] }));
    const scene = createScene();
    const object = scene.add({ font, text });
    const found = [0];
    while (found.at(-1) < text.length && found.length <= text.length) {
      const from = { offset: found.at(-1), affinity: 'downstream' };
      found.push(object.move(from, 'forward', 'grapheme').position.offset);
    }
    assert.deepEqual(found, stops);
    scene.dispose();
  });
}
