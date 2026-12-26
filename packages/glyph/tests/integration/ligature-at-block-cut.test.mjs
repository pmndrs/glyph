import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { after } from 'node:test';

import { bitmap, span, txt } from '@pmndrs/glyph';
import { loadFont as loadGlyphFont } from '../../dist/loader.js';

import { createFontCache, mount, unmount } from '../support/text-mutation-lanes.mjs';
import { createThreeTestHandle } from '../support/three-handle.mjs';
import { renderScene } from '../support/three-render.mjs';

// A ligature draws one glyph for two graphemes, and the engine keeps a cluster per grapheme: the
// second has no glyph. Run-local geometry is cut into blocks of 64 clusters, so when that second
// grapheme is cluster 64k of its layout run and the run ends there, it is alone in its block.
// 0.2.0 canaries refused such text (`measure paragraph failed with glyph-engine status 6`).

const inter = await loadGlyphFont(
  {
    baked: {
      bytes: await readFile(
        new URL('../../../../benches/fixtures/rendering/inter-bitmap-16-32.font.glb', import.meta.url),
      ),
      ownership: 'copy',
    },
  },
  bitmap({ strikes: [16, 32] }),
);
after(() => inter.dispose());

// Source Serif 4 draws `fi` as one glyph and `ffi` as one glyph for three graphemes.
const fixtures = createFontCache({
  inter: { file: 'inter-bitmap-16.font.glb', raster: bitmap({ strikes: [16] }) },
  serif: { file: 'source-serif-4-bitmap-16.font.glb', raster: bitmap({ strikes: [16] }) },
});
after(() => fixtures.dispose());

const words = 'word '.repeat(240);
// A ligature's tail is alone in its block at 65 units and every 64 after; this spans the first three such lengths.
const maxLength = 200;

/** Lays `text` out in a fresh paragraph and returns its measurement and glyph origins. */
function layoutOf(three, text) {
  const node = three.createText({ font: inter, style: { fontSize: 20, ligatures: 'normal' }, text });
  try {
    const measurement = node.measure();
    const glyphs = node.glyphs();
    return {
      width: measurement.width,
      lineCount: measurement.lineCount,
      glyphCount: glyphs.glyphCount,
      x: Array.from(glyphs.x.slice(0, glyphs.glyphCount)),
    };
  } finally {
    node.dispose();
  }
}

/** Glyph origins are block-relative f32 values, so two layouts of one glyph agree to rounding. */
function assertSameOrigins(actual, expected, context) {
  assert.equal(actual.length, expected.length, context);
  for (const [index, x] of actual.entries()) {
    assert.ok(Math.abs(x - expected[index]) < 1e-3, `${context}: glyph ${String(index)} at ${String(x)}`);
  }
}

test('text of every length that ends in a ligature lays out where longer text puts it', async (t) => {
  const three = await createThreeTestHandle(t);
  for (const ligature of [' =>', '->']) {
    for (let length = ligature.length; length <= maxLength; length += 1) {
      const text = words.slice(0, length - ligature.length) + ligature;
      const context = `${String(length)} units ending ${JSON.stringify(ligature)}`;
      const ending = layoutOf(three, text);
      // The same text with a word after it never isolates the ligature's second grapheme, and
      // text appended to an unwrapped left-to-right line moves nothing before it.
      const continued = layoutOf(three, `${text} ab`);
      assert.equal(ending.lineCount, 1, context);
      assert.equal(ending.glyphCount, continued.glyphCount - 3, context);
      assertSameOrigins(ending.x, continued.x.slice(0, ending.glyphCount), context);
    }
  }
});

test('a ligature that ends a layout run at a block cut is accepted in every position', async (t) => {
  const three = await createThreeTestHandle(t);
  const shapes = {
    'before a hard break': (body) => `${body} =>\n`,
    'before a second line': (body) => `${body} =>\nabc`,
    'on a second line': (body) => `abc\n${body} =>`,
    twice: (body) => `${body} => =>`,
    'before a larger span': (body) => txt`${body} =>${span({ fontSize: 28 })`tail`}`,
    'inside a larger span': (body) => txt`${body}${span({ fontSize: 28 })` =>`} tail`,
    'before another script': (body) => `${body} =>אבג`,
  };
  for (const [name, shape] of Object.entries(shapes)) {
    for (let body = 0; body <= 330; body += 1) {
      const text = shape(words.slice(0, body));
      const node = three.createText({ font: inter, style: { fontSize: 20, ligatures: 'normal' }, text });
      try {
        // A measurement alone may leave positioning for the glyph read.
        assert.doesNotThrow(
          () => {
            node.measure();
            node.glyphs();
          },
          `${name}, ${String(body)} units before the ligature`,
        );
      } finally {
        node.dispose();
      }
    }
  }
});

