import assert from 'node:assert/strict';
import test, { after } from 'node:test';

import { GlyphInputError, span, txt, bitmap } from '@pmndrs/glyph';

import { createFontCache, timeout } from '../support/text-mutation-lanes.mjs';
import { createThreeTestHandle } from '../support/three-handle.mjs';

const bitmap16 = bitmap({ strikes: [16] });
const fonts = createFontCache({ inter: { file: 'inter-bitmap-16.font.glb', raster: bitmap16 } });
after(() => fonts.dispose());

test('raw offset spans are rejected where the caller writes them', { timeout }, async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await fonts.load('inter');
  const raw = [{ start: 0, end: 3, style: { color: '#ff2f00' } }];
  assert.throws(
    () => three.createText({ font, text: 'abcdef', spans: raw }),
    /cannot declare raw spans; compose formatted text with txt and span/,
  );

  const node = three.createText({ font, text: 'abcdef' });
  try {
    assert.throws(() => node.set({ spans: raw }), /cannot declare raw spans; compose formatted text with txt and span/);
    assert.equal(node.text, 'abcdef', 'a rejected structural update leaves desired text unchanged');
  } finally {
    node.dispose();
  }
});

test('Three rejects a later invalid range before processing an earlier span style', { timeout }, async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await fonts.load('inter');

  assert.throws(
    () =>
      three.createText({
        font,
        text: {
          text: 'abcd',
          spans: [
            { start: 0, end: 2, style: { fontSize: 0 } },
            { start: 3, end: 5 },
          ],
        },
      }),
    (error) =>
      error instanceof GlyphInputError &&
      error.cause instanceof RangeError &&
      error.path.join('.') === 'text.spans' &&
      error.message === 'span 1 covers [3, 5) outside text of length 4',
  );
});

test(
  'span validation preserves canonical order, duplicate selection, and overlap precedence',
  { timeout },
  async (t) => {
    const three = await createThreeTestHandle(t);
    const font = await fonts.load('inter');
    const node = three.createText({ font, text: 'stable' });
    const text = 'abcdefgh';
    const cases = [
      {
        name: 'canonical',
        ranges: [
          [0, 2],
          [3, 6],
        ],
      },
      {
        name: 'reversed',
        ranges: [
          [3, 6],
          [0, 2],
        ],
      },
      {
        name: 'nested',
        ranges: [
          [0, 6],
          [1, 4],
          [2, 3],
        ],
      },
      {
        name: 'zero-length',
        ranges: [
          [0, 0],
          [0, 2],
          [2, 2],
        ],
      },
      {
        name: 'multiple duplicate groups select the earliest second input',
        ranges: [
          [4, 6],
          [0, 2],
          [4, 6],
          [0, 2],
        ],
        error: 'span 2 duplicates span 0 over [4:6)',
      },
      {
        name: 'crossing beats an earlier duplicate pair',
        ranges: [
          [0, 3],
          [2, 4],
          [0, 3],
        ],
        error: 'span 1 [2, 4) partially overlaps span 2; spans must nest or be disjoint',
      },
    ];
    let acceptedText = 'stable';
    try {
      for (const { name, ranges, error } of cases) {
        const spans = ranges.map(([start, end]) => ({ start, end }));
        const originalRecords = spans.slice();
        const originalOrder = spans.map(({ start, end }) => [start, end]);
        const input = { text, spans };
        if (error === undefined) {
          node.set({ text: input });
          acceptedText = text;
        } else {
          assert.throws(
            () => node.set({ text: input }),
            (cause) => cause instanceof GlyphInputError && cause.message === error,
            name,
          );
          assert.equal(node.text, acceptedText, `${name} leaves the accepted text unchanged`);
        }
        assert.deepEqual(
          spans.map(({ start, end }) => [start, end]),
          originalOrder,
          `${name} leaves caller span order unchanged`,
        );
        assert.equal(input.spans, spans, `${name} retains the caller array identity`);
        assert.ok(
          spans.every((entry, index) => entry === originalRecords[index]),
          `${name} retains span identities`,
        );
      }
    } finally {
      node.dispose();
    }
  },
);

