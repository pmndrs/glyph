/** Bitmap color glyphs read from `sbix` and `CBDT` tables: every index and image format, repeats, and damage. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { readBitmapFont } from '../../dist/color/bitmap-font.js';

const u16 = (...values) => values.flatMap((value) => [(value >> 8) & 255, value & 255]);
const u32 = (...values) => values.flatMap((value) => [...u16(value >>> 16), ...u16(value & 0xffff)]);
const tag = (text) => [...text].map((letter) => letter.charCodeAt(0));
/** Only the header, which is all that is read. */
const png = (width, height, mark = 0) => [
  ...u32(0x89504e47, 0x0d0a1a0a, 13),
  ...tag('IHDR'),
  ...u32(width, height),
  mark,
];
const jpeg = (width, height) => [
  ...u16(0xffd8, 0xffe0, 4, 0, 0xffc4, 3),
  0,
  ...u16(0xffc2, 11),
  8,
  ...u16(height, width),
  3,
  0,
  0,
];

function font(tables) {
  const all = { head: [...Array(18).fill(0), ...u16(1000), ...Array(34).fill(0)], ...tables };
  const names = Object.keys(all);
  let at = 12 + names.length * 16;
  const directory = names.flatMap((name) => {
    const entry = [...tag(name), ...u32(0, at, all[name].length)];
    at += all[name].length;
    return entry;
  });
  return Uint8Array.from([...u32(0x10000), ...u16(names.length, 0, 0, 0), ...directory, ...Object.values(all).flat()]);
}

function sbix(strikes, flags = 1) {
  const parts = strikes.map(([pixels, ...glyphs]) => {
    const data = glyphs.map((glyph) =>
      glyph === undefined
        ? []
        : [...u16(glyph.left ?? 0, glyph.bottom ?? 0), ...tag(glyph.type ?? 'png '), ...glyph.data],
    );
    let offset = 4 + (glyphs.length + 1) * 4;
    const offsets = data.map((bytes) => (offset += bytes.length) - bytes.length);
    return [...u16(pixels, 72), ...u32(...offsets, offset), ...data.flat()];
  });
  let at = 8 + parts.length * 4;
  return [
    ...u16(1, flags),
    ...u32(parts.length, ...parts.map((part) => (at += part.length) - part.length)),
    ...parts.flat(),
  ];
}

const read = (tables, count = 8) => readBitmapFont(font(tables), 0, count);
const place = (record) => [...new Float32Array(record.buffer, 8, 4)].map(Math.round);
const refused = (pattern) => (error) =>
  pattern.test(error.message) && /format-unavailable|artifact-invalid/.test(error.code);

test('an sbix glyph takes the smallest strike that is large enough, else the largest that has it', () => {
  const at = (pixels) => ({ data: png(pixels, pixels, pixels) });
  const source = read({
    sbix: sbix([
      [32, at(32), at(32), at(32)],
      [160, at(160), undefined, at(160)],
      [128, at(128), undefined, undefined],
      [64, at(64), at(64), undefined],
    ]),
  });
  assert.deepEqual(
    [0, 1, 2].map((glyph) => new Float32Array(source.glyph(glyph).buffer)[10]),
    [128, 64, 160],
  );
  assert.equal(source.image(1).at(-1), 64);
});

test('an sbix glyph may repeat another, plain or mirrored', () => {
  const source = read({
    sbix: sbix([
      [
        100,
        { data: png(50, 100), left: 10, bottom: 0xffec },
        { type: 'dupe', data: u16(0) },
        { type: 'flip', data: u16(0), left: 3 },
      ],
    ]),
  });
  const [own, dupe, flip] = [0, 1, 2].map((glyph) => source.glyph(glyph));
  assert.deepEqual(place(own), [100, -200, 600, 800]);
  assert.deepEqual(place(dupe), [0, 0, 500, 1000]);
  assert.deepEqual(place(flip), [30, 0, 530, 1000]);
  assert.deepEqual(
    [own, dupe, flip].map((record) => [record[6], record[7]]),
    [
      [0, 0],
      [0, 0],
      [2, 0],
    ],
  );
});

test('what an sbix table holds and is not drawn is refused by name', () => {
  const only = (glyph, flags) => () => read({ sbix: sbix([[100, glyph]], flags) }).glyph(0);
  assert.throws(only({ type: 'tiff', data: png(4, 4) }), refused(/glyph 0 is an sbix graphic of type "tiff"/));
  assert.throws(only({ data: png(4, 4) }, 3), refused(/outlines over its sbix images/));
  assert.throws(only({ data: png(4000, 4) }), refused(/4000 by 4 pixels/));
  assert.throws(only({ data: [1, 2, 3] }), refused(/neither PNG nor JPEG/));
  assert.throws(only({ type: 'dupe', data: u16(0) }), refused(/type "dupe"/));
  assert.throws(only({ type: 'dupe', data: u16(700) }), refused(/repeats glyph 700/));
});

test('CBDT glyphs are found through every index format and read in every image format', () => {
  const [width, height, left, top] = [30, 40, 5, 0xf6];
  const small = [height, width, left, top, 33];
  const big = [...small, 0, 0, 0];
  const data = (format) => {
    const image = png(width, height);
    const measures = { 17: small, 18: big, 19: [] }[format];
    return [...measures, ...u32(image.length), ...image];
  };
  const index = {
    1: (size) => u32(0, size, size * 2),
    2: (size) => [...u32(size), ...big],
    3: (size) => u16(0, size, size * 2),
    4: (size) => [...u32(2), ...u16(4, 0, 5, size, 0, size * 2)],
    5: (size) => [...u32(size), ...big, ...u32(2), ...u16(4, 5)],
  };
  for (const [indexFormat, format] of [
    [1, 17],
    [1, 18],
    [2, 19],
    [3, 17],
    [4, 18],
    [5, 19],
  ]) {
    const image = data(format);
    const CBDT = [...u16(3, 0), ...image, ...image];
    const subtable = [...u16(indexFormat, format), ...u32(4), ...index[indexFormat](image.length)];
    const list = [...u16(4, 5), ...u32(8), ...subtable];
    const strike = [...u32(56, list.length, 1, 0), ...Array(24).fill(0), ...u16(4, 5), 100, 100, 32, 1];
    const source = read({ CBLC: [...u16(3, 0), ...u32(1), ...strike, ...list], CBDT });
    for (const glyph of [4, 5]) {
      assert.deepEqual(place(source.glyph(glyph)), [50, -500, 350, -100], `index ${indexFormat}, image ${format}`);
      assert.equal(source.image(glyph).length, png(width, height).length);
    }
    assert.equal(source.glyph(3), undefined);
    assert.equal(source.glyph(6), undefined);
  }
});

test('JPEG images state their size too', () => {
  const source = read({ sbix: sbix([[100, { type: 'jpg ', data: jpeg(20, 10) }]]) });
  assert.deepEqual(place(source.glyph(0)), [0, 0, 200, 100]);
});

test('a font cut short anywhere is refused and never read past its end', () => {
  const whole = font({ sbix: sbix([[100, { data: png(20, 10) }, { type: 'dupe', data: u16(0) }]]) });
  for (let length = 0; length < whole.length; length += 1) {
    try {
      const source = readBitmapFont(whole.slice(0, length), 0, 2);
      source?.glyph(0);
      source?.glyph(1);
    } catch (error) {
      assert.match(error.code ?? String(error), /artifact-invalid|format-unavailable/, `${length} bytes`);
    }
  }
});

test('a font without bitmaps has no source', () => {
  assert.equal(read({}), undefined);
});
