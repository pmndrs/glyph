// Where the parts of a right-to-left line stand, and in which order its letters are drawn.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { bitmap, createFontStack } from '@pmndrs/glyph';

import { loadFont } from '../../dist/loader.js';
import { createThreeTestHandle } from '../support/three-handle.mjs';

async function layout(t, name = 'amiri') {
  const three = await createThreeTestHandle(t);
  const url = new URL(`../../../../benches/fixtures/rendering/${name}-bitmap-16-32.font.glb`, import.meta.url);
  const font = await loadFont({ baked: { bytes: await readFile(url) } }, bitmap({ strikes: [16, 32] }));
  t.after(() => font.dispose());
  return (text, properties) => {
    const node = three.createText({ font, text, style: { fontSize: 16, direction: 'rtl' }, ...properties });
    t.after(() => node.dispose());
    return node;
  };
}

test('a word that runs against its line is not reversed beside a box', async (t) => {
  const lay = await layout(t);
  for (const [direction, text, level, left] of [
    ['rtl', 'إل ijt', 2, 60],
    ['rtl', 'إل ijt ', 2, 60],
    ['rtl', 'إل ٢٠٤', 2, 60],
    ['ltr', 'il درو', 1, 20],
  ]) {
    const box = { key: 'box', shape: { kind: 'rectangle', bounds: [left, 0, 100, 30] }, wrapSide: 'both' };
    const view = lay(text, {
      style: { fontSize: 16, direction },
      constraints: { width: { mode: 'exact', size: 130 } },
      flow: { regions: [{ key: 'body', shape: { kind: 'rectangle', bounds: [0, 0, 130, 100] }, exclusions: [box] }] },
    }).glyphs();
    assert.equal(view.lineCount, 1);
    const glyphs = [3, 4, 5].map((cluster) => view.clusters.indexOf(cluster));
    const x = glyphs.map((glyph) => view.x[glyph]);
    const inOrder = x.toSorted((a, b) => (level === 1 ? b - a : a - b));
    assert.deepEqual(x, inOrder, text);
    assert.deepEqual(
      glyphs.map((glyph) => view.glyphBidiLevels[glyph]),
      [level, level, level],
      text,
    );
    if (direction === 'rtl') {
      const last = glyphs[2];
      assert.ok(Math.abs(x[2] + view.glyphAdvances[last] - 60) < 0.05, `"${text}" has to end at the box`);
    } else {
      assert.ok(Math.abs(x[2] - 100) < 0.05, `"${text}" has to end at the box, not at ${x[2]}`);
    }
  }
});

/** How far each line starts from the right edge of its column. */
const starts = (node, size) =>
  [...node.glyphs().lineTextStarts].map((offset) => node.caret({ offset, affinity: 'downstream' }).rect.x - size);

test('a right-to-left line wider than its column starts at the right edge', async (t) => {
  const lay = await layout(t);
  for (const align of ['start', 'center', 'end', 'justify']) {
    const node = lay('السلام عليكم ورحمة الله', {
      layout: { wrap: 'none', align },
      constraints: { width: { mode: 'exact', size: 60 } },
    });
    assert.ok(node.glyphs().contentWidth > 60);
    assert.ok(Math.abs(starts(node, 60)[0]) < 0.01, `${align}: ${starts(node, 60)}`);
  }
});

test('a justified right-to-left line that is not stretched to its column starts at the right edge', async (t) => {
  const lay = await layout(t);
  for (const justify of [undefined, { maxWordSpaceRatio: 1.1 }]) {
    const node = lay('السلام عليكم ورحمة الله وبركاته', {
      layout: { align: 'justify', justify },
      constraints: { width: { mode: 'exact', size: 75 } },
    });
    const from = starts(node, 75);
    assert.ok(from.length > 1);
    assert.ok(
      from.every((start) => Math.abs(start) < 0.01),
      `${JSON.stringify(justify)}: ${from}`,
    );
  }
});

// Inter shapes ": p" as one unit, so a line that ends between them is shaped again. That was left
// out for a text with both directions: it had no break there and gave up the word before.
test('a kerned place breaks a line in a text with both directions too', async (t) => {
  const lay = await layout(t, 'inter');
  const ends = (text, size) =>
    lay(text, { style: { direction: 'ltr', fontSize: 16 }, constraints: { width: { mode: 'exact', size } } })
      .glyphs()
      .lines.map(({ textEnd }) => textEnd);
  const text = 'A text is a Container3D: position and more';
  for (const size of [100, 150, 200, 225])
    assert.deepEqual(ends(`${text}\u200f`, size).slice(0, -1), ends(text, size).slice(0, -1));
});

