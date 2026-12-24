// A tab is a space: a gap of the same width, never the box of a missing glyph. It stays one character of the text.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { loadFont } from '../../dist/loader.js';
import { createThreeTestHandle } from '../support/three-handle.mjs';

const down = (offset) => ({ offset, affinity: 'downstream' });

for (const name of ['inter', 'amiri', 'source-serif-4', 'noto-sans-devanagari', 'noto-sans-cjk-showcase']) {
  test(`a tab in ${name} is laid out as a space`, async (t) => {
    const three = await createThreeTestHandle(t);
    const url = new URL(`../../../../benches/fixtures/rendering/${name}-bitmap-16-32.font.glb`, import.meta.url);
    const font = await loadFont({ baked: { bytes: await readFile(url) } }, bitmap({ strikes: [16, 32] }));
    t.after(() => font.dispose());
    const lay = (text, properties) => {
      const node = three.createText({ font, text, style: { fontSize: 16, wordSpacing: 2 }, ...properties });
      t.after(() => node.dispose());
      const view = node.glyphs();
      const carets = Array.from({ length: text.length + 1 }, (_, offset) => node.caret(down(offset)).rect);
      return {
        node,
        missing: view.missingGlyphCount,
        layout: { ids: [...view.glyphIds], x: [...view.x], lines: view.lines, width: view.contentWidth, carets },
      };
    };
    const column = (size, direction = 'ltr', align = 'start') => ({
      style: { fontSize: 16, wordSpacing: 2, direction },
      layout: { wrap: 'word', align },
      constraints: { width: { mode: 'exact', size } },
    });
    // The CJK subset has no space, so its tab is as missing as its space.
    assert.equal(lay('\t').missing, Number(name.includes('cjk')));
    const word = lay('nnnn').layout.width;
    for (const [text, properties] of [
      ['\t'],
      ['.\t.'],
      ['\t.'],
      ['.\t\t.'],
      ['.\t.', column(100, 'rtl')],
      ['nnnn\tnnnn', column(word + 1)], // The tab hangs at the end of its line.
      ['nnnn\t\tnnnn', column(word + 1, 'ltr', 'end')],
      ['nnnn\tnnnn nnnn', column(word * 2 + 20, 'ltr', 'justify')],
    ]) {
      const [tab, space] = [lay(text, properties), lay(text.replaceAll('\t', ' '), properties)];
      const label = JSON.stringify([text, properties]);
      assert.equal(tab.missing, space.missing, label);
      assert.deepEqual(tab.layout, space.layout, label);
      const stops = [0];
      while (stops.at(-1) < text.length) {
        stops.push(tab.node.move(down(stops.at(-1)), 'forward', 'grapheme').position.offset);
      }
      assert.deepEqual(
        stops,
        Array.from({ length: text.length + 1 }, (_, offset) => offset),
        label,
      );
      assert.equal(tab.node.text, text);
      if (properties !== undefined && text.startsWith('nnnn')) assert.equal(tab.layout.lines.length, 2, label);
    }
    assert.deepEqual(lay('.\t.').node.rangeRects(1, 2), lay('. .').node.rangeRects(1, 2));
  });
}
