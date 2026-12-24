/** Nested Vue `<Text>` VNodes flatten into one string plus ordered inherited spans without mounting; the walker sees the same VNode shapes the template compiler and `h()` produce. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { Comment, Fragment, h } from 'vue';

import { flattenVueText } from '../../dist/vue/internal/flatten-slots.js';

const TextComponent = { name: 'GlyphVueTextFixture' };
const Foreign = { name: 'Foreign' };
const fontFaceSelection = { face: { disposed: false }, format: 'msdf' };
const options = {
  isText: (type) => type === TextComponent,
  resolveFont: (selection) => (selection === 'Inter' ? fontFaceSelection : selection),
  namedFontFaces: (value) => (value === fontFaceSelection ? [value] : []),
};

test('fragments and nested arrays flatten while comments are skipped', () => {
  const result = flattenVueText([h(Fragment, null, ['a', ['b', h(Comment, null, 'v-if placeholder')]]), 'c'], options);
  assert.equal(result.text, 'abc');
});

test('numbers are text, and the values a conditional leaves behind are nothing', () => {
  assert.equal(flattenVueText(['a', 1, null, undefined, false, true, 'b'], options).text, 'a1b');
});

test('a nested Text passes its font and material to the Text inside it', () => {
  const material = () => undefined;
  const result = flattenVueText(
    [h(TextComponent, { font: 'Inter', material }, { default: () => [h(TextComponent, null, 'x')] })],
    options,
  );
  assert.equal(result.spans.length, 2);
  for (const span of result.spans) {
    assert.equal(span.font, fontFaceSelection);
    assert.equal(span.material, material);
  }
});

test('a nested Text without style, font, or material contributes text but no span', () => {
  const result = flattenVueText([h(TextComponent, null, ['plain'])], options);
  assert.equal(result.text, 'plain');
  assert.deepEqual(result.spans, []);
});

test('an empty nested Text contributes no span even when styled', () => {
  const result = flattenVueText(['a', h(TextComponent, { textStyle: { color: '#ff0000' } }), 'b'], options);
  assert.equal(result.text, 'ab');
  assert.deepEqual(result.spans, []);
});

test('nested string fonts resolve once through the resolver and are collected', () => {
  const result = flattenVueText(
    [h(TextComponent, { font: 'Inter' }, 'one'), h(TextComponent, { font: 'Inter' }, 'two')],
    options,
  );
  assert.deepEqual(result.fontFaces, [fontFaceSelection]);
  assert.equal(result.spans.length, 2);
  assert.equal(result.spans[0].font, fontFaceSelection);
  assert.equal(result.spans[1].font, fontFaceSelection);
});

test('key and ref props on a nested Text are not treated as box properties', () => {
  const result = flattenVueText(
    [h(TextComponent, { key: 'k', ref: 'r', textStyle: { color: '#ff0000' } }, 'x')],
    options,
  );
  assert.deepEqual(result.spans, [{ start: 0, end: 1, style: { color: '#ff0000' } }]);
});

test('a box property on a nested Text throws and names the camel-cased property', () => {
  assert.throws(
    () => flattenVueText([h(TextComponent, { position: [1, 2, 3] }, 'x')], options),
    /nested Vue Text cannot use the box property position/,
  );
  assert.throws(
    () => flattenVueText([h(TextComponent, { 'raster-pixel-ratio': 2 }, 'x')], options),
    /nested Vue Text cannot use the box property rasterPixelRatio/,
  );
});

test('a foreign component or a plain object child throws', () => {
  for (const child of [h(Foreign, null, 'x'), {}]) {
    assert.throws(
      () => flattenVueText([child], options),
      /Vue Text children must be text, numbers, arrays, or nested Text components/,
    );
  }
});
