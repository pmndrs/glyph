// Found with the Bombadil suite. At the end of a wrapped line an ideographic space (U+3000) hangs, as an ordinary space does,
// with `white-space: pre-wrap` in Chromium 149 and Firefox 151, and not in WebKit 26.5. Here it takes room, and the word before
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

test('an ideographic space that does not fit at the end of a text stays on its line', async () => {
  const { lines } = await layoutOf('aa bb\u3000', 48, 'start');
  assert.equal(lines.length, 1, `the text stands on ${lines.length} lines`);
});
