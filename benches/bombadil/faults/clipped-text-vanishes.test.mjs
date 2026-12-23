// Found by the Bombadil suite on Three, TypeGPU and both backends. One character inserted into a text that is cut to
// one line makes the whole text vanish, although its layout is right. A new text with the same content is drawn.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap, createFontStack } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

test('a clipped text stays on screen when a character is inserted', async () => {
  const strikes = bitmap({ strikes: [16, 32] });
  const fonts = [];
  for (const name of ['noto-sans-cjk-showcase', 'inter', 'amiri', 'noto-sans-devanagari']) {
    fonts.push(await face(`${name}-bitmap-16-32.font.glb`, strikes));
  }
  const before = 'ेनय、組版では、空白なしでも自然に改行します。句読点سلا عليكم';
  const after = 'がら段落が伸びていきます。  office aषतयक्षतयffiمحمدne';
  const properties = {
    font: createFontStack(...fonts),
    style: { fontSize: 14 },
    layout: { maxLines: 1, overflow: 'clip' },
    constraints: { width: { mode: 'exact', size: 300 } },
  };
  const scene = createScene();
  const text = scene.add({ ...properties, text: before + after });
  scene.render();
  assert.equal(scene.drawnGlyphs(), 23);
  text.replace(before.length, before.length, '。');
  scene.render();

  const fresh = createScene();
  const copy = fresh.add({ ...properties, text: `${before}。${after}` });
  fresh.render();
  assert.deepEqual([...text.glyphs().glyphIds], [...copy.glyphs().glyphIds], 'the layouts agree');
  assert.equal(scene.drawnGlyphs(), fresh.drawnGlyphs());
  fresh.dispose();
  scene.dispose();
});
