// Every mark without a letter gets a dotted circle, whatever stands between it and the last one. HarfBuzz tells such
// marks apart by a syllable serial that repeats every 15 syllables, so it leaves out the circle of a mark that stands 15
// syllables after another. An edit between the two then adds or drops a circle far from the edited text.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { after as afterAll } from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { loadFont } from '../../dist/loader.js';
import { createThreeTestHandle } from '../support/three-handle.mjs';

const bytes = await readFile(
  new URL('../../../../benches/fixtures/rendering/noto-sans-devanagari-bitmap-16.font.glb', import.meta.url),
);
const font = await loadFont({ baked: { bytes } }, bitmap({ strikes: [16] }));
afterAll(() => font.dispose());

const glyphIds = (node) => [...node.glyphs().glyphIds];

function assertEditEqualsFresh(three, before, after, message) {
  const create = (text) =>
    three.createText({
      font,
      text,
      style: { fontSize: 16 },
      layout: { wrap: 'word' },
      constraints: { width: { mode: 'exact', size: 400 } },
    });
  const edited = create(before);
  const fresh = create(after);
  try {
    edited.glyphs();
    edited.text = after;
    assert.deepEqual(glyphIds(edited), glyphIds(fresh), message);
  } finally {
    edited.dispose();
    fresh.dispose();
  }
}

// Text before the edit, inserted text, text after it. Each was shrunk from a random edit that failed.
const inserts = [
  ['', '\u094d', ' \u0928\u092e\u0938 \u0926 \u0930\u0915\u0915 \u0939\u0964 \u093f\n'],
  ['\n\u093f\u0937\u0964 \u0964 \u0915\u094d\u0937\u0939\u0928\u094d\u0926\u0930 \u0915\u0964 ', ' \u093f', ''],
  ['\n\u093f\u0937\u0964 \u0964 \u0915\u094d\u0937\u0939\u0928\u094d\u0926\u0930 \u0915\u0964  ', '\u094d\u093f', ''],
  [
    '\n\u094d\u0928\u0915\u0964 \u0964 \u0915\u094d\u0937\u0939\u0928\u094d\u0926\u0930 \u0915\u0964  \u093f',
    '\u0930\u094d',
    '',
  ],
  [
    '\n\u093f\u0937\u0964 \u0964 \u0915\u094d\u0937\u0939\u0928\u094d\u0926\u0930 \u0915\u0964  ',
    '\u094d\u0939\u093f\u0928\u094d\u0926\u0940 ',
    '',
  ],
  ['\n\u094d\u0928\u092e\u0964 \u0964 \u0915\u094d\u0937\u0939\u0928\u094d\u0926\u0930 \u0915\u0964  \u0940', '  ', ''],
  [
    '\u093f\u0926 \u0939',
    '\u0928\u092e\u0938\u094d\u0924\u0947 ',
    ' \u0915\u094d\u0937\u0915  \u0915\u094d\u0937 \u093f \u0938\u094d\u0924',
  ],
];

test('an edit draws the dotted circles that the new text has', async (t) => {
  const three = await createThreeTestHandle(t);
  for (const [index, [before, inserted, rest]] of inserts.entries()) {
    assertEditEqualsFresh(three, before + rest, before + inserted + rest, `case ${index}`);
  }
});

test('random edits of Hindi text with stray marks equal the new text', async (t) => {
  const three = await createThreeTestHandle(t);
  let seed = 11;
  const random = (below) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return (seed >> 8) % below;
  };
  const words =
    'सभी मनुष्यों को गौरव और अधिकारों के मामले में जन्मजात स्वतन्त्रता और समानता प्राप्त है उन्हें बुद्धि और अन्तरात्मा की देन प्राप्त है'.split(
      ' ',
    );
  for (const marks of [0, 1, 2, 4]) {
    for (let step = 0; step < 200; step += 1) {
      const before = Array.from({ length: 40 }, () => words[random(words.length)]);
      for (let mark = 0; mark < marks; mark += 1) before.splice(random(before.length), 0, '\u093f');
      const after = [...before];
      const at = random(before.length);
      if (random(2) === 0) after.splice(at, 1);
      else after.splice(at, 0, words[random(words.length)]);
      assertEditEqualsFresh(three, before.join(' '), after.join(' '), `${marks} marks, step ${step}`);
    }
  }
});

test('a mark without a letter keeps its dotted circle at every distance from the last one', async (t) => {
  const three = await createThreeTestHandle(t);
  const shape = (text) => {
    const node = three.createText({ font, text, style: { fontSize: 16 } });
    try {
      return glyphIds(node);
    } finally {
      node.dispose();
    }
  };
  const mark = shape('\u093e');
  assert.equal(mark.length, 2);
  for (let stops = 1; stops <= 30; stops += 1) {
    const between = '.'.repeat(stops);
    assert.deepEqual(shape(`\u093e${between}\u093e`), [...mark, ...shape(between), ...mark], `${stops} full stops`);
  }
});
