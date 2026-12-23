// Found by looking at pictures of the suite. A letter that is followed by a joiner and an emoji is drawn as the missing
// glyph, although a font of the stack has the letter. Without the joiner, or without the emoji, it is drawn. Neither
// check of the suite can see it: the fresh copy is wrong too, and the HarfBuzz check takes the font from the engine.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap, createFontStack } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

const strikes = bitmap({ strikes: [16, 32] });
const load = (name) => face(`${name}-bitmap-16-32.font.glb`, strikes);

for (const [letter, name] of [
  ['A', 'inter'],
  ['文', 'noto-sans-cjk-showcase'],
  ['क', 'noto-sans-devanagari'],
  ['ب', 'amiri'],
]) {
  test(`${letter} is drawn with its font before a joiner and an emoji`, async () => {
    const font = createFontStack(await load(name), await load('font-awesome-free-6.7.2'));
    const scene = createScene();
    const missing = (text) => scene.add({ font, text }).glyphs().missingGlyphCount;
    assert.equal(missing(`${letter}👍`), 0);
    assert.equal(missing(`${letter}\u200d`), 0);
    assert.equal(missing(`${letter}\u200d👍`), 0);
    scene.dispose();
  });
}
