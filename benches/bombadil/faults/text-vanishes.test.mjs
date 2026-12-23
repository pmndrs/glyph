// A text stops being drawn although its layout is right, and stays gone while edits change nothing that is drawn. Found
// on Three, TypeGPU and both backends, in three forms: line breaks typed at the end, a change of direction of a text
// that ends in line breaks, and an edit that takes a text of two fonts, cut by `maxLines`, across 64 shaped glyphs.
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

for (const [typed, most] of [
  ['\n', 40],
  ['\n ', 20],
]) {
  test(`a text stays on screen while ${JSON.stringify(typed)} is typed at its end`, async () => {
    const font = await face('inter-bitmap-16-32.font.glb', bitmap({ strikes: [16, 32] }));
    const scene = createScene();
    const text = scene.add({ font, text: 'hello', style: { fontSize: 14 } });
    scene.render();
    const lost = [];
    for (let count = 1; count <= most; count += 1) {
      text.text = 'hello' + typed.repeat(count);
      scene.render();
      if (scene.drawnGlyphs() !== 5) lost.push(count);
    }
    scene.dispose();
    assert.deepEqual(lost, []);
  });
}

test('a text that ends in line breaks stays on screen when its direction changes', async () => {
  const strikes = bitmap({ strikes: [16, 32] });
  const font = createFontStack(
    await face('noto-sans-cjk-showcase-bitmap-16-32.font.glb', strikes),
    await face('inter-bitmap-16-32.font.glb', strikes),
  );
  const properties = {
    font,
    text: `文字組版では、空白なしでも自然に改行します。句読点の位置を保ちながら段落が伸びていきます。 1/2 (a)${' \n'.repeat(11)}`,
    style: { fontSize: 20 },
    layout: { align: 'center' },
    constraints: { width: { mode: 'exact', size: 260 } },
  };
  const scene = createScene();
  const text = scene.add(properties);
  scene.render();
  const before = scene.drawnGlyphs();
  text.style = { fontSize: 20, direction: 'rtl' };
  scene.render();
  assert.equal(scene.drawnGlyphs(), before);
  scene.dispose();
});
