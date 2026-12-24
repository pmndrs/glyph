// Found by `scripts/check-lines.mts`. The space that ends a line hangs and takes no room, but a space with a mark on it
// draws: the mark, or a dotted circle with it. The engine lets it hang as well, outside the column.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

for (const [name, text] of [
  ['noto-sans-devanagari', 'क \u093e'],
  ['inter', 'a \u0301'],
]) {
  test(`${JSON.stringify(text)} ends at the edge of its column in ${name}`, async () => {
    const font = await face(`${name}-bitmap-16-32.font.glb`, bitmap({ strikes: [16, 32] }));
    const scene = createScene();
    const width = { mode: 'exact', size: 100 };
    const view = scene.add({ font, text, layout: { align: 'end' }, constraints: { width } }).glyphs();
    const ends = Array.from(view.x, (x, index) => x + view.glyphAdvances[index]);
    scene.dispose();
    assert.ok(Math.max(...ends) <= 100.05, `it ends at ${Math.max(...ends).toFixed(2)}`);
  });
}
