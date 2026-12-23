// Found by the Bombadil suite on Three, TypeGPU and PixiJS 3D. After the engine crashes, the next frame must draw every
// text again. That holds only while the fonts and formats of the root are still the ones it drew first. Otherwise the
// frame throws, a text is lost, or a text keeps the style it had before the crash.
import { trapCallsWhen } from '../../../packages/glyph/tests/support/wasm-crossings.mjs';

import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap, createFontStack, slug } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

function crashIn(work) {
  let crashed = false;
  trapCallsWhen((name) => name === 'engine_update_batch' && !crashed && (crashed = true));
  try {
    work();
  } finally {
    trapCallsWhen(undefined);
  }
}

for (const [inserted, what] of [
  ['a', 'a letter of the font in use'],
  ['が', 'the first letter of another font'],
]) {
  test(`every text is drawn again when the engine crashes on ${what}`, async () => {
    const strikes = { strikes: [16] };
    const stack = createFontStack(
      await face('inter-bitmap-16.font.glb', bitmap(strikes)),
      await face('noto-sans-cjk-showcase-bitmap-16.font.glb', bitmap(strikes)),
    );
    const outlines = await face('inter-slug.font.glb.gz', slug);
    const scene = createScene();
    const edited = scene.add({ font: stack, text: 'text' });
    scene.add({ font: outlines, text: 'other' });
    scene.render();

    edited.text = `${inserted}text`;
    crashIn(() => assert.throws(() => scene.render(), /trapped and was restarted/u));
    scene.render();
    assert.equal(scene.drawnGlyphs(), 10);
    scene.dispose();
  });
}

test('every text is drawn again when the engine crashes after another format was drawn first', async () => {
  const letters = await face('inter-bitmap-16.font.glb', bitmap({ strikes: [16] }));
  const outlines = await face('inter-slug.font.glb.gz', slug);
  const scene = createScene();
  const first = scene.add({ font: letters, text: 'first' });
  scene.render();
  first.removeFromParent();
  first.dispose();
  scene.render();
  const text = scene.add({ font: outlines, text: 'text' });
  scene.render();
  assert.equal(scene.drawnGlyphs(), 4);

  text.text = 'edit';
  crashIn(() => assert.throws(() => scene.render(), /trapped and was restarted/u));
  scene.render();
  assert.equal(scene.drawnGlyphs(), 4);
  scene.dispose();
});
