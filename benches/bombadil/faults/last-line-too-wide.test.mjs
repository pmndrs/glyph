// Found by `scripts/check-lines.mts`. Where word spaces may shrink, a justified line takes a word that fits with narrower
// spaces. The last line of a paragraph takes it too, but its spaces are not made narrower, and it leaves the column.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

for (const [place, text] of [
  ['before more text', 'aa bb cc dddd'],
  ['at the end of the text', 'aa bb cc'],
  ['at the end of a paragraph', 'aa bb cc\ndd'],
]) {
  test(`a line whose spaces may shrink stays in its column ${place}`, async () => {
    const font = await face('inter-bitmap-16-32.font.glb', bitmap({ strikes: [16, 32] }));
    const scene = createScene();
    // The line is 64.84 px wide as it is.
    const width = 62.84;
    const layout = { align: 'justify', justify: { minWordSpaceRatio: 0.5 } };
    const constraints = { width: { mode: 'exact', size: width } };
    const view = scene.add({ font, text, style: { fontSize: 16 }, layout, constraints }).glyphs();
    scene.dispose();
    const [{ glyphStart, glyphCount }] = view.lines;
    const last = glyphStart + glyphCount - 1;
    const right = Math.max(...[last - 1, last].map((glyph) => view.x[glyph] + view.glyphInkWidths[glyph]));
    assert.ok(right <= width + 0.05, `the line ends at ${right.toFixed(2)}, the column at ${width}`);
  });
}
