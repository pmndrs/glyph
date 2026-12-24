// Found by `scripts/check-lines.mts`. A line fits between two boxes when the gap is as high as the line. With a height that
// has no exact binary form, as 1.2 times 16, the last bits decide, and the line goes below both boxes.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

const box = (key, top, bottom) => ({ key, shape: { kind: 'rectangle', bounds: [0, top, 80, bottom] } });

for (const [lineHeight, height] of [
  [1.25, 20],
  [1.2, 19.2],
]) {
  test(`a line ${height} px high stands in a gap of ${height} px`, async () => {
    const font = await face('inter-bitmap-16-32.font.glb', bitmap({ strikes: [16, 32] }));
    const scene = createScene();
    const shape = { kind: 'rectangle', bounds: [0, 0, 80, 400] };
    const exclusions = [box('a', 0, 110), box('b', 110 + height, 200)];
    const view = scene
      .add({
        font,
        text: 'a',
        style: { fontSize: 16, lineHeight },
        constraints: { width: { mode: 'exact', size: 80 } },
        flow: { regions: [{ key: 'column', shape, exclusions }] },
      })
      .glyphs();
    scene.dispose();
    const [{ baseline, ascent }] = view.lines;
    assert.ok(Math.abs(baseline - ascent - 110) < 0.05, `it stands at ${(baseline - ascent).toFixed(2)}`);
  });
}