test('bounded span permutations agree with pairwise range validity', { timeout }, async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await fonts.load('inter');
  const node = three.createText({ font, text: 'stable' });
  let acceptedText = 'stable';
  let seed = 0x63d4a91b;
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed;
  };
  const pairwiseValid = (spans) => {
    for (let leftIndex = 0; leftIndex < spans.length; leftIndex++) {
      const left = spans[leftIndex];
      for (let rightIndex = leftIndex + 1; rightIndex < spans.length; rightIndex++) {
        const right = spans[rightIndex];
        const duplicate = left.start === right.start && left.end === right.end;
        const overlap = left.start < right.end && right.start < left.end;
        const nested =
          (left.start <= right.start && right.end <= left.end) || (right.start <= left.start && left.end <= right.end);
        if (duplicate || (overlap && !nested)) return false;
      }
    }
    return true;
  };

  try {
    for (let caseIndex = 0; caseIndex < 32; caseIndex++) {
      const count = 2 + (next() % 4);
      const ranges = Array.from({ length: count }, () => {
        const start = next() % 7;
        return [start, start + 1 + (next() % (8 - start))];
      });
      for (let permutation = 0; permutation < 3; permutation++) {
        const orderedRanges = ranges.slice();
        for (let index = orderedRanges.length - 1; index > 0; index--) {
          const other = next() % (index + 1);
          [orderedRanges[index], orderedRanges[other]] = [orderedRanges[other], orderedRanges[index]];
        }
        const spans = orderedRanges.map(([start, end]) => ({ start, end }));
        const originalRecords = spans.slice();
        const originalOrder = spans.map(({ start, end }) => [start, end]);
        const text = `permutation-${caseIndex}-${permutation}`;
        const input = { text, spans };
        if (pairwiseValid(spans)) {
          node.set({ text: input });
          acceptedText = text;
          assert.equal(node.text, text);
        } else {
          assert.throws(() => node.set({ text: input }), GlyphInputError);
          assert.equal(node.text, acceptedText, 'invalid range sets leave the last accepted text unchanged');
        }
        assert.deepEqual(
          spans.map(({ start, end }) => [start, end]),
          originalOrder,
          'validation leaves caller span order unchanged',
        );
        assert.equal(input.spans, spans, 'validation retains the caller array identity');
        assert.ok(
          spans.every((entry, index) => entry === originalRecords[index]),
          'validation retains span identities',
        );
      }
    }
  } finally {
    node.dispose();
  }
});

test('a malformed feature range throws while constructing its structural span', { timeout }, () => {
  assert.throws(
    () => span({ features: [{ tag: 'liga', value: 1, start: 3, end: 1 }] }),
    (error) => error instanceof RangeError && /span style feature 0 end must not precede start/.test(error.message),
  );
});

test('structural span styles own nested caller data when the tag is authored', { timeout }, async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await fonts.load('inter');
  const feature = { tag: 'liga', value: 0, start: 0, end: 3 };
  const style = { features: [feature], color: '#ff2f00' };
  const tag = span(style);
  feature.end = 30;
  style.features.push({ tag: 'bad' });
  style.color = '#00ff00';
  const document = txt`${tag`abc`}`;
  assert.deepEqual(document.spans[0].style, {
    features: [{ tag: 'liga', value: 0, start: 0, end: 3 }],
    color: '#ff2f00',
  });
  assert.ok(Object.isFrozen(document.spans[0].style.features[0]));
  const node = three.createText({ font, text: document });
  try {
    const before = node.measure();
    assert.throws(() => node.set({ text: txt`${tag`ab`}` }), /must stay inside \[0, 2\)/u);
    assert.equal(node.text, 'abc');
    assert.deepEqual(node.measure(), before, 'rejected range edits leave prepared measurement unchanged');
  } finally {
    node.dispose();
  }
});

test('recomposing a styled fragment validates absolute feature ranges in its new scope', { timeout }, () => {
  const fragment = span({ features: [{ tag: 'liga', start: 0, end: 2 }] })`ab`;
  assert.doesNotThrow(() => txt`${fragment}`);
  assert.throws(() => txt`prefix ${fragment}`, /must stay inside \[7, 9\)/u);
  assert.throws(() => txt`${span({ features: [{ tag: 'liga', start: 6 }] })`abc`}`, /must stay inside \[0, 3\)/u);
  assert.throws(() => txt`prefix ${span({ features: [{ tag: 'liga', end: 1 }] })`ab`}`, /must stay inside \[7, 9\)/u);
});
