// Found by the suite. A right-to-left line that is not wrapped starts at the right edge of its column, and leaves it at the
// left, as in CSS. Here it stands at the left edge, and its first word leaves the column at the right.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

for (const width of [200, 60]) {
  test(`an unwrapped right-to-left line starts at the right edge of ${width} px`, async () => {
    const font = await face('amiri-bitmap-16-32.font.glb', bitmap({ strikes: [16, 32] }));
    const scene = createScene();
    const view = scene
      .add({
        font,
        text: 'السلام السلام',
        style: { fontSize: 16, direction: 'rtl' },
        layout: { wrap: 'none' },
        constraints: { width: { mode: 'exact', size: width } },
      })
      .glyphs();
    scene.dispose();
    const first = view.clusters.indexOf(0);
    const edge = view.x[first] + view.glyphAdvances[first];
    assert.ok(Math.abs(edge - width) < 0.05, `it starts at ${edge.toFixed(2)}`);
  });
}
