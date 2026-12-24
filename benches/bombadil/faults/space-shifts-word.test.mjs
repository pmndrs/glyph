// Found by `scripts/check-lines.mts`. In a right-to-left line that goes on beside a box, a left-to-right word is moved by the
// width of the space that hangs after it, and so into the box.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

test('a space at the end of the text does not move the word before it into a box', async () => {
  const font = await face('amiri-bitmap-16-32.font.glb', bitmap({ strikes: [16, 32] }));
  const scene = createScene();
  const shape = { kind: 'rectangle', bounds: [0, 0, 90, 100] };
  const exclusions = [{ key: 'box', shape: { kind: 'rectangle', bounds: [20, 0, 70, 100] }, wrapSide: 'both' }];
  // The text goes on at the left of the box, where 20 px are free.
  const [ends, hangs] = ['إل iii', 'إل iii '].map((text) => {
    const view = scene
      .add({
        font,
        text,
        style: { fontSize: 16 },
        constraints: { width: { mode: 'exact', size: 90 } },
        flow: { regions: [{ key: 'column', shape, exclusions }] },
      })
      .glyphs();
    return view.x[view.clusters.indexOf(3)] + view.glyphAdvances[view.clusters.indexOf(3)];
  });
  scene.dispose();
  assert.ok(Math.abs(ends - 20) < 0.05, `without the space it ends at ${ends.toFixed(2)}`);
  assert.ok(Math.abs(hangs - 20) < 0.05, `with the space it ends at ${hangs.toFixed(2)}, in the box from 20 to 70`);
});
