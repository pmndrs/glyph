// The editing API on a real Wasm build: five queries and one exact edit, on Three `Text`.
//
// The engine-side proofs (every fixture of the layout oracle, every caret rule) live in the shaper's
// `tests/editing_*.rs`. These check that the same answers cross the boundary: the record layout, the
// anchor, the errors, and that an application can drive an input-method composition with nothing but
// `replace` and `rangeRects`.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { after } from 'node:test';

import { bitmap, span, txt, TextOffsetError } from '@pmndrs/glyph';
import { loadFont as loadGlyphFont } from '../../dist/loader.js';
import * as THREE from 'three/webgpu';

import { createThreeTestHandle } from '../support/three-handle.mjs';

const fixtures = {
  inter: ['inter-bitmap-16-32.font.glb', [16, 32]],
  amiri: ['amiri-bitmap-16-32.font.glb', [16, 32]],
  fredoka: ['fredoka-issue-216-bitmap-16.font.glb', [16]],
  cjk: ['noto-sans-cjk-showcase-bitmap-16-32.font.glb', [16, 32]],
  devanagari: ['noto-sans-devanagari-bitmap-16-32.font.glb', [16, 32]],
};
const loaded = new Map();

async function loadFont(name) {
  const existing = loaded.get(name);
  if (existing !== undefined) return existing;
  const [file, strikes] = fixtures[name];
  const bytes = await readFile(new URL(`../../../../benches/fixtures/rendering/${file}`, import.meta.url));
  const font = await loadGlyphFont({ baked: { bytes, ownership: 'copy' } }, bitmap({ strikes }));
  loaded.set(name, font);
  return font;
}

after(() => {
  for (const font of loaded.values()) font.dispose();
});

async function mount(testContext, fontName, text, properties = {}) {
  const three = await createThreeTestHandle(testContext);
  const scene = new THREE.Scene();
  const group = three.createTextGroup();
  const node = three.createText({ font: await loadFont(fontName), style: { fontSize: 16 }, text, ...properties });
  scene.add(group);
  group.add(node);
  scene.updateMatrixWorld(true);
  testContext.after(() => {
    node.dispose();
    group.dispose();
  });
  return node;
}

const down = (offset) => ({ offset, affinity: 'downstream' });
const up = (offset) => ({ offset, affinity: 'upstream' });

test('hitTest finds the nearest stop from anywhere and tells a line end from the next line start', async (t) => {
  const text = await mount(t, 'inter', 'aaaa bbbb cccc', {
    constraints: { width: { mode: 'exact', size: 50 } },
  });
  const lines = text.glyphs().lines;
  assert.equal(lines.length, 3);
  const y = (line) => lines[line].baseline - 1;
  assert.deepEqual(text.hitTest({ x: -100, y: -100 }), down(0));
  assert.deepEqual(text.hitTest({ x: 10_000, y: y(0) }), up(5), 'past the end of a wrapped line: its end');
  assert.deepEqual(text.hitTest({ x: -5, y: y(1) }), down(5), 'before the next line: its start');
  assert.deepEqual(text.hitTest({ x: 10_000, y: 10_000 }), up(14));
  // The two sides of the wrap are one offset and two carets.
  assert.equal(text.caret(up(5)).line, 0);
  assert.equal(text.caret(down(5)).line, 1);
  assert.throws(() => text.hitTest({ x: Number.NaN, y: 0 }), RangeError);
});

test('move steps logically, visually and by line with a goal column', async (t) => {
  const text = await mount(t, 'inter', 'aaaaaaaaaa\na\naaaaaaaaaa');
  assert.deepEqual(text.move(down(3), 'forward', 'grapheme').position, down(4));
  assert.deepEqual(text.move(down(3), 'left', 'grapheme').position, down(2));
  assert.deepEqual(text.move(down(3), 'forward', 'line').position, up(10));
  assert.deepEqual(text.move(down(3), 'backward', 'word').position, down(0));
  const column = text.caret(down(8)).rect.x;
  const first = text.move(down(8), 'down', 'line');
  assert.deepEqual(first, { position: up(12), goalX: column });
  assert.deepEqual(text.move(first.position, 'down', 'line', first.goalX), { position: down(21), goalX: column });
  assert.deepEqual(text.move(first.position, 'down', 'line').position, down(14), 'without the goal the column is lost');
  assert.throws(() => text.move(down(3), 'up', 'word'), RangeError);
  assert.throws(() => text.move(down(3), 'sideways', 'grapheme'), TypeError);
  assert.throws(() => text.move({ offset: 3, affinity: 'middle' }, 'forward', 'grapheme'), TypeError);
});

