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

const polygon = (...vertices) => ({ kind: 'polygon', vertices });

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

/** Each line's text, and its top rounded to whole pixels. */
const placed = (node, text) =>
  [...node.glyphs().lines].map((line) => [
    text.slice(line.textStart, line.textEnd).trimEnd(),
    Math.round(line.baseline - line.ascent),
  ]);

const boxed = (width, height, ...boxes) => ({
  key: 'column',
  shape: { kind: 'rectangle', bounds: [0, 0, width, height] },
  exclusions: boxes.map((bounds, index) => ({
    key: `box-${index}`,
    shape: { kind: 'rectangle', bounds },
    wrapSide: 'both',
  })),
});

test('a word that only spills over the foot below a shape splits beside it, and no text is lost', async (t) => {
  const lay = await setup(t);
  const text =
    'A text about typography beside a photo, with incomprehensibilities in it, and many more words that all have room beside that photo.';
  const column = (gap) => boxed(220, 300, [120, 0, 220, 300 - gap]);
  const whole = placed(lay(text, 16, column(0), 300, { wrap: 'word' }, 220), text);
  for (const overflow of ['visible', 'clip']) {
    const node = lay(text, 16, column(10), 300, { wrap: 'word', overflow }, 220);
    assert.deepEqual(placed(node, text), whole, overflow);
    assert.equal(node.measure().overflowed, false, overflow);
  }
});

test('the rest of a word too long for the column goes on beside the shape', async (t) => {
  const lay = await setup(t);
  const text = 'WWWWWWWW and';
  const lines = placed(lay(text, 16, boxed(100, 600, [0, 0, 60, 300]), 600, { wrap: 'word' }, 100), text);
  assert.deepEqual(
    lines.map(([, top]) => top),
    lines.map((_, index) => index * 20),
  );
  assert.equal(lines.map(([line]) => line).join(''), 'WWWWWWWWand');
});

test('an edit that joins two words lays out the line after them as the rest of one', async (t) => {
  const lay = await setup(t);
  const region = boxed(60, 400, [0, 20, 40, 100]);
  for (const [from, to] of [
    ['iiiiiiiiiii Wmii flows', 'iiiiiiiiiiiiWmii flows'],
    ['iiiiiiiiiiiiWmii flows', 'iiiiiiiiiii Wmii flows'],
  ]) {
    const node = lay(from, 16, region, 400, { wrap: 'word' });
    node.glyphs();
    node.text = to;
    assert.deepEqual(placed(node, to), placed(lay(to, 16, region, 400, { wrap: 'word' }), to));
  }
});

test('a word split for want of room below follows a lower shape that moves', async (t) => {
  const lay = await setup(t);
  const text = 'Wmii a b c d';
  const near = [0, 100, 40, 400];
  const far = [0, 200, 40, 400];
  for (const [from, to, first] of [
    [near, far, 100],
    [far, near, 0],
  ]) {
    const node = lay(text, 16, boxed(60, 400, [0, 0, 40, 100], from), 400, { wrap: 'word' });
    node.glyphs();
    node.flow = { regions: [boxed(60, 400, [0, 0, 40, 100], to)] };
    const fresh = lay(text, 16, boxed(60, 400, [0, 0, 40, 100], to), 400, { wrap: 'word' });
    assert.equal(placed(fresh, text)[0][1], first);
    assert.deepEqual(placed(node, text), placed(fresh, text));
  }
});

test('a search in vain does not hide the room a later word has below a one-sided shape', async (t) => {
  const lay = await setup(t);
  const text = 'incomprehensibilities typography';
  const region = boxed(200, 600, [0, 140, 70, 300], [0, 45, 10, 140], [0, 0, 10, 24], [50, 0, 60, 600]);
  region.exclusions[3].wrapSide = 'inline-start';
  const lines = placed(lay(text, 16, region, 600, { wrap: 'word' }, 200), text);
  assert.deepEqual(lines.at(-1), ['typography', 140]);
});

test('a line too high for the place it is tried at goes on from there, whatever word was refused beside it', async (t) => {
  const lay = await setup(t);
  const region = boxed(200, 100, [0, 0, 200, 62], [30, 50, 62, 66], [105, 84, 200, 130]);
  region.exclusions[1].shape = {
    kind: 'polygon',
    vertices: [
      [30, 50],
      [62, 50],
      [62, 66],
      [40, 66],
      [40, 140],
      [30, 140],
    ],
  };
  const content = 'flowers I and more words';
  const text = { text: content, spans: [{ start: 8, end: 9, style: { fontSize: 32 } }] };
  const lines = placed(lay(text, 16, region, 100, { wrap: 'word', overflow: 'clip' }, 200), content);
  assert.deepEqual(lines, [['flowers', 66]]);
});

test('beside a slope a word goes to the first place that holds it, and follows the slope when it moves', async (t) => {
  const lay = await setup(t);
  const text = 'Typography flows around shapes and keeps going down the page';
  const layout = { wrap: 'word' };
  const word = lay('Typography', 16, boxed(200, 600), 600, layout, 200).measure().contentWidth;
  // Each side leaves `room(y)` at `y`, and more below.
  const triangle = (y) => ({
    ...boxed(200, 600, [0, 0, 1, 1]),
    exclusions: [{ key: 'slope', wrapSide: 'both', shape: polygon([10, y], [200, y], [200, y + 300]) }],
  });
  const cone = (y) => ({
    key: 'cone',
    shape: polygon([90, y], [110, y], [200, y + 300], [200, 600], [0, 600], [0, y + 300]),
  });
  const slopes = [
    [triangle, ((word - 10) / 190) * 300],
    [cone, ((word - 20) / 180) * 300],
  ];
  for (const [slope, top] of slopes) {
    const node = lay(text, 16, slope(0), 600, layout, 200);
    const [first, start] = placed(node, text)[0];
    assert.equal(first, 'Typography');
    assert.ok(Math.abs(start - top) <= 0.5, `${start}, not ${top}`);
    const indented = lay(text, 16, slope(0), 600, { ...layout, firstLineIndent: 1 }, 200);
    const lower = placed(indented, text)[0][1] - start;
    assert.ok(lower >= 1 && lower <= 3, `an indent of 1 needs less than 2 more, not ${lower}`);
    for (const y of [40, 90, 3, 0]) {
      node.flow = { regions: [slope(y)] };
      assert.deepEqual(placed(node, text), placed(lay(text, 16, slope(y), 600, layout, 200), text), `${y}`);
    }
  }
});

test('a word goes down a slope as far as the last line above the foot', async (t) => {
  const lay = await setup(t);
  const text = 'Typography';
  // The word has room from 127 on. Steps of a line come to 120 and 140, and the last line starts at 130.
  const slope = polygon([10, 0], [200, 0], [200, 300]);
  const region = { ...boxed(200, 150), exclusions: [{ key: 'slope', wrapSide: 'both', shape: slope }] };
  assert.deepEqual(placed(lay(text, 16, region, 150, { wrap: 'word' }, 200), text), [[text, 127]]);
});
