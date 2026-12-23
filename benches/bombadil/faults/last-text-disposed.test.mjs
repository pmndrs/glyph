// Found by the Bombadil suite, Three with a render-only loop. Disposing the last text of a root and rendering in the
// same task draws the removed text once more. A page that renders on demand keeps it on screen.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap, glyph } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

for (const shaped of [true, false]) {
  test(`the last text is gone from the next frame${shaped ? ', after glyph.shape()' : ''}`, async () => {
    const font = await face('inter-bitmap-16.font.glb', bitmap({ strikes: [16] }));
    const scene = createScene();
    const text = scene.add({ font, text: 'gone' });
    scene.render();
    assert.equal(scene.drawnGlyphs(), 4);

    text.removeFromParent();
    text.dispose();
    if (shaped) glyph.shape();
    scene.render();
    assert.equal(scene.drawnGlyphs(), 0);
    scene.dispose();
  });
}
