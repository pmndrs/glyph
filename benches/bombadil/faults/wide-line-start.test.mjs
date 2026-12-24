// Found by the suite. A line that is too wide for its column and does not break keeps its start at the start edge and leaves
// the column at the other side, whatever the alignment. So do Chrome, Firefox and Safari's engine.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

for (const [direction, text] of [
  ['ltr', 'word and word'],
  ['rtl', 'السلام السلام'],
]) {
  for (const align of ['start', 'center', 'end', 'justify']) {
    test(`a too wide line starts at the start edge, ${direction}, ${align}`, async () => {
      const font = await face('amiri-bitmap-16-32.font.glb', bitmap({ strikes: [16, 32] }));
      const scene = createScene();
      const view = scene
        .add({
          font,
          text,
          style: { fontSize: 16, direction },
          layout: { wrap: 'none', align },
          constraints: { width: { mode: 'exact', size: 60 } },
        })
        .glyphs();
      scene.dispose();
      const first = view.clusters.indexOf(0);
      const [edge, start] = direction === 'ltr' ? [0, view.x[first]] : [60, view.x[first] + view.glyphAdvances[first]];
      assert.ok(Math.abs(start - edge) < 0.05, `it starts at ${start.toFixed(2)}, not at ${String(edge)}`);
    });
  }
}
