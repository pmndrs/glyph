// Where a region lies must not change what is laid out in it: the same text at another height is the same layout, moved.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { loadFont } from '../../dist/loader.js';
import { createThreeTestHandle } from '../support/three-handle.mjs';

const WIDTH = { width: { mode: 'exact', size: 80 } };
const rectangle = (left, top, right, bottom) => ({ kind: 'rectangle', bounds: [left, top, right, bottom] });
const polygon = (...vertices) => ({ kind: 'polygon', vertices });
const column = rectangle(0, 0, 80, 300);
const slopedExclusion = polygon([-60, 4], [140, 4], [40, 68]);

async function setup(t) {
  const three = await createThreeTestHandle(t);
  const url = new URL('../../../../benches/fixtures/rendering/inter-bitmap-16-32.font.glb', import.meta.url);
  const font = await loadFont({ baked: { bytes: await readFile(url) } }, bitmap({ strikes: [16, 32] }));
  t.after(() => font.dispose());
  return (text, shape, boxes, read, options) => {
    const exclusions = boxes.map((box, index) => ({ key: `box-${index}`, shape: box }));
    const node = three.createText({
      font,
      text,
      constraints: WIDTH,
      flow: { regions: [{ key: 'region', shape, exclusions }] },
      ...options,
      style: { fontSize: 16, lineHeight: 1, ...options?.style },
    });
    try {
      return read(node);
    } finally {
      node.dispose();
    }
  };
}

test('a text above the origin is read as it is below it', async (t) => {
  const lay = await setup(t);
  const layout = { dropCap: { lines: 2 } };
  // Powers of two, so that every sum here is exact.
  const down = 256;
  for (const [name, text, top, bottom, options] of [
    ['a first baseline just above 0', 'a', -20, 200],
    ['a first baseline just below 0', 'a', -13, 200],
    ['every line above 0', 'a\na\na', -64, 0],
    ['lines on both sides of 0', 'a\na\na', -24, 200],
    ['a drop cap', 'Tabcd efg hij', -80, 200, { layout }],
  ]) {
    const read = (offset) =>
      lay(
        text,
        rectangle(0, top + offset, 80, bottom + offset),
        [],
        (node) => {
          const glyphs = node.glyphs();
          const { firstBaseline, lineCount, overflowed, width } = node.measure();
          const caret = node.caret({ offset: 0, affinity: 'downstream' }).rect;
          return {
            measured: [firstBaseline - offset, lineCount, overflowed, width],
            x: [...glyphs.x],
            y: [...glyphs.y].map((y) => y - offset),
            caret: [caret.x, caret.y - offset, caret.height],
          };
        },
        options,
      );
    assert.deepEqual(read(0), read(down), name);
  }
});

test('a line that does not fit is tried again where the shape changes', async (t) => {
  const lay = await setup(t);
  const box = (left, top, right, bottom) => polygon([left, top], [right, top], [right, bottom], [left, bottom]);
  const outsideExclusion = box(100, 0, 110, 4);
  const steppedRegion = polygon([0, 0], [40, 0], [40, 100], [80, 100], [80, 300], [0, 300]);
  const narrowExclusion = polygon([-30, 4], [70, 4], [20, 68]);
  // One narrow glyph isolates the search through bands with no room from whole-word wrapping.
  for (const [name, shape, boxes, expected] of [
    ['a gap between two boxes', column, [box(0, 0, 80, 9), box(0, 25, 80, 85)], 9],
    ['a gap between two boxes, the lower one first', column, [box(0, 25, 80, 85), box(0, 0, 80, 9)], 9],
    ['a gap too low for the line', column, [box(0, 0, 80, 9), box(0, 24, 80, 85)], 85],
    ['a box lower than several lines', column, [box(0, 0, 80, 85)], 85],
    ['a rectangle, then a polygon', column, [rectangle(0, 0, 80, 9), box(0, 9, 80, 30)], 30],
    ['a step that leaves room', column, [polygon([0, 0], [80, 0], [80, 5], [40, 5], [40, 9], [0, 9])], 5],
    ['a contour that ends in a point', column, [polygon([-90, 0], [170, 0], [40, 9])], 9],
    // The sloped bottom does not clear the band at its upper vertices.
    ['a contour with a slope to its end', column, [polygon([0, 0], [80, 0], [80, 5], [40, 9], [0, 5])], 9],
    // A top edge takes room away. A stop there would move every later step down.
    ['a triangle that starts beside the line', column, [slopedExclusion], 48],
    ['a disjoint exclusion before the triangle', column, [outsideExclusion, slopedExclusion], 48],
    ['a disjoint exclusion after the triangle', column, [slopedExclusion, outsideExclusion], 48],
    ['an exclusion touching the region', column, [slopedExclusion, box(80, 0, 110, 4)], 48],
    ['a triangle in the narrow part of a polygon region', steppedRegion, [narrowExclusion], 48],
    [
      'an exclusion inside the polygon bounds but outside its band',
      steppedRegion,
      [narrowExclusion, box(60, 0, 70, 4)],
      48,
    ],
    [
      'two such triangles',
      column,
      [polygon([-60, 12], [140, 12], [40, 40]), polygon([-60, 52], [140, 52], [40, 118])],
      32,
    ],
    [
      'a region with a bend',
      polygon([0, 0], [30, 0], [30, 10], [80, 10], [80, 300], [50, 300], [50, 13], [0, 13]),
      [],
      10,
    ],
  ]) {
    const top = lay('i', shape, boxes, (node) => node.caret({ offset: 0, affinity: 'downstream' }).rect.y);
    assert.equal(top, expected, name);
  }
});

test('a whole word moves down a triangle to the first place where a side holds it', async (t) => {
  const lay = await setup(t);
  const result = lay('iiii', column, [slopedExclusion], (node) => {
    const { lines, x } = node.glyphs();
    return {
      top: node.caret({ offset: 0, affinity: 'downstream' }).rect.y,
      textRanges: lines.map(({ textStart, textEnd }) => [textStart, textEnd]),
      x: [...x],
    };
  });
  // The right side leaves 80 - 64.5 there, as wide as the word.
  assert.ok(Math.abs(result.top - 52.32) < 0.02, String(result.top));
  assert.deepEqual(result.textRanges, [[0, 4]]);
  assert.deepEqual(result.x, [0, 3.875, 7.75, 11.625]);
});
