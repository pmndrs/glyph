import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { commandOf, contentsOf, featuresOf, rangesOf, refusal, sizesOf } from '../src/bake-file.js';

const read = (path: string): Uint8Array => Uint8Array.from(readFileSync(new URL(path, import.meta.url)));
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

test('takes a font and says why it does not take anything else', () => {
  assert.equal(refusal(read('../assets/one-letter.ttf')), undefined);
  assert.equal(refusal(bytes('OTTO')), undefined);
  assert.match(refusal(read('../assets/hebrew.font.glb'))!, /baked already/u);
  assert.match(refusal(bytes('wOF2'))!, /WOFF/u);
  for (const other of ['', 'x', '<!doctype html>', '%PDF']) assert.match(refusal(bytes(other))!, /not a font/u);
});

test('reads characters, features and sizes as they are typed', () => {
  assert.equal(rangesOf('  '), undefined);
  assert.deepEqual(rangesOf('U+0020-007E, u+e9 U+0600-U+06FF'), [
    { start: 0x20, end: 0x7e },
    { start: 0xe9, end: 0xe9 },
    { start: 0x600, end: 0x6ff },
  ]);
  for (const wrong of ['a-z', 'U+7E-20', 'U+110000', 'U+']) assert.throws(() => rangesOf(wrong), /not a range/u);
  assert.equal(featuresOf(''), undefined);
  assert.deepEqual(featuresOf('*, -liga ss01'), ['*', '-liga', 'ss01']);
  for (const wrong of ['kerning', 'smcp *']) assert.throws(() => featuresOf(wrong), /not a feature/u);
  assert.deepEqual(sizesOf('16, 32 16'), [16, 32]);
  for (const wrong of ['', '0', '12.5', 'big', '300']) assert.throws(() => sizesOf(wrong), /size/iu);
});

test('says what a baked font holds, down to nearly all of its bytes', () => {
  for (const [name, part] of [
    ['hebrew', 'Slug'],
    ['code', 'MSDF'],
    ['pixels', 'Bitmap'],
  ] as const) {
    const file = read(`../assets/${name}.font.glb`);
    const { bytes: all, glyphs, parts } = contentsOf(file);
    assert.equal(all, file.length);
    assert.ok(glyphs > 20);
    assert.deepEqual(
      parts.map(([one]) => one),
      ['Shaping', part],
    );
    const held = parts.reduce((sum, [, size]) => sum + size, 0);
    assert.ok(held < all && held > all * 0.8, `${name}: ${held} of ${all}`);
  }
});

test('writes the command for the same file, and a name cannot break out of it', () => {
  const wish = { slug: true, msdf: false, bitmap: false, sizes: '', ranges: '', features: '' };
  assert.equal(
    commandOf('A.ttf', 'A.font.glb', wish),
    'npx glyph bake --input A.ttf --output A.font.glb --compression none --slug',
  );
  const all = commandOf("It's $(x).ttf", 'b.glb', {
    slug: false,
    msdf: true,
    bitmap: true,
    sizes: '16 32',
    ranges: 'U+20-7e U+e9',
    features: '*, -liga',
  });
  assert.ok(all.includes(`--input 'It'\\''s $(x).ttf'`));
  assert.ok(all.endsWith("--msdf --bitmap 16,32 --unicodes U+0020-007E,U+00E9-00E9 --layout-features '*,-liga'"));
});
