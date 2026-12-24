// Found by the check of wrapped lines. Inter's `)` has another form before a small letter. A line that ends after it must
// have the form it has at the end of a text. Stays on main on purpose, as Chrome 159 draws the same.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

test('a parenthesis at the end of a line has the form it has at the end of a text', async () => {
  const font = await face('inter-bitmap-16-32.font.glb', bitmap({ strikes: [16, 32] }));
  const scene = createScene();
  const [wrapped, alone] = ['(12) apples', '(12)'].map((text) => {
    const constraints = { width: { mode: 'exact', size: 50 } };
    const view = scene.add({ font, text, style: { fontSize: 16 }, constraints }).glyphs();
    return [...view.glyphIds.slice(0, 4)];
  });
  scene.dispose();
  assert.deepEqual(wrapped, alone);
});
