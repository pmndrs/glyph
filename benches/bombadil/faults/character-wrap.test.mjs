// Found by the check of wrapped lines. With `wrap: 'character'` no line ever breaks before a letter group (a grapheme of
// UAX #29) that the shaper gives more than one cluster, at any width, although the shaper calls the place safe.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

for (const [text, starts] of [
  ['कककक', [0, 1, 2, 3]],
  ['ककन्दी', [0, 1, 2]],
  ['कहिन्दीक', [0, 1, 3, 7]],
]) {
  test(`${text} breaks before every group in a column for one`, async () => {
    const font = await face('noto-sans-devanagari-bitmap-16-32.font.glb', bitmap({ strikes: [16, 32] }));
    const scene = createScene();
    const object = scene.add({
      font,
      text,
      style: { fontSize: 16 },
      layout: { wrap: 'character' },
      constraints: { width: { mode: 'exact', size: 20 } },
    });
    assert.deepEqual([...object.glyphs().lineTextStarts], starts);
    scene.dispose();
  });
}
