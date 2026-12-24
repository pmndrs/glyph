// Letter spacing goes between letters that are seen; an invisible character takes none (CSS Text 3, 8.2). Chrome 149
// gives every text here the width of `ab`.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { loadFont } from '../../dist/loader.js';
import { createThreeTestHandle } from '../support/three-handle.mjs';

for (const text of ['a\u200fb', 'a\u200b\u200bb', 'a\u2067b\u2069', 'a\u00adb', 'a\u2060b']) {
  test(`letter spacing skips what is invisible in ${JSON.stringify(text)}`, async (t) => {
    const three = await createThreeTestHandle(t);
    const url = new URL('../../../../benches/fixtures/rendering/inter-bitmap-16-32.font.glb', import.meta.url);
    const font = await loadFont({ baked: { bytes: await readFile(url) } }, bitmap({ strikes: [16, 32] }));
    t.after(() => font.dispose());
    const width = (content) => {
      const node = three.createText({ font, text: content, style: { letterSpacing: 8 } });
      t.after(() => node.dispose());
      return node.glyphs().contentWidth;
    };
    assert.equal(width(text), width('ab'));
  });
}
