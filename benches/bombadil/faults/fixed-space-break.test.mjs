// "(12) apples" with a thin space in Inter: the line does not break behind the space, but inside "(12)", because the
// form of the parenthesis depends on the next word. Behind U+0020 it does break there. Expected: UAX 14, class BA.
import { test } from 'node:test';
import { strictEqual } from 'node:assert/strict';

import { bitmap, createFontStack } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

const font = createFontStack(await face('inter-bitmap-16-32.font.glb', bitmap({ strikes: [16, 32] })));

for (const [name, space] of [
  ['an ordinary space', ' '],
  ['an en space', '\u2002'],
  ['a thin space', '\u2009'],
  ['a hair space', '\u200a'],
  ['a mathematical space', '\u205f'],
]) {
  test(`a line breaks behind ${name} that shaping reaches across`, () => {
    const text = `(12)${space}apples`;
    const scene = createScene();
    // Room for "(12)", the space and a part of the "a".
    const added = scene.add({
      font,
      text,
      style: { fontSize: 16 },
      constraints: { width: { mode: 'exact', size: 38 } },
    });
    scene.render();
    const { lineTextEnds } = added.glyphs();
    strictEqual(JSON.stringify(text.slice(0, lineTextEnds[0])), JSON.stringify(`(12)${space}`));
    scene.dispose();
  });
}
