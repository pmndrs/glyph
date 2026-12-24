// Found by `scripts/check-lines.mts`. A line may break after a space, also when a direction mark comes next. When the
// font has no glyph for the mark, the mark joins the space's cluster, and the word after it is broken inside instead.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

for (const mark of ['\u200f', '\u200e', '\u2067']) {
  test(`a line breaks between a space and U+${mark.charCodeAt(0).toString(16).toUpperCase()}`, async () => {
    const font = await face('noto-sans-cjk-showcase-bitmap-16-32.font.glb', bitmap({ strikes: [16, 32] }));
    const scene = createScene();
    const width = { mode: 'exact', size: 60 };
    const starts = (text) => [...scene.add({ font, text, constraints: { width } }).glyphs().lineTextStarts];
    // Without the mark, to show that the word fits.
    const plain = starts('c ciWcd');
    const marked = starts(`c ${mark}ciWcd`);
    scene.dispose();
    assert.deepEqual(plain, [0, 2]);
    assert.deepEqual(marked, [0, 2]);
  });
}
