// Found with the Bombadil suite. A line goes to the first place in its column where it fits, as beside a CSS float. Under
// a box as wide as the column the engine moves down by whole line heights instead, and never to the edge of the box.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

for (const [text, fontSize, height, box, expected] of [
  ['i\nii', 32, 200, [40, 80], 80],
  ['ii', 32, 200, [0, 10], 10],
  ['ii', 32, 200, [0, 40], 40],
  ['ii', 32, 110, [0, 70], 70],
  ['ii', 32, 120, [0, 80], 80],
  ['ii', 16, 200, [0, 50], 50],
]) {
  const [start, end] = box;
  test(`a ${fontSize} px line under a box from ${start} to ${end}, in a column ${height} high`, async () => {
    const font = await face('inter-bitmap-16-32.font.glb', bitmap({ strikes: [16, 32] }));
    const scene = createScene();
    const object = scene.add({
      font,
      text,
      style: { fontSize, lineHeight: 1.2 },
      width: 60,
      flow: {
        regions: [
          {
            key: 'column',
            shape: { kind: 'rectangle', bounds: [0, 0, 60, height] },
            exclusions: [{ key: 'box', shape: { kind: 'rectangle', bounds: [0, start, 60, end] }, wrapSide: 'both' }],
          },
        ],
      },
    });
    const { y } = object.caret({ offset: text.length - 1, affinity: 'downstream' }).rect;
    scene.dispose();
    assert.ok(Math.abs(y - expected) < 0.01, `the line starts at ${y.toFixed(2)}, not at ${expected}`);
  });
}
