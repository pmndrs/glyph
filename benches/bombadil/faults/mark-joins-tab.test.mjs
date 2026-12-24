// Found by the browser suite. A tab is a control character, so a mark after it is a character of its own (GB4 of UAX #29).
// Laid out as a space, the tab takes the mark into its cluster, while the caret still stops between the two.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

for (const [name, text] of [
  ['inter', '\t\u0301'],
  ['noto-sans-devanagari', '\t\u093f'],
]) {
  test(`a mark after a tab has its own cluster in ${name}`, async () => {
    const font = await face(`${name}-bitmap-16-32.font.glb`, bitmap({ strikes: [16, 32] }));
    const scene = createScene();
    const { clusters } = scene.add({ font, text }).glyphs();
    scene.dispose();
    assert.deepEqual([...new Set(clusters)], [0, 1]);
  });
}
