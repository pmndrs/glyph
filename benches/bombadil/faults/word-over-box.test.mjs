// Found by `scripts/check-lines.mts`. A word that is wider than every place beside a box goes below the box, as below a CSS
// float: that is the first place that fits. Here it stays, runs over the box, and may cover the text at its other side.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

for (const [name, text, first, fontSize, width, left, right] of [
  ['a box in the middle', 'Wm', 0, 16, 60, 20, 40],
  ['a box at the start', 'Wm', 0, 16, 60, 0, 40],
  ['a box at the end', 'Wm', 0, 16, 60, 20, 60],
  // The second word does not fit beside the box either, and starts the next line.
  ['a second word', 'a Wm', 2, 16, 60, 20, 40],
  // This word was also torn, although it fits whole below the box.
  ['a second word that was torn', 'a and', 2, 16, 60, 20, 60],
  // Nothing holds this letter, and it stands at the start edge of the column.
  ['a letter wider than the column', 'W', 0, 32, 24, 4, 20],
]) {
  test(`a word that fits in no place goes below ${name}`, async () => {
    const font = await face('inter-bitmap-16-32.font.glb', bitmap({ strikes: [16, 32] }));
    const scene = createScene();
    const shape = { kind: 'rectangle', bounds: [0, 0, width, 400] };
    const box = { kind: 'rectangle', bounds: [left, 0, right, 40] };
    const view = scene
      .add({
        font,
        text,
        style: { fontSize },
        constraints: { width: { mode: 'exact', size: width } },
        flow: { regions: [{ key: 'column', shape, exclusions: [{ key: 'box', shape: box, wrapSide: 'both' }] }] },
      })
      .glyphs();
    scene.dispose();
    const glyph = view.clusters.indexOf(first);
    const line = view.lines.find(
      ({ glyphStart, glyphCount }) => glyph >= glyphStart && glyph < glyphStart + glyphCount,
    );
    assert.equal(line.textEnd, text.length, 'the word is torn');
    const top = line.baseline - line.ascent;
    assert.ok(top > 39.95, `its line stands at ${top.toFixed(2)}, and the box ends at 40`);
    assert.ok(Math.abs(view.x[glyph]) < 0.05, `it starts at ${view.x[glyph].toFixed(2)}`);
  });
}
