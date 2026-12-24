// The characters of the text, as Unicode divides it, are the parts of the layout. A font has no say in it: the shaper
// joins characters of its own, such as a tab and a mark, or a letter with a joiner and an emoji after it.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { bitmap, createFontStack } from '@pmndrs/glyph';

import { loadFont } from '../../dist/loader.js';
import { createThreeTestHandle } from '../support/three-handle.mjs';

async function layout(t, ...names) {
  const three = await createThreeTestHandle(t);
  const fonts = await Promise.all(
    names.map(async (name) => {
      const url = new URL(`../../../../benches/fixtures/rendering/${name}-bitmap-16-32.font.glb`, import.meta.url);
      return loadFont({ baked: { bytes: await readFile(url) } }, bitmap({ strikes: [16, 32] }));
    }),
  );
  t.after(() => fonts.forEach((font) => font.dispose()));
  const font = fonts.length > 1 ? createFontStack(...fonts) : fonts[0];
  return (text, properties) => {
    const node = three.createText({ font, text, ...properties });
    t.after(() => node.dispose());
    return node.glyphs();
  };
}

for (const [name, text] of [
  ['inter', '\t\u0301'],
  ['noto-sans-devanagari', '\t\u093f'],
]) {
  test(`a mark after a tab is a character of its own in ${name}`, async (t) => {
    const lay = await layout(t, name);
    assert.deepEqual([...new Set(lay(text).clusters)], [0, 1]);
  });
}

for (const [letter, name] of [
  ['A', 'inter'],
  ['文', 'noto-sans-cjk-showcase'],
  ['क', 'noto-sans-devanagari'],
  ['ب', 'amiri'],
]) {
  test(`${letter} is drawn with its own font before a joiner and an emoji`, async (t) => {
    const lay = await layout(t, name, 'font-awesome-free-6.7.2');
    assert.equal(lay(`${letter}\u200d👍`).missingGlyphCount, 0);
  });
}

test('a line breaks between a space and a direction mark that draws nothing', async (t) => {
  // The mark goes to the first font, which has no glyph for it; the letters come from the second.
  const lay = await layout(t, 'noto-sans-cjk-showcase', 'inter');
  const constraints = { width: { mode: 'exact', size: 60 } };
  assert.deepEqual([...lay('c ciWcd', { constraints }).lineTextStarts], [0, 2]);
  assert.deepEqual([...lay('c \u200fciWcd', { constraints }).lineTextStarts], [0, 2]);
});

test('characters stay apart when an override turns their line around', async (t) => {
  // U+202E runs Latin from right to left, so the shaper turns the text around before it shapes it.
  const inter = await layout(t, 'inter');
  assert.deepEqual([...new Set(inter('\u202ea\t\u0301b').clusters)].sort(), [0, 1, 2, 3, 4]);
  const emoji = await layout(t, 'inter', 'font-awesome-free-6.7.2');
  assert.equal(emoji('\u202eA\u200d👍').missingGlyphCount, 0);
});
