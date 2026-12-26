// The regions of a flow have a width of their own, as the tracks of a CSS grid do: lines are aligned inside them, and a
// text without an exact width is as wide as they reach. Chromium 149, Firefox 151 and WebKit 26.5 do the same with
// `grid-template-columns: 80px 80px` in a box that shrinks to fit.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { loadFont } from '../../dist/loader.js';
import { createThreeTestHandle } from '../support/three-handle.mjs';

const rectangle = (left, top, right, bottom) => ({ kind: 'rectangle', bounds: [left, top, right, bottom] });
const columns = { regions: [column('a', rectangle(0, 0, 80, 40)), column('b', rectangle(88, 0, 168, 400))] };
const triangle = {
  kind: 'polygon',
  vertices: [
    [0, 0],
    [168, 0],
    [84, 400],
  ],
};
const TEXT = 'aa bb cc dd ee ff gg';

function column(key, shape) {
  return { key, shape };
}

async function setup(t) {
  const three = await createThreeTestHandle(t);
  const url = new URL('../../../../benches/fixtures/rendering/inter-bitmap-16-32.font.glb', import.meta.url);
  const font = await loadFont({ baked: { bytes: await readFile(url) } }, bitmap({ strikes: [16, 32] }));
  t.after(() => font.dispose());
  const create = (properties) => three.createText({ font, text: TEXT, ...properties });
  const read = (node) => {
    const { x, lineTextStarts, width, contentWidth, overflowed } = node.glyphs();
    return { x: [...x], lineTextStarts: [...lineTextStarts], width, contentWidth, overflowed };
  };
  const lay = (properties) => {
    const node = create(properties);
    try {
      return read(node);
    } finally {
      node.dispose();
    }
  };
  return { create, read, lay };
}

const width = (mode, size) => ({ width: { mode, size } });

test('the lines of a flow keep to their regions whatever width the text is given', async (t) => {
  const { lay } = await setup(t);
  for (const flow of [columns, { regions: [column('a', triangle)] }])
    for (const direction of ['ltr', 'rtl'])
      for (const align of ['start', 'center', 'end', 'justify']) {
        const text = { flow, layout: { align }, style: { direction } };
        const exact = lay({ ...text, constraints: width('exact', 168) });
        assert.equal(exact.width, 168);
        assert.deepEqual(lay(text), exact, `${direction} ${align}, no width`);
        assert.deepEqual(lay({ ...text, constraints: width('at-most', 168) }), exact, `${direction} ${align}, at most`);
        assert.deepEqual(lay({ ...text, constraints: width('at-most', 500) }), exact, `${direction} ${align}, room`);
        const narrow = lay({ ...text, constraints: width('at-most', 100) });
        assert.deepEqual([narrow.x, narrow.width, narrow.overflowed], [exact.x, 100, exact.contentWidth > 100]);
      }
});

test('widthless text measures a flow from the paragraph origin to its outer edges', async (t) => {
  const { lay } = await setup(t);
  for (const [offset, extent] of [
    [-185, 185],
    [-80, 168],
    [35, 203],
  ]) {
    const flow = {
      regions: [
        column('a', rectangle(offset, 0, offset + 80, 40)),
        column('b', rectangle(offset + 88, 0, offset + 168, 400)),
      ],
    };
    for (const align of ['center', 'end', 'justify']) {
      const text = { flow, layout: { align } };
      const exact = lay({ ...text, constraints: width('exact', extent) });
      assert.equal(exact.overflowed, false);
      assert.deepEqual(lay(text), exact, `${align} flow starting at ${offset}`);
      assert.deepEqual(lay({ ...text, constraints: width('at-most', extent + 10) }), exact);
      const capped = lay({ ...text, constraints: width('at-most', 12) });
      assert.deepEqual(capped, lay({ ...text, constraints: width('exact', 12) }));
      assert.deepEqual([capped.x, capped.overflowed], [exact.x, true]);
    }
  }
});

test('a flow whose span exceeds the measurement range keeps a finite width', async (t) => {
  const { lay } = await setup(t);
  const largestCoordinate = 3.4028234663852886e38;
  const flow = { regions: [column('a', rectangle(-largestCoordinate, 0, largestCoordinate, 40))] };
  const { width: measuredWidth, overflowed } = lay({ flow, text: 'aa' });
  assert.equal(measuredWidth, largestCoordinate);
  assert.equal(overflowed, false);
});

test('a word wider than its region overflows a text without a width', async (t) => {
  const { lay } = await setup(t);
  const flow = { regions: [column('a', rectangle(0, 0, 80, 400))] };
  const wide = lay({ text: 'wwwwwwwwwwwwwwww', layout: { wrap: 'none' }, flow });
  assert.deepEqual([wide.width, wide.overflowed], [80, true]);
});

test('a text shrinks to its widest line again when its flow is taken away', async (t) => {
  const { create, read, lay } = await setup(t);
  const layout = { align: 'end' };
  const node = create({ layout, flow: columns });
  t.after(() => node.dispose());
  assert.equal(read(node).width, 168);
  node.set({ flow: undefined });
  assert.deepEqual(read(node), lay({ layout }));
  node.set({ flow: columns });
  assert.deepEqual(read(node), lay({ layout, flow: columns }));
});
