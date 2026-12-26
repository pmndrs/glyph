// Where a word that is wider than its line breaks, when the font kerns the letters it parts. The line starts are those
// of Chromium 149, Firefox 151 and WebKit 26.5, which agree on every case here.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { loadFont } from '../../dist/loader.js';
import { createThreeTestHandle } from '../support/three-handle.mjs';

async function layout(t, name) {
  const three = await createThreeTestHandle(t);
  const url = new URL(`../../../../benches/fixtures/rendering/${name}-bitmap-16-32.font.glb`, import.meta.url);
  const font = await loadFont({ baked: { bytes: await readFile(url) } }, bitmap({ strikes: [16, 32] }));
  t.after(() => font.dispose());
  return (text, fontSize, width, wrap) => {
    const constraints = { width: { mode: 'exact', size: width } };
    const node = three.createText({
      font,
      text,
      style: { fontSize, ligatures: 'normal' },
      layout: { wrap },
      constraints,
    });
    t.after(() => node.dispose());
    return node.glyphs();
  };
}

test('a word of kerned letters breaks where it leaves its line', async (t) => {
  const lay = await layout(t, 'inter');
  const both = (starts) => ({ word: starts, character: starts });
  for (const [text, fontSize, width, wraps] of [
    ['WWne', 16, 33, both([0, 2])],
    ['WWne', 16, 25, both([0, 1, 3])],
    ['Tomorrow', 16, 33, both([0, 3, 7])],
    ['Tomorrow', 16, 60, both([0, 6])],
    ['AVAVAV', 32, 50, both([0, 2, 4])],
    ['a WWne', 16, 33, { word: [0, 2, 4], character: [0, 3, 5] }],
    ['aa Tomorrow bb', 16, 45, { word: [0, 3, 7, 12] }],
    ['+T', 17, 17, both([0, 1])],
    ['A–v', 16, 16, both([0, 1, 2])],
    [':7', 16, 13, both([0, 1])],
  ]) {
    for (const [wrap, starts] of Object.entries(wraps)) {
      const glyphs = lay(text, fontSize, width, wrap);
      const name = `"${text}", width ${width}, wrap ${wrap}`;
      assert.deepEqual([...glyphs.lineTextStarts], starts, name);
      assert.ok(Math.max(...glyphs.lineAdvances) <= width, `${name}: no line leaves its column`);
    }
  }
});

test('a line of a long word is as wide as its letters alone', async (t) => {
  for (const name of ['inter', 'source-serif-4']) {
    const lay = await layout(t, name);
    for (const wrap of ['word', 'character']) {
      for (const [word, width] of [
        ['AV'.repeat(50), 100],
        ['AV'.repeat(50), 700],
        ['ToVaWAy'.repeat(15), 420],
      ]) {
        const { lineTextStarts, lineTextEnds, lineAdvances } = lay(word, 16, width, wrap);
        assert.ok(lineTextStarts.length > 1);
        for (const [line, start] of lineTextStarts.entries()) {
          const alone = lay(word.slice(start, lineTextEnds[line]), 16, 5000, wrap).lineAdvances[0];
          assert.ok(Math.abs(lineAdvances[line] - alone) < 0.01, `${name}, ${wrap}, ${width}, line ${line}`);
          assert.ok(alone <= width);
        }
      }
    }
  }
});

test('a line parts neither a ligature nor joined letters', async (t) => {
  const latin = (await layout(t, 'source-serif-4'))('offices', 16, 10, 'character');
  assert.ok(![...latin.lineTextStarts].some((start) => start === 2 || start === 3), 'the "ffi" is one glyph');
  const arabic = (await layout(t, 'amiri'))('\u0645\u0633\u062a\u0642\u0628\u0644', 32, 20, 'character');
  assert.deepEqual([...arabic.lineTextStarts], [0]);
});
