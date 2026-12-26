import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { bitmap, glyph } from '@pmndrs/glyph';
import { defineThreeConfig } from '@pmndrs/glyph/three';

import { loadFont } from '../../dist/loader.js';

// CrossSpace4 substitutes `hyphen' k -> hyphen.alt` and `hyphen' j -> hyphen.wide`, which a line end undoes, and only
// kerns `hyphen z`. A line may break behind each of them, as in browsers.
const fontUrl = new URL('../../../../benches/fixtures/rendering/cross-space-4-bitmap-16.font.glb', import.meta.url);
const text =
  'the well-known knit and half-jnit sweater, a fine-zebra and far-zest coat, the slow-known yard is half-zoned and snow-jnown';

test('a line breaks after a hyphen whether the next letter changes its glyph or its width', async (t) => {
  await glyph.init();
  const font = await loadFont({ baked: { bytes: await readFile(fontUrl) } }, bitmap({ strikes: [16] }));
  const root = glyph.handle(
    'three:integration:unsafe-substituting-break',
    defineThreeConfig({ capacity: { size: 1024, policy: 'grow' } }),
  );
  t.after(() => {
    root.dispose();
    font.dispose();
  });
  const broken = new Set();
  for (let width = 120; width <= 600; width += 8) {
    const paragraph = root.createText({
      font,
      text,
      style: { fontSize: 24, ligatures: 'normal' },
      layout: { wrap: 'word' },
      constraints: { width: { mode: 'exact', size: width } },
    });
    const glyphs = paragraph.glyphs();
    for (const end of glyphs.lineTextEnds) {
      if (text[end - 1] === '-') broken.add(text[end]);
    }
    assert.ok(Math.max(...glyphs.lineAdvances) <= width, `width ${width}: no line leaves its column`);
    paragraph.dispose();
  }
  assert.deepEqual([...broken].sort(), ['j', 'k', 'z']);
});
