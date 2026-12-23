// A line or paragraph break has the direction of its paragraph, but it is not drawn. So a right-to-left paragraph of
// left-to-right words is laid out alike with and without one, also where a line starts with a word that is shaped again
// on its own.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { loadFont } from '../../dist/loader.js';
import { createThreeTestHandle } from '../support/three-handle.mjs';

for (const [name, file, text, words] of [
  // The kerning of "A V" reaches across the space.
  ['Latin', 'source-serif-4-bitmap-16.font.glb', 'A V', 2],
  ['Latin with a middle line', 'source-serif-4-bitmap-16.font.glb', 'AV To AV', 3],
]) {
  test(`a newline does not draw a ${name} line start twice in a right-to-left paragraph`, async (t) => {
    const three = await createThreeTestHandle(t);
    const bytes = await readFile(new URL(`../../../../benches/fixtures/rendering/${file}`, import.meta.url));
    const font = await loadFont({ baked: { bytes } }, bitmap({ strikes: [16] }));
    t.after(() => font.dispose());
    const drawn = (source, width) => {
      const node = three.createText({
        font,
        text: source,
        style: { fontSize: 16, direction: 'rtl' },
        layout: { wrap: 'word' },
        constraints: { width: { mode: 'exact', size: width } },
      });
      try {
        const glyphs = node.glyphs();
        const letters = [...glyphs.glyphIds]
          .map((id, index) => ({ id, cluster: glyphs.clusters[index], x: Math.round(glyphs.x[index] * 100) / 100 + 0 }))
          .filter(({ cluster }) => !/\s/u.test(source[cluster]));
        return { letters, starts: [...glyphs.lineTextStarts].filter((start) => start < text.length) };
      } finally {
        node.dispose();
      }
    };
    let wrapped = 0;
    for (let width = 11; width <= 80; width += 1) {
      const plain = drawn(text, width);
      for (const newline of ['\n', '\u2029']) {
        const broken = drawn(`${text}${newline}`, width);
        const at = `${JSON.stringify(newline)}, width ${width}`;
        assert.equal(broken.letters.length, plain.letters.length, at);
        assert.deepEqual(broken.starts, plain.starts, at);
        assert.deepEqual(broken.letters, plain.letters, at);
      }
      wrapped += Number(plain.starts.length === words);
    }
    assert.ok(wrapped > 0, 'no width puts each word on a line of its own');
  });
}
