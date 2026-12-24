// Found by the check of wrapped lines. A line with right-to-left letters, or of a right-to-left paragraph, does not break at a
// space when the shaper calls the word after it unsafe to part from it, so the line leaves its column. Any other line does.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

for (const [name, text, width, direction, starts] of [
  ['amiri', 'ية كت', 30, 'rtl', [0, 3]],
  ['amiri', 'ية كت', 30, 'ltr', [0, 3]],
  ['inter', ' a%) b', 30, 'ltr', [0, 1, 2, 5]],
  ['inter', ' a%) b', 30, 'rtl', [0, 1, 2, 5]],
]) {
  test(`${JSON.stringify(text)} breaks at its space, ${direction}`, async () => {
    const font = await face(`${name}-bitmap-16-32.font.glb`, bitmap({ strikes: [16, 32] }));
    const scene = createScene();
    const style = { fontSize: 16, direction };
    const view = scene.add({ font, text, style, constraints: { width: { mode: 'exact', size: width } } }).glyphs();
    assert.deepEqual([...view.lineTextStarts], starts);
    scene.dispose();
  });
}
