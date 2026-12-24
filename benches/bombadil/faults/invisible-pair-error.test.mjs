// Two characters in a row that draw nothing must not make an edit of the wrapping fail: the text is not drawn then.
import assert from 'node:assert/strict';
import test, { after } from 'node:test';

import { createFontStack, bitmap } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

const format = bitmap({ strikes: [16, 32] });
const font = createFontStack(
  await face('noto-sans-cjk-showcase-bitmap-16-32.font.glb', format),
  await face('amiri-bitmap-16-32.font.glb', format),
);
const scene = createScene();
after(() => scene.dispose());

const LAM = '\u0644';
const CASES = {
  'direction controls after an Arabic letter': ` c${LAM}\u2067\u2069`,
  'the same without the controls': ` c${LAM}`,
};
for (const [name, text] of Object.entries(CASES)) {
  test(`a new way to wrap is drawn: ${name}`, () => {
    const constraints = { width: { mode: 'exact', size: 10 } };
    const edited = scene.add({ font, text, constraints, layout: { wrap: 'word' } });
    scene.render();
    edited.set({ layout: { wrap: 'character' } });
    assert.doesNotThrow(() => scene.render());
    const fresh = scene.add({ font, text, constraints, layout: { wrap: 'character' } });
    scene.render();
    assert.deepEqual([...edited.glyphs().x], [...fresh.glyphs().x]);
    edited.dispose();
    fresh.dispose();
  });
}
