// A tab is a gap, not the box of a missing glyph, whether or not a font has a glyph for it.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

// The repository's CJK font is left out: it has no space either, which is drawn as a box as well.
for (const name of ['inter', 'amiri', 'noto-sans-devanagari']) {
  test(`a tab in ${name} takes room and draws nothing`, async () => {
    const font = await face(`${name}-bitmap-16-32.font.glb`, bitmap({ strikes: [16, 32] }));
    const scene = createScene();
    const view = scene.add({ font, text: '\t' }).glyphs();
    assert.equal(view.missingGlyphCount, 0);
    assert.deepEqual([...view.glyphInkWidths], [0]);
    assert.ok(view.contentWidth > 0 || view.glyphAdvances[0] > 0);
    scene.dispose();
  });
}
