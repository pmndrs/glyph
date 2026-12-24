// Found by `scripts/check-lines.mts`. The last line of a justified paragraph is not stretched. It stands where the text
// starts, which is the right edge when the text runs from right to left, as with `align: 'start'`.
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

test('the last line of a justified right-to-left paragraph starts at the right edge', async () => {
  const text = 'السلام عليكم السلام عليكم السلام';
  const [justified, started] = await Promise.all(
    ['justify', 'start'].map((align) => layout('amiri', text, 100, { align })),
  );
  assert.equal(justified.lineCount, 3);
  assert.deepEqual([...justified.lineTextStarts], [...started.lineTextStarts]);
  const last = justified.lineGlyphStarts[2];
  assert.deepEqual([...justified.x.slice(last)], [...started.x.slice(last)]);
});
