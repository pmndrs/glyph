// A space, a tab and an ideographic space hang behind the end of their line, as in browsers: they take no room there and
// no line starts with them. Word spacing and justification go to a space, a tab and a no-break space.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { loadFont } from '../../dist/loader.js';
import { createThreeTestHandle } from '../support/three-handle.mjs';

async function layout(t, name = 'inter') {
  const three = await createThreeTestHandle(t);
  const url = new URL(`../../../../benches/fixtures/rendering/${name}-bitmap-16-32.font.glb`, import.meta.url);
  const font = await loadFont({ baked: { bytes: await readFile(url) } }, bitmap({ strikes: [16, 32] }));
  t.after(() => font.dispose());
  return (text, width, properties) => {
    const constraints = width === undefined ? {} : { width: { mode: 'exact', size: width } };
    const node = three.createText({ font, text, constraints, ...properties });
    t.after(() => node.dispose());
    return node.glyphs();
  };
}

test('the space after a word that is wider than its line stays behind the word', async (t) => {
  const lay = await layout(t);
  assert.deepEqual([...lay('aa WWWW bb', 30).lineTextStarts], [0, 3, 4, 5, 6, 8]);
  assert.deepEqual([...lay('a W b', 10).lineTextStarts], [0, 2, 4]);
  assert.deepEqual([...lay('a W b', 10, { layout: { wrap: 'character' } }).lineTextStarts], [0, 2, 4]);
});

for (const [name, space] of [
  ['a space', ' '],
  ['a tab', '\t'],
  ['an ideographic space', '\u3000'],
]) {
  test(`${name} after a space does not start a line`, async (t) => {
    const lay = await layout(t);
    assert.deepEqual([...lay(`aaaaaa ${space})`, 56).lineTextStarts], [0, 8]);
    assert.deepEqual([...lay(`M ${space}`, 10).lineTextStarts], [0]);
  });
}

// Source Serif moves the T closer to the space, so both sides are shaped again where the line breaks between them.
// By letters, the first line has room for the T as well.
for (const [wrap, second] of [
  ['word', 4],
  ['character', 5],
]) {
  test(`a line breaks behind a space that is kerned with the next letter, wrap ${wrap}`, async (t) => {
    const lay = await layout(t, 'source-serif-4');
    const lines = (text, width) => [...lay(text, width, { layout: { wrap } }).lineTextStarts];
    assert.deepEqual(lines('e T', 15.75), [0, 2]);
    assert.deepEqual(lines('rd  To', 38.5), [0, second]);
  });
}

for (const [name, text, room] of [
  ['a space', 'nn mmmmmm', 0],
  ['a space with a mark', 'nn \u0301', 0],
  ['a tab', 'nn\tmmmmmm', 0],
  ['an ideographic space', 'nn\u3000mmmmmm', 0],
  ['an em space', 'nn\u2003mmmmmm', 16],
]) {
  test(`${name} at a line's end takes ${room} px`, async (t) => {
    const view = (await layout(t))(text, 100, { layout: { align: 'end' } });
    assert.ok(Math.abs(100 - (view.x[1] + view.glyphAdvances[1]) - room) < 0.1);
  });
}

test('an ideographic space between two words that fill their lines makes two lines', async (t) => {
  const lay = await layout(t);
  assert.equal(lay('nnnn\u3000nnnn', Math.ceil(lay('nnnn').contentWidth)).lineTextStarts.length, 2);
});

for (const [name, space, wide] of [
  ['a space', ' ', 10],
  ['a tab', '\t', 10],
  ['a no-break space', '\u00a0', 10],
  ['an ideographic space', '\u3000', 0],
  ['an em space', '\u2003', 0],
]) {
  test(`word spacing of 10 px makes ${name} ${wide} px wider`, async (t) => {
    const lay = await layout(t);
    const width = (wordSpacing) => lay(`n${space}n`, undefined, { style: { wordSpacing } }).contentWidth;
    assert.ok(Math.abs(width(10) - width(0) - wide) < 0.1);
  });
}

test('justification widens a no-break space', async (t) => {
  const lay = await layout(t);
  const second = (align) => lay(`n\u00a0n ${'n'.repeat(20)}`, 200, { layout: { align } }).x[2];
  assert.ok(second('justify') > second('start') + 100);
});

for (const [text, wrap] of [
  ['nn nn nn', 'word'],
  ['nn nn nn\nn', 'word'],
  ['nn nn nn', 'character'],
]) {
  test(`a last line that fits only with narrower spaces is drawn with them: ${JSON.stringify(text)}, ${wrap}`, async (t) => {
    const lay = await layout(t);
    const layoutOptions = { align: 'justify', justify: { minWordSpaceRatio: 0.5 }, wrap };
    const natural = lay('nn nn nn').contentWidth;
    const end = (room) => {
      const { x, glyphAdvances } = lay(text, natural + room, { layout: layoutOptions });
      return x[7] + glyphAdvances[7];
    };
    assert.ok(Math.abs(end(-2) - (natural - 2)) < 0.1, `${end(-2)} of ${natural - 2}`);
    assert.ok(Math.abs(end(20) - natural) < 0.1, 'a last line with room to spare is not stretched');
  });
}

test('without wrapping no line shrinks its spaces', async (t) => {
  const lay = await layout(t);
  const at = (layoutOptions) => [...lay('nn nn', 30, { layout: { wrap: 'none', ...layoutOptions } }).x];
  assert.deepEqual(at({ align: 'justify', justify: { minWordSpaceRatio: 0.5 } }), at({}));
});

test('justification does not stretch spaces that word spacing made negative', async (t) => {
  const lay = await layout(t);
  const style = { wordSpacing: -10 };
  const width = lay('nn nn', undefined, { style }).contentWidth + 30;
  const at = (align) => [
    ...lay('nn nn', width, { style, layout: { align, justify: { maxWordSpaceRatio: 2 }, lastLine: 'justify' } }).x,
  ];
  assert.deepEqual(at('justify'), at('start'));
});

test('a word that is wider than its line breaks inside, also right before a newline', async (t) => {
  const lay = await layout(t);
  const room = lay('nnn').contentWidth + 1;
  for (const end of ['', ' n', '\nn']) {
    assert.deepEqual([...lay(`nnnnn${end}`, room).lineTextStarts].slice(0, 2), [0, 3], JSON.stringify(end));
  }
});

// Inter shapes the closing parenthesis together with what follows, across each of these characters.
test('a line ends behind every character that allows a break and draws nothing', async (t) => {
  const lay = await layout(t);
  const starts = (character, width = 38) => [...lay(`(12)${character}apples`, width).lineTextStarts].slice(0, 2);
  for (const code of [0x20, 0xad, 0x2000, 0x2002, 0x2006, 0x2008, 0x2009, 0x200a, 0x200b, 0x205f, 0x3000])
    assert.deepEqual(starts(String.fromCharCode(code)), [0, 5], `U+${code.toString(16)}`);
  // Inter has no ogham space mark and draws a box for it, which needs its room.
  assert.deepEqual(starts('\u1680', 60), [0, 5]);
  // Where no break is allowed, the word parts where it leaves its line: with this room behind its "a".
  for (const code of [0xa0, 0x2007, 0x202f, 0x2060])
    assert.notDeepEqual(starts(String.fromCharCode(code), 50), [0, 5], `U+${code.toString(16)}`);
});
