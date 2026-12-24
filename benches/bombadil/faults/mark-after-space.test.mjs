// Found with the Bombadil suite. A line may break between a space and a combining mark after it (UAX #14, LB10 and LB18), and
// Chromium 149, Firefox 151 and WebKit 26.5 do. Here the two are one piece, so the word after the space is broken inside.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

for (const [name, text] of [
  ['a plain word', 'aaaa bbbbbb'],
  ['a word after a mark', 'aaaa \u0301bbbbbb'],
]) {
  test(`${name} goes to the next line whole`, async () => {
    const font = await face('inter-bitmap-16-32.font.glb', bitmap({ strikes: [16, 32] }));
    const scene = createScene();
    // The word is 58.8 px wide.
    const constraints = { width: { mode: 'exact', size: 68 } };
    const { lines } = scene.add({ font, text, style: { fontSize: 16 }, constraints }).glyphs();
    scene.dispose();
    const parts = lines.map(({ textStart, textEnd }) => text.slice(textStart, textEnd));
    assert.deepEqual(parts, ['aaaa ', text.slice(5)]);
  });
}
