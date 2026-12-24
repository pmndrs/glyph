// Found by `scripts/check-edits.mts`. The first glyph of a text names its character. With characters that draw nothing
// before it, a new text names the first of those and an edited one the letter. Picture, caret and selection are equal.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

for (const [name, invisible] of [
  ['a direction control', '\u2069'],
  ['a joiner', '\u200d'],
  ['a variation sign', '\ufe0f'],
]) {
  test(`"、" typed after ${name} is the same character as in a new text`, async () => {
    const font = await face('noto-sans-cjk-showcase-bitmap-16-32.font.glb', bitmap({ strikes: [16, 32] }));
    const scene = createScene();
    const constraints = { width: { mode: 'exact', size: 200 } };
    const edited = scene.add({ font, text: invisible, constraints });
    scene.render();
    edited.replace(1, 1, '、');
    const fresh = scene.add({ font, text: `${invisible}、`, constraints });
    scene.render();
    const clusters = [edited, fresh].map((text) => [...text.glyphs().clusters]);
    scene.dispose();
    assert.deepEqual(clusters[0], clusters[1]);
  });
}
