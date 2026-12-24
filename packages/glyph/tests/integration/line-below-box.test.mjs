// A line goes to the first place in its column where it fits, as beside CSS floats: under a box that fills the column it
// starts at the lower edge of the box, whatever the size of the text. The expected starts are those of a float of the
// same size in Chromium 149, Firefox 151 and WebKit 26.5.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { loadFont } from '../../dist/loader.js';
import { createThreeTestHandle } from '../support/three-handle.mjs';

const WIDTH = 60;

/** One region per entry of `columns`, each with full-width boxes of `[start, end, margin]`. */
const flow = (columns, height) => ({
  regions: columns.map((boxes, column) => ({
    key: `column-${column}`,
    shape: { kind: 'rectangle', bounds: [column * 100, 0, column * 100 + WIDTH, height] },
    exclusions: boxes.map(([start, end, margin = 0], index) => ({
      key: `box-${index}`,
      shape: { kind: 'rectangle', bounds: [column * 100, start, column * 100 + WIDTH, end] },
      marginBlock: margin,
      wrapSide: 'both',
    })),
  })),
});

/** Lines are 40 high at 32 px and 20 high at 16 px. */
async function setup(t) {
  const three = await createThreeTestHandle(t);
  const url = new URL('../../../../benches/fixtures/rendering/inter-bitmap-16-32.font.glb', import.meta.url);
  const font = await loadFont({ baked: { bytes: await readFile(url) } }, bitmap({ strikes: [16, 32] }));
  t.after(() => font.dispose());
  return (text, fontSize, columns, height, layout) => {
    const node = three.createText({
      font,
      text,
      style: { fontSize, lineHeight: 1.25 },
      constraints: { width: { mode: 'exact', size: WIDTH } },
      flow: flow(columns, height),
      layout,
    });
    t.after(() => node.dispose());
    return node;
  };
}

/** Where each line starts: its column and block offset. */
const starts = (node) =>
  [...node.glyphs().lineTextStarts].map((offset) => {
    const { x, y } = node.caret({ offset, affinity: 'downstream' }).rect;
    return [Math.floor(x / 100), Math.round(y * 100) / 100];
  });

test('a line starts at the lower edge of the box above it', async (t) => {
  const lay = await setup(t);
  for (const [name, text, fontSize, columns, height, expected] of [
    ['large text', 'ii', 32, [[[0, 10]]], 200, [[0, 10]]],
    ['small text', 'ii', 16, [[[0, 10]]], 200, [[0, 10]]],
    ['a box as high as a line', 'ii', 32, [[[0, 40]]], 200, [[0, 40]]],
    ['a box higher than two lines', 'ii', 16, [[[0, 50]]], 200, [[0, 50]]],
    [
      'a line above and one below',
      'i\nii',
      32,
      [[[40, 85]]],
      200,
      [
        [0, 0],
        [0, 85],
      ],
    ], // prettier-ignore
    ['a margin', 'ii', 32, [[[5, 10, 5]]], 200, [[0, 15]]],
    [
      'two boxes that touch',
      'ii',
      32,
      [
        [
          [0, 10],
          [10, 25],
        ],
      ],
      200,
      [[0, 25]],
    ], // prettier-ignore
    [
      'two boxes, the lower one first',
      'ii',
      32,
      [
        [
          [20, 35],
          [0, 10],
        ],
      ],
      200,
      [[0, 35]],
    ], // prettier-ignore
    [
      'a gap of one line between two boxes',
      'ii',
      32,
      [
        [
          [0, 10],
          [50, 60],
        ],
      ],
      200,
      [[0, 10]],
    ], // prettier-ignore
    [
      'a gap a little smaller than a line',
      'ii',
      32,
      [
        [
          [0, 10],
          [49, 60],
        ],
      ],
      200,
      [[0, 60]],
    ], // prettier-ignore
    ['the last line of the column', 'ii', 32, [[[0, 75]]], 115, [[0, 75]]],
    ['the last line of the first of two columns', 'ii', 32, [[[0, 75]], []], 115, [[0, 75]]],
    ['no room below the box', 'ii', 32, [[[0, 76]], []], 115, [[1, 0]]],
    ['a box in each column', 'ii', 32, [[[0, 76]], [[0, 10]]], 115, [[1, 10]]], // prettier-ignore
  ]) {
    assert.deepEqual(starts(lay(text, fontSize, columns, height)), expected, name);
  }
});

test('a line follows the lower edge of a box that moves', async (t) => {
  const lay = await setup(t);
  const text = 'i\ni\ni\ni';
  const node = lay(text, 16, [[[20, 30]]], 300);
  for (const box of [
    [20, 47],
    [0, 27],
    [35, 41],
    [35, 36],
    [0, 1],
    [300, 310],
  ]) {
    // prettier-ignore
    node.flow = flow([[box]], 300);
    assert.deepEqual(starts(node), starts(lay(text, 16, [[box]], 300)), `${box}`);
  }
});

test('a box that moves the first line moves its drop cap, and the lines beside it', async (t) => {
  const lay = await setup(t);
  // The cap is as high as two lines, and its margin below reaches the third line only from the lower place.
  const layout = { dropCap: { lines: 2, align: 'baseline', marginBlock: 30 } };
  const text = 'T'.padEnd(80, ' iii');
  const node = lay(text, 16, [[[20, 40]]], 300, layout);
  for (const box of [
    [20, 40],
    [0, 20],
    [20, 40],
    [40, 60],
    [0, 20],
  ]) {
    // prettier-ignore
    const fresh = lay(text, 16, [[box]], 300, layout);
    node.flow = flow([[box]], 300);
    assert.deepEqual([...node.glyphs().lineTextStarts], [...fresh.glyphs().lineTextStarts], `${box}`);
    assert.deepEqual(starts(node), starts(fresh), `${box}`);
  }
});