/** The offsets a caret rests at on its way through the text and back. */
function caretStops(text, length) {
  const walk = (from, direction) => {
    const stops = [from];
    for (;;) {
      const next = text.move(down(stops.at(-1)), direction, 'grapheme').position.offset;
      if (next === stops.at(-1)) return stops;
      stops.push(next);
    }
  };
  const stops = walk(0, 'forward');
  assert.deepEqual(walk(length, 'backward').reverse(), stops);
  return stops;
}

/**
 * Our one deliberate difference from Unicode 17: it leaves the conjuncts of these two scripts apart, and Chrome 159,
 * WebKit 26.5 and TextKit 2 move over them whole.
 */
const wholeConjuncts = {
  Kannada: { ಕ್ಷಿ: [0, 4], ಕನ್ನಡ: [0, 1, 4, 5], ಸ್ತ್ರೀ: [0, 6] },
  Punjabi: { ਪ੍ਰੇ: [0, 4], 'ਸ੍ਰੀ ਪੜ੍ਹ': [0, 4, 5, 6, 9] },
};

test('a caret stops at the grapheme boundaries of Intl.Segmenter and nowhere else', async (t) => {
  assert.equal(process.versions.unicode, '17.0', 'the Unicode version of our tables');
  const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });
  const expected = (text) => [...segmenter.segment(text)].map(({ index }) => index).concat(text.length);
  const texts = {
    inter: [
      'க்ஷி பக்கம் ஸ்ரீ தமிழ்', // Tamil
      'ක්ෂ ශ්‍රී ලංකා ක්‍ෂ', // Sinhala, with and without a joiner
      'ক্ষি বাংলা স্ত্রী', // Bengali
      'క్షి తెలుగు స్త్రీ', // Telugu
      'ക്ഷി മലയാളം സ്ത്രീ', // Malayalam
      'ક્ષિ ગુજરાતી સ્ત્રી', // Gujarati
      'ខ្មែរ ស្ត្រី', // Khmer
      'น้ำ ภาษาไทย กี่', // Thai
      '🇫🇷🇩🇪🇯 a\u200d👩‍🚀b 👍🏽',
      'fi office',
      '\u200fa 字\u200e字 \u200d👍', // Invisible characters the font has no glyph for
    ],
    cjk: ['字\u200e字'], // and one it has
    devanagari: ['क्षि हिन्दी स्त्री र्क'],
    amiri: ['لا سلام'],
  };
  for (const [font, samples] of Object.entries(texts)) {
    for (const sample of samples) {
      const text = await mount(t, font, sample);
      assert.deepEqual(caretStops(text, sample.length), expected(sample), sample);
    }
  }
  const known = { க்ஷி: [0, 2, 4], பக்கம்: [0, 1, 3, 4, 6], ක්‍ෂ: [0, 3, 4], क्षि: [0, 4], لا: [0, 1, 2] };
  for (const [sample, stops] of Object.entries(known)) assert.deepEqual(expected(sample), stops, sample);
  for (const samples of Object.values(wholeConjuncts)) {
    for (const [sample, stops] of Object.entries(samples)) {
      const text = await mount(t, 'inter', sample);
      assert.deepEqual(caretStops(text, sample.length), stops, sample);
      assert.notDeepEqual(expected(sample), stops, `${sample}: Unicode joins it now, so this list can go`);
    }
  }
});

test('move crosses a bidi run in x order and the boundary has a caret on each side', async (t) => {
  // abc, space, four Arabic letters, space, def.
  const text = await mount(t, 'amiri', 'abc سلام def');
  const walk = [down(0)];
  for (;;) {
    const next = text.move(walk.at(-1), 'right', 'grapheme').position;
    if (next.offset === walk.at(-1).offset && next.affinity === walk.at(-1).affinity) break;
    walk.push(next);
  }
  assert.deepEqual(walk, [
    down(0),
    down(1),
    down(2),
    down(3),
    up(4),
    down(7),
    down(6),
    down(5),
    down(4),
    down(9),
    down(10),
    down(11),
    up(12),
  ]);
  const xs = walk.map((position) => text.caret(position).rect.x);
  assert.ok(
    xs.every((x, index) => index === 0 || x > xs[index - 1]),
    `${xs}`,
  );
  const start = text.caret(down(4));
  assert.equal(start.level, 1);
  assert.deepEqual(start.secondary, text.caret(up(4)).rect);
  assert.ok(start.rect.x > text.caret(up(4)).rect.x, 'the run starts at its right edge');
  // A range across the boundary is two rectangles.
  assert.equal(text.rangeRects(2, 6).length, 2);
});

