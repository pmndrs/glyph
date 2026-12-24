// The last letter of a text ends its line like a newline does, but it is visible, so it has to fit in the column.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { loadFont } from '../../dist/loader.js';
import { createThreeTestHandle } from '../support/three-handle.mjs';

test('a last word of one letter wraps where it does not fit', async (t) => {
  const three = await createThreeTestHandle(t);
  const bytes = await readFile(
    new URL('../../../../benches/fixtures/rendering/source-serif-4-bitmap-16.font.glb', import.meta.url),
  );
  const font = await loadFont({ baked: { bytes } }, bitmap({ strikes: [16] }));
  t.after(() => font.dispose());
  const starts = (text, width, wrap = 'word') => {
    const node = three.createText({
      font,
      text,
      style: { fontSize: 16 },
      layout: { wrap },
      constraints: { width: { mode: 'exact', size: width } },
    });
    try {
      return [...node.glyphs().lineTextStarts];
    } finally {
      node.dispose();
    }
  };
  // "a b" is 21.1 wide, and 17.4 without its space.
  for (const width of [18, 19, 20, 21]) assert.deepEqual(starts('a b', width), [0, 2], `width ${width}`);
  assert.deepEqual(starts('a b', 22), [0]);
  // A space before a newline still hangs: "a b " does not fit in 22, and "a b" does.
  assert.deepEqual(starts('a b \n', 22), [0, 5]);
});

// Texts whose last cluster is a letter, a mark of punctuation, a space or a newline: short, just before, on and just
// after the end of a block of 64 clusters, which the line breaker can take whole, and long.
test('a text laid out at its maxContentWidth keeps its lines, and drawn letters fit', async (t) => {
  const three = await createThreeTestHandle(t);
  const bytes = await readFile(
    new URL('../../../../benches/fixtures/rendering/source-serif-4-bitmap-16.font.glb', import.meta.url),
  );
  const font = await loadFont({ baked: { bytes } }, bitmap({ strikes: [16] }));
  t.after(() => font.dispose());
  const measure = (text, wrap, width) => {
    const node = three.createText({
      font,
      text,
      style: { fontSize: 16 },
      layout: { wrap },
      ...(width === undefined ? {} : { constraints: { width: { mode: 'exact', size: width } } }),
    });
    try {
      return node.measure();
    } finally {
      node.dispose();
    }
  };
  for (const ending of ['a b', 'a !', 'a ', 'a b \n']) {
    for (const length of [ending.length, 63, 64, 65, 127, 128, 129, 200]) {
      const text = 'ab '.repeat(70).slice(0, length - ending.length) + ending;
      const lines = ending.endsWith('\n') ? 2 : 1;
      const visible = measure(text, 'none').lines[0].advance;
      for (const wrap of ['word', 'character', 'none']) {
        const message = `${JSON.stringify(ending)}, ${String(length)} clusters, wrap ${wrap}`;
        const { maxContentWidth } = measure(text, wrap);
        // Published widths are rounded outward by less than a hundredth.
        assert.ok(Math.abs(maxContentWidth - visible) < 0.01, `${message}: ${maxContentWidth} is not ${visible}`);
        assert.equal(measure(text, wrap, maxContentWidth).lines.length, lines, message);
        // One letter alone has no place to wrap.
        if (wrap === 'none' || text === 'a ') continue;
        const narrow = measure(text, wrap, visible - 1);
        assert.ok(narrow.lines.length > lines, `${message}: one unit narrower wraps`);
        assert.ok(
          narrow.lines.every((line) => line.advance <= visible - 1),
          `${message}: every line fits`,
        );
      }
    }
  }
});

// Each last letter stood outside its column under character wrap, because the space before it did not count.
for (const [fixture, text, width, direction] of [
  ['dancing-script', 'To x² a', 36.25, 'rtl'],
  ['dancing-script', '“Quote a', 26.75, 'ltr'],
  ['noto-sans-devanagari', '१२३ क', 38.75, 'auto'],
  ['noto-sans-devanagari', 'श्री  र्कि', 36.75, 'ltr'],
  ['noto-sans-cjk-showcase', 'ガ ガ', 36.25, 'rtl'],
  ['noto-sans-cjk-showcase', 'ガ テキスト、 ガ ガ', 94.25, 'ltr'],
  ['noto-sans-cjk-showcase', 'ス ガ', 46.25, 'ltr'],
  ['noto-sans-cjk-showcase', 'スト、  ガ', 80, 'ltr'],
]) {
  test(`character wrap keeps the last letter of ${JSON.stringify(text)} inside ${String(width)} (${direction})`, async (t) => {
    const three = await createThreeTestHandle(t);
    const bytes = await readFile(
      new URL(`../../../../benches/fixtures/rendering/${fixture}-bitmap-16.font.glb`, import.meta.url),
    );
    const font = await loadFont({ baked: { bytes } }, bitmap({ strikes: [16] }));
    t.after(() => font.dispose());
    const node = three.createText({
      font,
      text,
      style: { fontSize: 16, direction },
      layout: { wrap: 'character' },
      constraints: { width: { mode: 'exact', size: width } },
    });
    const { lines } = node.measure();
    node.dispose();
    assert.ok(lines.length > 1);
    for (const line of lines) assert.ok(line.advance <= width, `a line is ${String(line.advance)} wide`);
  });
}
