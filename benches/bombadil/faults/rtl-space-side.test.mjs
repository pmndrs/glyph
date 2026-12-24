// Found by comparing the flat engine with the retained one. A space that ends a line has the direction of the paragraph (UAX 9,
// rule L1), so in one that runs right to left it hangs at the left. So has a tab: what follows it stands at its left. The engine
// does neither when all letters are Latin.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

for (const [name, text, direction] of [
  ['inter', 'aa bb', 'rtl'],
  ['inter', 'aa bb', 'ltr'],
  ['amiri', 'سل سل', 'ltr'],
  ['amiri', 'سل سل', 'rtl'],
]) {
  test(`the space that ends a line of ${JSON.stringify(text)} hangs at the end of its paragraph, ${direction}`, async () => {
    const font = await face(`${name}-bitmap-16-32.font.glb`, bitmap({ strikes: [16, 32] }));
    const scene = createScene();
    const width = { mode: 'exact', size: 30 };
    const view = scene.add({ font, text, style: { fontSize: 16, direction }, constraints: { width } }).glyphs();
    scene.dispose();
    assert.equal(view.lines[0].textEnd, 3);
    const space = view.x[view.clusters.indexOf(2)];
    const letters = [0, 1].map((cluster) => view.x[view.clusters.indexOf(cluster)]);
    const left = space < Math.min(...letters);
    assert.equal(
      left,
      direction === 'rtl',
      `the space is at ${space.toFixed(2)}, the letters at ${letters.join(', ')}`,
    );
  });
}

test('what follows a tab stands at its left in a paragraph that runs right to left', async () => {
  const font = await face('inter-bitmap-16-32.font.glb', bitmap({ strikes: [16, 32] }));
  const scene = createScene();
  const width = { mode: 'exact', size: 200 };
  const view = scene
    .add({ font, text: 'a\tb', style: { fontSize: 16, direction: 'rtl' }, constraints: { width } })
    .glyphs();
  scene.dispose();
  const [a, tab, b] = [0, 1, 2].map((cluster) => view.x[view.clusters.indexOf(cluster)]);
  assert.ok(b < tab && tab < a, `"a" is at ${a.toFixed(2)}, the tab at ${tab.toFixed(2)}, "b" at ${b.toFixed(2)}`);
});