test('a refused offset says what, where and what is nearest', async (t) => {
  const text = await mount(t, 'inter', 'a\u{1f44d}\u{1f3fd}b');
  const refused = (call, expected) =>
    assert.throws(call, (error) => {
      assert.ok(error instanceof TextOffsetError);
      assert.equal(error.code, 'invalid-offset');
      assert.deepEqual(
        {
          method: error.method,
          argument: error.argument,
          offset: error.offset,
          reason: error.reason,
          textLength: error.textLength,
          before: error.before,
          after: error.after,
        },
        expected,
      );
      return true;
    });
  const inside = { offset: 3, reason: 'inside-grapheme', textLength: 6, before: 1, after: 5 };
  refused(() => text.caret(down(3)), { method: 'caret', argument: 'offset', ...inside });
  refused(() => text.move(up(3), 'forward', 'word'), { method: 'move', argument: 'offset', ...inside });
  refused(() => text.boundary(down(3), 'line'), { method: 'boundary', argument: 'offset', ...inside });
  refused(() => text.rangeRects(1, 3), { method: 'rangeRects', argument: 'end', ...inside });
  refused(() => text.replace(3, 5, 'x'), { method: 'replace', argument: 'start', ...inside });
  refused(() => text.replace(5, 1, 'x'), {
    method: 'replace',
    argument: 'end',
    offset: 1,
    reason: 'reversed',
    textLength: 6,
    before: 1,
    after: 1,
  });
  refused(() => text.caret(down(7)), {
    method: 'caret',
    argument: 'offset',
    offset: 7,
    reason: 'out-of-range',
    textLength: 6,
    before: 6,
    after: undefined,
  });
  refused(() => text.rangeRects(-1, 2), {
    method: 'rangeRects',
    argument: 'start',
    offset: -1,
    reason: 'out-of-range',
    textLength: 6,
    before: undefined,
    after: 0,
  });
  refused(() => text.caret(down(2.5)), {
    method: 'caret',
    argument: 'offset',
    offset: 2.5,
    reason: 'not-integer',
    textLength: 6,
    before: 1,
    after: 5,
  });
  assert.equal(
    (() => {
      try {
        text.replace(1, 3, 'x');
      } catch (error) {
        return error.message;
      }
    })(),
    'replace(): end 3 is inside a grapheme; nearest boundaries are 1 and 5 (UTF-16 code units of the source text)',
  );
  assert.equal(text.text, 'a\u{1f44d}\u{1f3fd}b', 'a refused replace changes nothing');
  assert.throws(() => text.replace(0, 1, 7), /insert must be a string/);
});

test('replace edits the text and spans follow it', async (t) => {
  const big = span({ fontSize: 24 });
  const text = await mount(t, 'inter', txt`ab${big`cd`}ef`);
  const sizes = () => [...text.glyphs().glyphFontSizes];
  assert.deepEqual(sizes(), [16, 16, 24, 24, 16, 16]);
  // Typing at the end of the span continues it; typing at its start does not.
  text.replace(4, 4, 'X');
  assert.equal(text.text, 'abcdXef');
  assert.deepEqual(sizes(), [16, 16, 24, 24, 24, 16, 16]);
  text.replace(2, 2, 'Y');
  assert.equal(text.text, 'abYcdXef');
  assert.deepEqual(sizes(), [16, 16, 16, 24, 24, 24, 16, 16]);
  // The edited text lays out exactly as the same text set whole.
  const fresh = await mount(t, 'inter', txt`abY${big`cdX`}ef`);
  assert.deepEqual([...text.glyphs().x], [...fresh.glyphs().x]);
  assert.deepEqual(text.rangeRects(0, 8), fresh.rangeRects(0, 8));
  // Deleting a span's whole text drops it; the rest shifts.
  text.replace(3, 6, '');
  assert.equal(text.text, 'abYef');
  assert.deepEqual(sizes(), [16, 16, 16, 16, 16]);
});
