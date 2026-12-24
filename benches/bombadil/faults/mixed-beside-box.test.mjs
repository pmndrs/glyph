// Found by `scripts/check-lines.mts`. A right-to-left line goes on at the left of a box with a left-to-right word. Its letters
// are drawn in reverse order there, and a space at the end of the text moves them into the box by its own width.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

/** Where the letters of `ijt` begin, and where the word ends, at the left of a box from 20 to 70. */
async function word(text) {
  const font = await face('amiri-bitmap-16-32.font.glb', bitmap({ strikes: [16, 32] }));
  const scene = createScene();
  const shape = { kind: 'rectangle', bounds: [0, 0, 90, 100] };
  const exclusions = [{ key: 'box', shape: { kind: 'rectangle', bounds: [20, 0, 70, 100] }, wrapSide: 'both' }];
  const view = scene
    .add({
      font,
      text,
      style: { fontSize: 16 },
      constraints: { width: { mode: 'exact', size: 90 } },
      flow: { regions: [{ key: 'column', shape, exclusions }] },
    })
    .glyphs();
  scene.dispose();
  const letters = [3, 4, 5].map((start) => view.clusters.indexOf(start));
  return {
    lefts: letters.map((glyph) => view.x[glyph]),
    end: Math.max(...letters.map((glyph) => view.x[glyph] + view.glyphAdvances[glyph])),
  };
}

for (const text of ['إل ijt', 'إل ijt ']) {
  test(`the letters of a word beside a box stand in order in ${JSON.stringify(text)}`, async () => {
    const { lefts } = await word(text);
    assert.deepEqual(
      lefts,
      lefts.toSorted((one, other) => one - other),
    );
  });

  test(`the word ends at the box in ${JSON.stringify(text)}`, async () => {
    const { end } = await word(text);
    assert.ok(Math.abs(end - 20) < 0.05, `it ends at ${end.toFixed(2)}, and the box is from 20 to 70`);
  });
}
