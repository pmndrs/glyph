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
  return (text, fontSize, columns, height, layout, width = WIDTH) => {
    const node = three.createText({
      font,
      text,
      style: { fontSize, lineHeight: 1.25 },
      constraints: { width: { mode: 'exact', size: width } },
      flow: Array.isArray(columns) ? flow(columns, height) : { regions: [columns] },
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

function exclusionRegion(width, height, exclusion) {
  return {
    key: 'column',
    shape: { kind: 'rectangle', bounds: [0, 0, width, height] },
    exclusions: [{ key: 'shape', shape: exclusion, wrapSide: 'both' }],
  };
}

function wordLine(view, offset) {
  const glyph = view.clusters.indexOf(offset);
  assert.notEqual(glyph, -1);
  const line = view.lines.find(({ glyphStart, glyphCount }) => glyph >= glyphStart && glyph < glyphStart + glyphCount);
  assert.ok(line);
  return { end: line.textEnd, top: line.baseline - line.ascent, x: view.x[glyph] };
}

test('word wrap keeps a whole word for the first band where it fits beside or below a shape', async (t) => {
  const lay = await setup(t);
  const box = (left, right) => ({ kind: 'rectangle', bounds: [left, 0, right, 40] });
  const slope = {
    kind: 'polygon',
    vertices: [
      [0, 0],
      [48, 0],
      [54, 40],
      [0, 40],
    ],
  };
  for (const [text, offset, exclusion] of [
    ['Wm', 0, box(20, 40)],
    ['Wm', 0, box(0, 40)],
    ['Wm', 0, box(20, 60)],
    ['a Wm', 2, box(20, 40)],
    ['a and', 2, box(20, 60)],
    ['Wm', 0, slope],
    ['W', 0, slope],
  ]) {
    const region = exclusionRegion(60, 400, exclusion);
    const node = lay(text, 16, region, 400, { wrap: 'word' });
    const view = node.glyphs();
    const { end, top, x } = wordLine(view, offset);
    assert.equal(end, text.length, `${text} must stay whole`);
    assert.ok(Math.abs(top - 40) < 0.05, `${text} line starts at ${top} instead of the exclusion edge at 40`);
    assert.ok(Math.abs(x) < 0.05, `${text} starts at ${x}`);
    assert.equal(view.overflowed, false);
    if (offset !== 0) assert.equal(wordLine(view, 0).top, 0);

    node.text = 'i';
    node.text = text;
    assert.deepEqual(wordLine(node.glyphs(), offset), { end, top, x });
    node.flow = { regions: [exclusionRegion(60, 400, box(0, 10))] };
    assert.equal(wordLine(node.glyphs(), offset).top, 0);
    node.flow = { regions: [region] };
    assert.deepEqual(wordLine(node.glyphs(), offset), { end, top, x });
  }
});

test('a shape keeps the existing wrap fallback when no band below can hold the word', async (t) => {
  const lay = await setup(t);
  const box = { kind: 'rectangle', bounds: [0, 0, 40, 40] };
  const clipped = lay('Wm', 16, exclusionRegion(60, 20, box), 20, { wrap: 'word', overflow: 'clip' }).glyphs();
  assert.equal(wordLine(clipped, 0).top, 0);
  assert.equal(wordLine(clipped, 0).end, 1);
  assert.equal(clipped.overflowed, true);

  const narrow = exclusionRegion(24, 400, { kind: 'rectangle', bounds: [4, 0, 20, 40] });
  const oversized = lay('W', 32, narrow, 400, { wrap: 'word' }, 24).glyphs();
  assert.equal(wordLine(oversized, 0).top, 0);
  assert.equal(wordLine(oversized, 0).end, 1);
  assert.equal(oversized.overflowed, true);

  const noFit = exclusionRegion(24, 400, { kind: 'rectangle', bounds: [0, 0, 5, 40] });
  const split = lay('WWm', 16, noFit, 400, { wrap: 'word' }, 24).glyphs();
  assert.equal(wordLine(split, 0).top, 0);
  assert.equal(wordLine(split, 0).end, 1);
  assert.equal(split.overflowed, false);

  const character = lay('Wm', 16, exclusionRegion(60, 400, box), 400, { wrap: 'character' }).glyphs();
  assert.equal(wordLine(character, 0).top, 0);
  assert.equal(wordLine(character, 0).end, 1);
});
