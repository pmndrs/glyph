// Found by comparing the flat engine with the retained one. Inter kerns every pair of "AVAVAV", so shaping calls every place
// in it unsafe to part, and the line leaves its column at more than twice its width. Chrome (`break-all`) and the flat
// engine break into three lines of "AV".
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

for (const wrap of ['word', 'character']) {
  test(`a word of kerned letters breaks where it leaves its column, wrap ${wrap}`, async () => {
    const font = await face('inter-bitmap-16-32.font.glb', bitmap({ strikes: [16, 32] }));
    const scene = createScene();
    const constraints = { width: { mode: 'exact', size: 50 } };
    const { lines } = scene
      .add({ font, text: 'AVAVAV', style: { fontSize: 32 }, layout: { wrap }, constraints })
      .glyphs();
    scene.dispose();
    assert.deepEqual(
      lines.map(({ textStart }) => textStart),
      [0, 2, 4],
    );
  });
}
