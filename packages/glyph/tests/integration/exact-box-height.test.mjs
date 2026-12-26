// A box exactly as high as its lines holds them. The caller's edge and the sum of the line heights reach the same offset
// by different roundings (12 px at 1.1 is 13.2, and 13.2 as a 32-bit float is 13.1999998), and they must still meet: for
// the last line, for the first one below, and beside or between boxes. Firefox 151 agrees on all 720 heights here.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { loadFont } from '../../dist/loader.js';
import { createThreeTestHandle } from '../support/three-handle.mjs';

const LINE_HEIGHTS = [1, 1.1, 1.15, 1.2, 1.25, 1.3, 1.35, 1.4, 1.45, 1.5, 1.6, 1.75];
const FONT_SIZES = [12, 13, 14, 15, 16, 17, 18, 20, 24, 32];
const LINE_COUNTS = [1, 2, 3, 4, 5, 8];
const LAYOUT_UNIT = 1 / 65_536;
const WIDTH = { width: { mode: 'exact', size: 80 } };

const lines = (count) => Array(count).fill('a').join('\n');
const rectangle = (left, top, right, bottom) => ({ kind: 'rectangle', bounds: [left, top, right, bottom] });
const polygon = (left, top, right, bottom) => ({
  kind: 'polygon',
  vertices: [
    [left, top],
    [right, top],
    [right, bottom],
    [left, bottom],
  ],
});
const flow = (...regions) => ({
  regions: regions.map(([shape, ...boxes], region) => ({
    key: `region-${region}`,
    shape,
    exclusions: boxes.map((box, index) => ({ key: `box-${index}`, shape: box })),
  })),
});

async function setup(t) {
  const three = await createThreeTestHandle(t);
  const url = new URL('../../../../benches/fixtures/rendering/inter-bitmap-16-32.font.glb', import.meta.url);
  const font = await loadFont({ baked: { bytes: await readFile(url) } }, bitmap({ strikes: [16, 32] }));
  t.after(() => font.dispose());
  const read = (node) => {
    const { lineCount, x, y, overflowed, contentHeight } = node.glyphs();
    return { lineCount, x: [...x], y: [...y], overflowed, contentHeight };
  };
  return {
    read,
    create: (properties) => three.createText({ font, constraints: WIDTH, ...properties }),
    lay(properties) {
      const node = three.createText({ font, constraints: WIDTH, ...properties });
      try {
        return read(node);
      } finally {
        node.dispose();
      }
    },
  };
}

/** The combinations of the table for which `holds` is false, as `size x line height x lines`. */
function failures(holds) {
  const failed = [];
  for (const lineHeight of LINE_HEIGHTS)
    for (const fontSize of FONT_SIZES)
      for (const count of LINE_COUNTS)
        if (!holds({ fontSize, lineHeight }, count, count * fontSize * lineHeight))
          failed.push(`${fontSize} x ${lineHeight} x ${count}`);
  return failed;
}

const exactly = (size) => ({ ...WIDTH, height: { mode: 'exact', size } });

test('a box exactly as high as its lines holds all of them and has not overflowed', async (t) => {
  const { lay } = await setup(t);
  for (const overflow of ['visible', 'clip', 'ellipsis'])
    assert.deepEqual(
      failures((style, count, height) => {
        const text = { text: lines(count), style, layout: { overflow } };
        const exact = lay({ ...text, constraints: exactly(height) });
        const roomy = lay({ ...text, constraints: exactly(height + 0.5) });
        return exact.lineCount === count && !exact.overflowed && `${exact.x}` === `${roomy.x}`;
      }),
      [],
      overflow,
    );
});

test('a box one layout unit lower than its lines does not hold the last one', async (t) => {
  const { lay } = await setup(t);
  assert.deepEqual(
    // From 32 px on, the 32-bit inputs no longer tell one layout unit from their own rounding.
    failures((style, count, height) => {
      if (height >= 32) return true;
      const text = { text: lines(count), style, layout: { overflow: 'clip' } };
      const low = lay({ ...text, constraints: exactly(height - LAYOUT_UNIT) });
      return low.lineCount === count - 1 && low.overflowed;
    }),
    [],
  );
});

test('a line that would start at the foot of the box is outside it', async (t) => {
  const { lay } = await setup(t);
  assert.deepEqual(
    failures(
      (style, count, height) =>
        lay({ text: lines(count + 2), style, constraints: exactly(height) }).lineCount === count,
    ),
    [],
  );
});

test('a column exactly as high as its lines fills before the next one starts', async (t) => {
  const { lay } = await setup(t);
  for (const shape of [rectangle, polygon])
    assert.deepEqual(
      failures((style, count, height) => {
        const columns = flow([shape(0, 0, 80, height)], [shape(100, 0, 180, height)]);
        const { x } = lay({ text: lines(count + 1), style, layout: { overflow: 'clip' }, flow: columns });
        return x.length === count + 1 && x[count - 1] < 80 && x[count] >= 100;
      }),
      [],
      shape.name,
    );
});

test('lines fill a gap of exactly their height, and stand clear of a box that ends where they start', async (t) => {
  const { lay } = await setup(t);
  for (const top of [10, 33.3, 500.7])
    assert.deepEqual(
      failures((style, count, height) => {
        const gap = [rectangle(0, 0, 80, top), rectangle(0, top + height, 80, top + height + 90)];
        const { y } = lay({ text: lines(count), style, flow: flow([rectangle(0, 0, 80, 2_000), ...gap]) });
        const free = lay({ text: lines(count), style }).y;
        return y.every((block, index) => Math.abs(block - free[index] - top) < 0.01);
      }),
      [],
      `gap at ${top}`,
    );
  for (const shape of [rectangle, polygon])
    assert.deepEqual(
      failures((style, count, height) => {
        const beside = flow([rectangle(0, 0, 80, 2_000), shape(0, 0, 40, height)]);
        const { x } = lay({ text: lines(count + 1), style, flow: beside });
        return x[count - 1] >= 40 && x[count] < 40;
      }),
      [],
      `${shape.name} beside the lines`,
    );
});

test('an edit or a style change that makes the box exact lays out as fresh text does', async (t) => {
  const { create, lay, read } = await setup(t);
  assert.deepEqual(
    failures((style, count, height) => {
      const target = { text: lines(count), style, layout: { overflow: 'ellipsis' }, constraints: exactly(height) };
      const fresh = JSON.stringify(lay(target));
      const edited = create({ ...target, text: `${lines(count)}\na` });
      const restyled = create({ ...target, style: { ...style, lineHeight: style.lineHeight * 1.3 } });
      try {
        read(edited);
        read(restyled);
        edited.set({ text: target.text });
        restyled.set({ style });
        return JSON.stringify(read(edited)) === fresh && JSON.stringify(read(restyled)) === fresh;
      } finally {
        edited.dispose();
        restyled.dispose();
      }
    }),
    [],
  );
});
