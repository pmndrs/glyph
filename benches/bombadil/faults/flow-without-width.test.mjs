// Found by the browser suite. Regions have a width of their own, and lines are aligned to it. When the text has no width,
// they are aligned to the widest place of all regions, so the lines of one column are drawn over the next.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

const column = (key, bounds) => ({ key, shape: { kind: 'rectangle', bounds } });
const flow = { regions: [column('a', [0, 0, 80, 30]), column('b', [88, 0, 168, 400])] };

for (const align of ['center', 'end', 'justify']) {
  test(`a flow without a width keeps its lines in their columns, ${align}`, async () => {
    const font = await face('inter-bitmap-16-32.font.glb', bitmap({ strikes: [16, 32] }));
    const scene = createScene();
    const text = { font, text: 'aa bb cc dd ee ff', layout: { align }, flow };
    const free = scene.add(text).glyphs();
    const exact = scene.add({ ...text, constraints: { width: { mode: 'exact', size: 168 } } }).glyphs();
    scene.dispose();
    assert.deepEqual([...free.lineTextStarts], [...exact.lineTextStarts]);
    assert.deepEqual([...free.x], [...exact.x]);
  });
}
