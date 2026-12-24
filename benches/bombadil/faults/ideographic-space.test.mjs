// Found with the Bombadil suite. An ideographic space (U+3000) is to hang at every line end, as an ordinary space does; see
// the decision spaces-hang-at-line-ends, which has the measurements in browsers. Here it takes room, and the word before
// it goes to the next line. The em space and the other wide spaces take room in all three browsers, and so they do here.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

async function layoutOf(text, width, align) {
  const font = await face('inter-bitmap-16-32.font.glb', bitmap({ strikes: [16, 32] }));
  const scene = createScene();
  const constraints = { width: { mode: 'exact', size: width } };
  const view = scene.add({ font, text, style: { fontSize: 16 }, layout: { align }, constraints }).glyphs();
  scene.dispose();
  return view;
}

// "aa bb" is 42.06 px wide in Inter at 16 px.
for (const [name, space, hangs] of [
  ['an ordinary space', ' ', true],
  ['an ideographic space', '\u3000', true],
  ['an em space', '\u2003', false],
]) {
  test(`${name} that does not fit before a wrap ${hangs ? 'hangs' : 'takes its word along'}`, async () => {
    const { lines } = await layoutOf(`aa bb${space}cccc`, 48, 'start');
    assert.equal(lines[0].textEnd, hangs ? 6 : 3, `the first line ends at ${lines[0].textEnd}`);
  });
  test(`${name} that fits before a wrap ${hangs ? 'does not move' : 'moves'} a centred line`, async () => {
    const { x } = await layoutOf(`aa bb${space}cccc`, 62, 'center');
    const expected = hangs ? (62 - 42.06) / 2 : (62 - 42.06 - 16) / 2;
    assert.ok(Math.abs(x[0] - expected) < 0.1, `it starts at ${x[0].toFixed(2)}, not at ${expected.toFixed(2)}`);
  });
}

for (const [place, after, lines] of [
  ['at the end of a text', '', 1],
  ['before a newline', '\ncc', 2],
]) {
  test(`an ideographic space that does not fit ${place} stays on its line`, async () => {
    const layout = await layoutOf(`aa bb\u3000${after}`, 48, 'start');
    assert.equal(layout.lines.length, lines, `the text stands on ${layout.lines.length} lines`);
  });
  test(`an ideographic space ${place} does not move a centred line`, async () => {
    const { x } = await layoutOf(`aa bb\u3000${after}`, 62, 'center');
    assert.ok(Math.abs(x[0] - (62 - 42.06) / 2) < 0.1, `it starts at ${x[0].toFixed(2)}, not at 9.97`);
  });
}
