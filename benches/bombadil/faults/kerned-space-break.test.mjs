// Found by `scripts/check-wrapped-lines.mts`. Source Serif moves "T" closer to a space before it, so shaping calls the place
// between them unsafe to part. Word wrap breaks there all the same and shapes both sides again; character wrap does not,
// and the line leaves its column.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

for (const wrap of ['word', 'character']) {
  for (const [text, width, starts] of [
    ['e T', 15.75, [0, 2]],
    // The "T" fits on the first line, so `character` wrap takes it.
    ['rd  To', 38.5, [0, wrap === 'word' ? 4 : 5]],
  ]) {
    test(`"${text}" leaves nothing out of its column, wrap ${wrap}`, async () => {
      const font = await face('source-serif-4-bitmap-16-32.font.glb', bitmap({ strikes: [16, 32] }));
      const scene = createScene();
      const constraints = { width: { mode: 'exact', size: width } };
      const { lines } = scene.add({ font, text, style: { fontSize: 16 }, layout: { wrap }, constraints }).glyphs();
      scene.dispose();
      assert.deepEqual(
        lines.map(({ textStart }) => textStart),
        starts,
      );
    });
  }
}
