// Found by `scripts/check-lines.mts`. The indent of the first line is wider than the place at the left of a box. The first
// letter then stands in the box, or on the first letter of the place at the right, and its word is torn apart.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

for (const firstLineIndent of [0, 40, 70, 120]) {
  test(`no letter is in a box from 60 to 120 after an indent of ${firstLineIndent}`, async () => {
    const font = await face('inter-bitmap-16-32.font.glb', bitmap({ strikes: [16, 32] }));
    const scene = createScene();
    const shape = { kind: 'rectangle', bounds: [0, 0, 200, 100] };
    const exclusions = [{ key: 'box', shape: { kind: 'rectangle', bounds: [60, 0, 120, 100] }, wrapSide: 'both' }];
    const view = scene
      .add({
        font,
        text: 'one',
        style: { fontSize: 16 },
        layout: { firstLineIndent },
        constraints: { width: { mode: 'exact', size: 200 } },
        flow: { regions: [{ key: 'column', shape, exclusions }] },
      })
      .glyphs();
    scene.dispose();
    const lefts = [...view.x];
    assert.ok(
      lefts.every((left, glyph) => left + view.glyphAdvances[glyph] <= 60.05 || left >= 119.95),
      `the letters begin at ${lefts.map((left) => left.toFixed(1)).join(', ')}`,
    );
    assert.equal(
      new Set(lefts).size,
      3,
      `letters lie on each other at ${lefts.map((left) => left.toFixed(1)).join(', ')}`,
    );
  });
}
