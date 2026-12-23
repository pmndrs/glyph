// Found by the Bombadil suite on Three, TypeGPU and both backends. The text has `maxLines`, uses two fonts, and shapes
// to 64 glyphs or more, most of them cut off. When an edit takes the shaped count from below 64 to 64 or above, or back,
// the whole text stops being drawn although its layout is right. It stays gone until a later edit draws it again.
// 64 glyphs is the size of one leaf of the segment-indexed layout.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap, createFontStack } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

const sample = (length) => 'ab文字'.repeat(80).slice(0, length);

for (const [from, to, layout] of [
  [62, 63, { maxLines: 1 }],
  [63, 64, {}],
  [63, 64, { maxLines: 1 }],
  [64, 63, { maxLines: 1 }],
  [40, 200, { maxLines: 1, overflow: 'clip' }],
]) {
  test(`${JSON.stringify(layout)}: a text stays on screen when it goes from ${from} to ${to} glyphs`, async () => {
    const strikes = bitmap({ strikes: [16, 32] });
    const font = createFontStack(
      await face('inter-bitmap-16-32.font.glb', strikes),
      await face('noto-sans-cjk-showcase-bitmap-16-32.font.glb', strikes),
    );
    const failures = [];
    for (let size = 40; size <= 400; size += 20) {
      const properties = { font, style: { fontSize: 14 }, layout, constraints: { width: { mode: 'exact', size } } };
      const scene = createScene();
      const text = scene.add({ ...properties, text: sample(from) });
      scene.render();
      text.text = sample(to);
      scene.render();
      const fresh = createScene();
      fresh.add({ ...properties, text: sample(to) });
      fresh.render();
      if (scene.drawnGlyphs() !== fresh.drawnGlyphs()) {
        failures.push(`width ${size}: ${scene.drawnGlyphs()} of ${fresh.drawnGlyphs()} glyphs`);
      }
      fresh.dispose();
      scene.dispose();
    }
    assert.deepEqual(failures, []);
  });
}
