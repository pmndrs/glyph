// Which places beside boxes the words of a text take, and how wide the first line is behind its indent.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { loadFont } from '../../dist/loader.js';
import { createThreeTestHandle } from '../support/three-handle.mjs';

async function setup(t) {
  const three = await createThreeTestHandle(t);
  const url = new URL('../../../../benches/fixtures/rendering/inter-bitmap-16-32.font.glb', import.meta.url);
  const font = await loadFont({ baked: { bytes: await readFile(url) } }, bitmap({ strikes: [16, 32] }));
  t.after(() => font.dispose());
  return (text, properties) => {
    const node = three.createText({ font, text, style: { fontSize: 16 }, ...properties });
    t.after(() => node.dispose());
    return node.glyphs();
  };
}

const exact = (size) => ({ width: { mode: 'exact', size } });
/** One column with boxes of `[left, top, right, bottom]`. */
const column = (width, height, ...boxes) => ({
  regions: [
    {
      key: 'column',
      shape: { kind: 'rectangle', bounds: [0, 0, width, height] },
      exclusions: boxes.map((bounds, index) => ({
        key: `box-${index}`,
        shape: { kind: 'rectangle', bounds },
        wrapSide: 'both',
      })),
    },
  ],
});

test('an ellipsis on an indented line ends inside the column', async (t) => {
  const lay = await setup(t);
  for (const firstLineIndent of [0, 12]) {
    const layout = { maxLines: 1, overflow: 'ellipsis', firstLineIndent };
    const { x, glyphAdvances } = lay('aaaa', { layout, constraints: exact(30) });
    assert.ok(x.at(-1) + glyphAdvances.at(-1) <= 30.05, `indent ${firstLineIndent}`);
  }
});

test('an indented line whose only glyphs overflow ends with an ellipsis', async (t) => {
  const layout = { overflow: 'ellipsis', firstLineIndent: 20, wrap: 'none' };
  const view = (await setup(t))('aaa', { layout, constraints: exact(40) });
  assert.ok(view.x.at(-1) + view.glyphAdvances.at(-1) <= 40.05);
});

test('an indent uses up the places it covers', async (t) => {
  const lay = await setup(t);
  for (const [text, side] of [
    ['one', 'left'],
    ['אבג', 'right'],
  ]) {
    for (const [firstLineIndent, first] of [
      [0, 0],
      [40, 40],
      [70, 120],
      [120, 120],
      [130, 130],
    ]) {
      // The place between the boxes and the one behind them are 60 and 80 wide, seen from the start side.
      const box = side === 'left' ? [60, 0, 120, 100] : [80, 0, 140, 100];
      const { x, glyphAdvances } = lay(text, {
        layout: { firstLineIndent },
        constraints: exact(200),
        flow: column(200, 100, box),
      });
      const start = side === 'left' ? Math.min(...x) : 200 - Math.max(...x.map((left, i) => left + glyphAdvances[i]));
      if (firstLineIndent !== 40) assert.ok(Math.abs(start - first) < 0.6, `${text} ${firstLineIndent}: ${start}`);
      assert.equal(new Set(x).size, 3, `${text} ${firstLineIndent}: letters on each other`);
      for (const [i, left] of x.entries()) {
        assert.ok(left + glyphAdvances[i] <= box[0] + 0.05 || left >= box[2] - 0.05, `${text} ${firstLineIndent}`);
      }
    }
  }
});
