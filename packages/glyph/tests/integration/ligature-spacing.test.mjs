// A ligature is one glyph with one letter space behind it, as Chromium, Firefox and WebKit draw one that a page asks for:
// inside a line, and where a line is shaped again, at its start, at its end and before an ellipsis.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { loadFont } from '../../dist/loader.js';
import { createThreeTestHandle } from '../support/three-handle.mjs';

async function layout(t) {
  const three = await createThreeTestHandle(t);
  const url = new URL('../../../../benches/fixtures/rendering/source-serif-4-bitmap-16-32.font.glb', import.meta.url);
  const font = await loadFont({ baked: { bytes: await readFile(url) } }, bitmap({ strikes: [16, 32] }));
  t.after(() => font.dispose());
  return (text, width, properties) => {
    const constraints = { width: { mode: 'exact', size: width } };
    const node = three.createText({
      font,
      text,
      constraints,
      style: { fontSize: 16, ligatures: 'normal', letterSpacing: 5 },
      ...properties,
    });
    t.after(() => node.dispose());
    return node.glyphs();
  };
}

test('a ligature before an ellipsis is measured with one letter space', async (t) => {
  // "o", "fi" and the ellipsis with the letter spaces between them are 41.6 px wide.
  const lay = await layout(t);
  const view = lay('ofiofiofi', 43, { layout: { wrap: 'none', overflow: 'ellipsis' } });
  const ligature = lay('fi', 43).glyphIds[0];
  assert.deepEqual([view.glyphIds.length, view.glyphIds[1]], [3, ligature]);
});

test('a ligature at the start of a line that is shaped again is measured with one letter space', async (t) => {
  // The T is kerned with the space before it and with the ligature behind it.
  const view = (await layout(t))('e Tfi', 45, { layout: { align: 'end' } });
  assert.deepEqual([...view.lineTextStarts], [0, 2]);
  const last = view.x.length - 1;
  assert.ok(Math.abs(view.x[last] + view.glyphAdvances[last] + 5 - 45) < 0.1);
});

test('a ligature has one letter space behind it wherever it stands', async (t) => {
  const lay = await layout(t);
  const spaced = (text, width, letterSpacing) =>
    lay(text, width, { style: { fontSize: 16, ligatures: 'normal', letterSpacing } });
  const gap = (view) => view.x[2] - view.x[1] - view.glyphAdvances[1];
  // "T", "ff" and "o".
  assert.ok(Math.abs(gap(spaced('Tffo', 100, 5)) - 5) < 0.01);
  // The first line ends behind the ligature, and is as wide as the ligature at the end of the text.
  const [broken, alone] = [spaced('Tffo', 32, 5), spaced('Tff', 100, 5)];
  assert.deepEqual([...broken.lineTextStarts], [0, 3]);
  assert.ok(Math.abs(broken.lineAdvances[0] - alone.lineAdvances[0]) < 0.01);
});

test('a ligature keeps one letter space when the spacing changes', async (t) => {
  const three = await createThreeTestHandle(t);
  const url = new URL('../../../../benches/fixtures/rendering/source-serif-4-bitmap-16-32.font.glb', import.meta.url);
  const font = await loadFont({ baked: { bytes: await readFile(url) } }, bitmap({ strikes: [16, 32] }));
  t.after(() => font.dispose());
  const node = three.createText({
    font,
    text: 'Tffo Tffo',
    style: { fontSize: 16, ligatures: 'normal', letterSpacing: 1 },
  });
  t.after(() => node.dispose());
  const width = node.glyphs().lineAdvances[0];
  node.style = { fontSize: 16, ligatures: 'normal', letterSpacing: 4 };
  // Seven glyphs, and so seven letter spaces, each 3 px wider.
  assert.ok(Math.abs(node.glyphs().lineAdvances[0] - width - 21) < 0.01);
});

test('justified text grows between glyphs, once behind a ligature and not at an invisible character', async (t) => {
  const lay = await layout(t);
  const style = { fontSize: 16, ligatures: 'normal' };
  const justify = { maxWordSpaceRatio: 1, letterSpaceExpansion: 2 };
  for (const text of ['ab ffi cd', 'ab cd ffi', 'ab c\u200bd fg', 'ab cd fg']) {
    const natural = lay(text, 200, { style });
    const inked = [...natural.glyphAdvances].flatMap((advance, index) => (advance > 0 ? [index] : []));
    const room = 1.5 * (inked.length - 1);
    const grown = lay(text, natural.lineAdvances[0] + room, {
      style,
      layout: { wrap: 'word', align: 'justify', lastLine: 'justify', justify },
    });
    const moved = inked.map((index) => grown.x[index] - natural.x[index]);
    for (const [index, shift] of moved.entries()) {
      assert.ok(Math.abs(shift - 1.5 * index) < 0.05, `${JSON.stringify(text)}: glyph ${index} moved ${shift}`);
    }
  }
});
