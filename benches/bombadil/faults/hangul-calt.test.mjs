// Found by the check of wrapped lines. HarfBuzz 15.2.0 applies `calt` to Hangul syllables, and Noto Sans CJK uses it for
// a wider space between them: 0.28 em, not 0.224 em. The baker drops that lookup without a warning, so HarfBuzz itself gives the
// narrow space for the font inside the baked file, and the wide one for the file it was baked from.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

test('the space between two Hangul syllables has its contextual width', async () => {
  const name = '../../bombadil/fixtures/noto-sans-hangul-bitmap-16-32.font.glb';
  const font = await face(name, bitmap({ strikes: [16, 32] }));
  const scene = createScene();
  const view = scene.add({ font, text: '가 가', style: { fontSize: 100 } }).glyphs();
  assert.deepEqual([...view.glyphIds], [47611, 63108, 47611]);
  assert.equal(Math.round(view.glyphAdvances[1]), 28);
  scene.dispose();
});
