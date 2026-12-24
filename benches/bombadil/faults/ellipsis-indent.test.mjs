// Found by `scripts/check-lines.mts`. An ellipsis ends inside the column. When the line it ends is the indented first one, it
// stands outside by up to the indent.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

async function layout(name, text, width, options) {
  const font = await face(`${name}-bitmap-16-32.font.glb`, bitmap({ strikes: [16, 32] }));
  const scene = createScene();
  const view = scene
    .add({ font, text, layout: options, constraints: { width: { mode: 'exact', size: width } } })
    .glyphs();
  scene.dispose();
  return view;
}

for (const firstLineIndent of [0, 12]) {
  test(`an ellipsis after an indent of ${firstLineIndent} px ends inside the column`, async () => {
    const view = await layout('inter', 'aaaa', 30, { maxLines: 1, overflow: 'ellipsis', firstLineIndent });
    const end = view.x.at(-1) + view.glyphAdvances.at(-1);
    assert.ok(end <= 30.05, `it ends at ${end.toFixed(2)}`);
  });
}
