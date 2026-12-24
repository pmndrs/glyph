// Found with the Bombadil suite. An ideographic space (U+3000) at the end of a line hangs, as an ordinary space does: CSS
// Text 3 asks for it, and Chromium 149 and Firefox 151 do it. An em space hangs in WebKit 26.5 too. Here it takes room, and the word before it goes to the next line.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

for (const [name, space] of [
  ['an ordinary space', ' '],
  ['an ideographic space', '\u3000'],
  ['an em space', '\u2003'],
]) {
  const layoutOf = async (text, width, align) => {
    const font = await face('inter-bitmap-16-32.font.glb', bitmap({ strikes: [16, 32] }));
    const scene = createScene();
    const constraints = { width: { mode: 'exact', size: width } };
    const view = scene.add({ font, text, style: { fontSize: 16 }, layout: { align }, constraints }).glyphs();
    scene.dispose();
    return view;
  };
  test(`${name} at the end of a line hangs`, async () => {
    const { lines } = await layoutOf(`aa bb${space}`, 46, 'start');
    assert.equal(lines.length, 1, `"aa bb" is 37.6 px wide and stands on ${lines.length} lines of 46 px`);
  });
  test(`${name} at the end of a line does not move a centred word`, async () => {
    const [plain, spaced] = [await layoutOf('aa', 100, 'center'), await layoutOf(`aa${space}`, 100, 'center')];
    assert.ok(
      Math.abs(plain.x[0] - spaced.x[0]) < 0.05,
      `it starts at ${spaced.x[0]}, without the space at ${plain.x[0]}`,
    );
  });
}
