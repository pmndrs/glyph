// Found by `scripts/check-lines.mts`. A text that ends in a line break has an empty last line. When a line limit leaves it
// out, an ellipsis says so, but without one `overflowed` is false and `contentHeight` is a line too small.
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

test('a layout says that an empty last line is left out', async () => {
  const whole = await layout('inter', 'aa\n', 100, {});
  const visible = await layout('inter', 'aa\n', 100, { maxLines: 1 });
  const ellipsis = await layout('inter', 'aa\n', 100, { maxLines: 1, overflow: 'ellipsis' });
  assert.equal(whole.lineCount, 2);
  assert.deepEqual([ellipsis.overflowed, ellipsis.contentHeight], [true, whole.contentHeight]);
  assert.deepEqual([visible.overflowed, visible.contentHeight], [true, whole.contentHeight]);
});
