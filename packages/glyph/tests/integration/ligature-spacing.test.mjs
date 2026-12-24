// Where a line is shaped again, at its start, at its end and before an ellipsis, a ligature is drawn with one letter
// space behind it. The line has to be measured with one too.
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
      style: { fontSize: 16, letterSpacing: 5 },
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
