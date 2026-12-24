// Found by `scripts/check-lines.mts`. The space after a word hangs behind it (LB7 of UAX #14, D-257), also when the word is
// wider than the line. Here it goes to the next line, which starts with a gap or holds nothing else.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

async function layout(name, text, width, options) {
  const font = await face(`${name}-bitmap-16-32.font.glb`, bitmap({ strikes: [16, 32] }));
  const scene = createScene();
  const view = scene
    .add({ font, text, layout: options, constraints: { width: { mode: 'exact', size: width } } })
    .glyphs();
  scene.dispose();
  return view;
}

for (const [text, width, expected] of [
  ['aa WWWW bb', 30, [0, 3, 4, 5, 6, 8]],
  ['a W b', 10, [0, 2, 4]],
]) {
  test(`no line of ${JSON.stringify(text)} starts with a space at ${width} px`, async () => {
    const { lineTextStarts } = await layout('inter', text, width, {});
    assert.deepEqual([...lineTextStarts], expected);
  });
}
