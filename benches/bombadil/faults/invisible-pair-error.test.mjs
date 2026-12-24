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
const TEXTS = { 'two direction controls': ` c${LAM}\u2067\u2069`, 'no controls': ` c${LAM}` };
for (const [name, text] of Object.entries(TEXTS)) {
  // Both controls must end up on a line that moves and keeps its letters, so the size decides: 14 failed and 16 did not.
  for (const fontSize of [12, 14, 16]) {
    test(`a new way to wrap is drawn: ${name}, ${fontSize} px`, () => {
      const layout = { wrap: 'character' };
      const properties = { font, text, style: { fontSize }, constraints: { width: { mode: 'exact', size: 10 } } };
      const edited = scene.add(properties);
      scene.render();
      edited.set({ layout });
      assert.doesNotThrow(() => scene.render());
      const fresh = scene.add({ ...properties, layout });
      scene.render();
      assert.deepEqual([...edited.glyphs().x], [...fresh.glyphs().x]);
      edited.dispose();
      fresh.dispose();
    });
  }
}
