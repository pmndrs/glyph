// Found by `scripts/check-lines.mts`. Letter spacing goes between letters that are seen; an invisible character takes none
// (CSS Text 3, 8.2). Chrome 149 gives every text here the width of `ab`.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

for (const text of ['a\u200fb', 'a\u200b\u200bb', 'a\u2067b\u2069', 'a\u00adb', 'a\u2060b']) {
  test(`letter spacing skips what is invisible in ${JSON.stringify(text)}`, async () => {
    const font = await face('inter-bitmap-16-32.font.glb', bitmap({ strikes: [16, 32] }));
    const scene = createScene();
    const width = (content) => scene.add({ font, text: content, style: { letterSpacing: 8 } }).glyphs().contentWidth;
    const [plain, own] = [width('ab'), width(text)];
    scene.dispose();
    assert.equal(own, plain);
  });
}