// UAX 9, rule L1: the space that ends a line and every tab have the direction of the paragraph.
test('Latin words run from right to left around a tab, and their last space stands at the left', async (t) => {
  const lay = await layout(t);
  const tabbed = lay('a\tb', { constraints: { width: { mode: 'exact', size: 200 } } }).glyphs();
  const [a, tab, b] = [0, 1, 2].map((cluster) => tabbed.x[tabbed.clusters.indexOf(cluster)]);
  assert.ok(b < tab && tab < a, `a at ${a}, tab at ${tab}, b at ${b}`);

  // Amiri shapes these words as one piece across the space and the tab, and the last line begins with it.
  const word = lay('كلة كلة كة\tكة', {
    style: { direction: 'ltr' },
    constraints: { width: { mode: 'exact', size: 48 } },
  });
  const { lines, clusters, x } = word.glyphs();
  assert.equal(lines.at(-1).textStart, 8);
  const at = [8, 10, 11].map((cluster) => x[clusters.indexOf(cluster)]);
  assert.deepEqual(
    at,
    at.toSorted((left, right) => left - right),
  );

  // The letters before an ellipsis are shaped anew, and a tab parts them too.
  const cut = lay('aa\tbbbbbbbb', {
    constraints: { width: { mode: 'exact', size: 56 }, maxLines: 1 },
    layout: { wrap: 'none', overflow: 'ellipsis' },
  }).glyphs();
  const [letter, gap, behind] = [0, 2, 3].map((cluster) => cut.x[cut.clusters.indexOf(cluster)]);
  assert.ok(behind < gap && gap < letter, `behind the tab ${behind}, the tab ${gap}, before it ${letter}`);

  const view = lay('aa bb', { constraints: { width: { mode: 'exact', size: 30 } } }).glyphs();
  assert.equal(view.lines[0].textEnd, 3);
  const [first, second, space] = [0, 1, 2].map((cluster) => view.x[view.clusters.indexOf(cluster)]);
  assert.ok(space < first && first < second, `the space at ${space}, the letters at ${first} and ${second}`);
});

// Amiri gives these letters another form where a line begins or ends beside them.
test('a line is as wide as the letters it draws, whatever stands at its end', async (t) => {
  const lay = await layout(t);
  for (const text of ['ة\tكة\tكة', 'كة\tكبة\tكة', 'كبة\tمن\tلا\tكبة\tكبة', 'كة كبة كة', 'To\t(12) f)\tAV'])
    for (const direction of ['ltr', 'rtl'])
      for (let width = 30; width <= 150; width += 10) {
        const style = { fontSize: 27.5, direction };
        const glyphs = lay(text, { style, constraints: { width: { mode: 'exact', size: width } } }).glyphs();
        glyphs.lineTextEnds.forEach((end, line) => {
          const drawn = [...glyphs.clusters.keys()].filter((index) => {
            const cluster = glyphs.clusters[index];
            return cluster >= glyphs.lineTextStarts[line] && cluster < end && text[cluster].trim() !== '';
          });
          const left = Math.min(...drawn.map((index) => glyphs.x[index]));
          const right = Math.max(...drawn.map((index) => glyphs.x[index] + glyphs.glyphAdvances[index]));
          const label = `${JSON.stringify(text)}, ${direction}, width ${width}, line ${line}`;
          assert.ok(Math.abs(glyphs.lineAdvances[line] - (right - left)) < 0.05, label);
        });
      }
});

// Amiri shapes all these words as one piece, too long to shape anew at a line's end.
test('a line breaks behind the same spaces when the text is laid out again', async (t) => {
  const lay = await layout(t);
  const exact = (size) => ({ width: { mode: 'exact', size } });
  const text = 'كلة كلة كلة كلة كة كتاب كتاب كلة كة كلة كلة كلة كلة كة كلة كلة كلة كة';
  for (const direction of ['ltr', 'rtl']) {
    const style = { fontSize: 27.5, direction };
    const node = lay(text, { style, constraints: exact(58) });
    for (const size of [58, 218, 58, 120]) {
      node.set({ constraints: exact(size) });
      const fresh = lay(text, { style, constraints: exact(size) }).glyphs();
      assert.deepEqual([...node.glyphs().lineTextEnds], [...fresh.lineTextEnds], `${direction}, width ${size}`);
    }
  }
});

// The first font has no space, so it draws nothing for the two direction marks, and they are in no block of glyphs.
test('a line with invisible characters is laid out again after a change of wrapping', async (t) => {
  const three = await createThreeTestHandle(t);
  const fonts = [];
  for (const name of ['noto-sans-cjk-showcase', 'amiri']) {
    const url = new URL(`../../../../benches/fixtures/rendering/${name}-bitmap-16-32.font.glb`, import.meta.url);
    const font = await loadFont({ baked: { bytes: await readFile(url) } }, bitmap({ strikes: [16, 32] }));
    t.after(() => font.dispose());
    fonts.push(font);
  }
  const create = (wrap) => {
    const node = three.createText({
      font: createFontStack(...fonts),
      text: ' c\u0644\u2067\u2069',
      style: { fontSize: 14 },
      layout: { wrap },
      constraints: { width: { mode: 'exact', size: 10 } },
    });
    t.after(() => node.dispose());
    return node;
  };
  const node = create('word');
  node.glyphs();
  node.set({ layout: { wrap: 'character' } });
  assert.deepEqual(node.glyphs().x, create('character').glyphs().x);
});
