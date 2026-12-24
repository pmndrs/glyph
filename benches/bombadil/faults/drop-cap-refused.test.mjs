// Found by `scripts/check-edits.mts`. A drop cap in a text that begins with a direction mark: the first font lacks the
// mark, and the engine refuses the text.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap, createFontStack } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

const load = (name) => face(`${name}-bitmap-16-32.font.glb`, bitmap({ strikes: [16, 32] }));
for (const [name, mark] of [
  ['nothing', ''],
  ['a right-to-left mark', '\u200f'],
  ['a right-to-left isolate', '\u2067'],
]) {
  test(`a drop cap behind ${name} is drawn`, async () => {
    const font = createFontStack(await load('noto-sans-cjk-showcase'), await load('inter'));
    const scene = createScene();
    const constraints = { width: { mode: 'exact', size: 128 } };
    scene.add({ font, text: `${mark}a word`, layout: { dropCap: { lines: 2 } }, constraints });
    try {
      assert.doesNotThrow(() => scene.render());
    } finally {
      scene.dispose();
    }
  });
}