test('typing a ligature across a block cut matches a fresh layout of the same text', async (t) => {
  const three = await createThreeTestHandle(t);
  const node = three.createText({ font: inter, style: { fontSize: 20, ligatures: 'normal' }, text: '' });
  t.after(() => node.dispose());
  // One paragraph retained across every edit: each length is an incremental text update.
  for (let length = 2; length <= 330; length += 1) {
    const body = words.slice(0, length - 2);
    for (const text of [`${body}-`, `${body}->`, `${body}->\n`, `${body}->`]) {
      node.text = text;
      const fresh = layoutOf(three, text);
      const context = `retained edit to ${String(text.length)} units`;
      assert.equal(node.measure().width, fresh.width, context);
      const glyphs = node.glyphs();
      assert.equal(glyphs.glyphCount, fresh.glyphCount, context);
      assert.deepEqual(Array.from(glyphs.x.slice(0, glyphs.glyphCount)), fresh.x, context);
    }
  }
});

test('carets and selections resolve around a ligature isolated at a block cut', async (t) => {
  const three = await createThreeTestHandle(t);
  for (const length of [65, 129, 257, 513, 1025]) {
    const text = `${words.slice(0, length - 3)} =>`;
    const node = three.createText({ font: inter, style: { fontSize: 20, ligatures: 'normal' }, text });
    try {
      const { width } = node.measure();
      const end = node.caret({ offset: length, affinity: 'upstream' });
      const before = node.caret({ offset: length - 2, affinity: 'downstream' });
      const inside = node.caret({ offset: length - 1, affinity: 'downstream' });
      assert.ok(Math.abs(end.rect.x - width) < 1e-3, `${String(length)} units: caret at the end`);
      assert.ok(before.rect.x <= inside.rect.x && inside.rect.x <= end.rect.x, `${String(length)} units`);
      const rects = node.rangeRects(0, length);
      assert.equal(rects.length, 1);
      assert.ok(Math.abs(rects[0].x + rects[0].width - width) < 1e-3, `${String(length)} units: selection`);
    } finally {
      node.dispose();
    }
  }
});

test('ligatures that absorb one and two graphemes are placed at every block cut', async (t) => {
  const three = await createThreeTestHandle(t);
  const serif = await fixtures.load('serif');
  for (const ligature of [' fi', ' ffi']) {
    for (let body = 0; body <= 200; body += 1) {
      const text = words.slice(0, body) + ligature;
      const context = `${String(text.length)} units ending ${JSON.stringify(ligature)}`;
      const [ending, continued] = [text, `${text} ab`].map((value) => {
        const node = three.createText({ font: serif, style: { fontSize: 16, ligatures: 'normal' }, text: value });
        try {
          node.measure();
          const glyphs = node.glyphs();
          return Array.from(glyphs.x.slice(0, glyphs.glyphCount));
        } finally {
          node.dispose();
        }
      });
      // One glyph for the ligature, then a space and two letters.
      assertSameOrigins(ending, continued.slice(0, -3), context);
    }
  }
});

// The retained part of a truncated line is shaped again as one replacement run, which the kernel
// also cuts every 64 clusters. Its clusters are the shaped ones, each with a glyph, so it has no
// blockless cluster however the paragraph's own blocks fall.
test('a truncated line longer than a block draws with a ligature at each cut', async () => {
  for (const [name, ligature] of [
    ['inter', ' =>'],
    ['serif', ' ffi'],
  ]) {
    const font = await fixtures.load(name);
    for (const width of [600, 1100]) {
      for (let body = 50; body <= 140; body += 1) {
        const text = `${words.slice(0, body)}${ligature} ${words.slice(0, 200)}`;
        const mounted = mount(font, [
          {
            properties: {
              text,
              style: { fontSize: 16, ligatures: 'normal' },
              layout: { wrap: 'none', overflow: 'ellipsis' },
              constraints: { width: { mode: 'exact', size: width } },
            },
          },
        ]);
        try {
          const context = `${name}, ${String(body)} units before the ligature, ${String(width)} wide`;
          assert.doesNotThrow(() => renderScene(mounted.scene), context);
          const measured = mounted.nodes[0].measure();
          assert.equal(measured.lineCount, 1, context);
          assert.ok(measured.width <= width && measured.width > width - 40, context);
          assert.ok(mounted.nodes[0].glyphs().glyphCount > 64, context);
        } finally {
          unmount(mounted);
        }
      }
    }
  }
});
