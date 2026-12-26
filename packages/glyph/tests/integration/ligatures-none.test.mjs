// `ligatures: 'none'` stands for the features `liga`, `clig` and `calt` turned off.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { bitmap, span, TextStyle, txt } from '@pmndrs/glyph';

import { loadFont } from '../../dist/loader.js';
import { createThreeTestHandle } from '../support/three-handle.mjs';

test('ligatures: none parts the letters a font joins, and spans can join them again', async (t) => {
  const three = await createThreeTestHandle(t);
  const url = new URL('../../../../benches/fixtures/rendering/source-serif-4-bitmap-16.font.glb', import.meta.url);
  const font = await loadFont({ baked: { bytes: await readFile(url) } }, bitmap({ strikes: [16] }));
  t.after(() => font.dispose());
  const glyphs = (text, style) => {
    const node = three.createText({ font, text, style: { fontSize: 16, ...style } });
    t.after(() => node.dispose());
    return [...node.glyphs().glyphIds];
  };
  const off = ['liga', 'clig', 'calt'].map((tag) => ({ tag, value: 0 }));
  const parted = glyphs('fi', { features: off });
  const joined = glyphs('fi');
  assert.deepEqual([joined.length, parted.length], [1, 2]);

  assert.deepEqual(glyphs('fi', { ligatures: 'none' }), parted);
  assert.deepEqual(glyphs('fi', { ligatures: 'normal' }), joined);
  // A feature named beside it wins.
  assert.deepEqual(glyphs('fi', { ligatures: 'none', features: [{ tag: 'liga' }] }), joined);
  // Within its range only.
  const second = glyphs('fi fi', { ligatures: 'none', features: [{ tag: 'liga', start: 3, end: 5 }] });
  assert.deepEqual(second, [...parted, ...glyphs(' '), ...joined]);
  // A span takes the setting of the text around it, or its own.
  const inner = (style) => glyphs(txt`fi${span(style)`fi`}`, { ligatures: 'none' });
  assert.deepEqual(inner({ fontSize: 15 }), [...parted, ...parted]);
  assert.deepEqual(inner({ ligatures: 'normal' }), [...parted, ...joined]);

  const node = three.createText({ font, text: 'fi', style: { fontSize: 16 } });
  t.after(() => node.dispose());
  node.style = { fontSize: 16, ligatures: 'none' };
  assert.deepEqual([...node.glyphs().glyphIds], parted);
  node.style = { fontSize: 16 };
  assert.deepEqual([...node.glyphs().glyphIds], joined);

  assert.throws(() => TextStyle.create({ code: { ligatures: 'off' } }), /ligatures/);
});
