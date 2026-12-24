// Found by `scripts/check-lines.mts`. A line may break after a space, also when a direction mark comes next. When the
// font has no glyph for the mark, the mark joins the space's cluster, and the word after it is broken inside instead.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap, createFontStack } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

test('a line breaks between a space and U+200F', async () => {
  const load = (name) => face(`${name}-bitmap-16-32.font.glb`, bitmap({ strikes: [16, 32] }));
  // The mark goes to the first font, which has no glyph for it; the letters come from the second.
  const font = createFontStack(await load('noto-sans-cjk-showcase'), await load('inter'));
  const scene = createScene();
  const width = { mode: 'exact', size: 60 };
  const starts = (text) => [...scene.add({ font, text, constraints: { width } }).glyphs().lineTextStarts];
  // Without the mark, to show that the word fits.
  const plain = starts('c ciWcd');
  const marked = starts(`c \u200fciWcd`);
  scene.dispose();
  assert.deepEqual(plain, [0, 2]);
  assert.deepEqual(marked, [0, 2]);
});
