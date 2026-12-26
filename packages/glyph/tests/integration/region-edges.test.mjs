// Where a region lies must not change what is laid out in it: the same text at another height is the same layout, moved.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { loadFont } from '../../dist/loader.js';
import { createThreeTestHandle } from '../support/three-handle.mjs';

const WIDTH = { width: { mode: 'exact', size: 80 } };
const rectangle = (left, top, right, bottom) => ({ kind: 'rectangle', bounds: [left, top, right, bottom] });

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
