// Packs what layout, segmentation and shaping know of characters into one file for the `unicode` crate, and
// writes the constants by which layout and segmentation read it.
//
// usage: node scripts/generate-unicode-data.mjs [--check] [<source of HarfBuzz>]
//
// Shaping follows the Unicode of HarfBuzz, layout and segmentation Unicode 17. Without the source of HarfBuzz
// what shaping reads stays as the file has it; tests compare that to the library. The file has LEB128 numbers:
//   scripts        count, tags
//   sets           count, and for each its size and scripts
//   two planes     counts of rows and of runs, lengths of runs, and their rows, each as its place among the
//                  latest; then the rows, one column after another
//   mirrors        count, characters as gaps, distances to what they mirror
//   brackets       count, characters as gaps, distances to the opening one doubled, and one more if they
//                  open
//   pairs          count, characters as gaps, first halves as distances, second halves doubled, and one more
//                  if they compose again
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

import { EastAsianWidth } from '@cto.af/linebreak';
import { LineBreak, names as lineNames } from '@cto.af/linebreak/lib/LineBreak.js';
import { resolve } from '@cto.af/linebreak/lib/state.js';

const require = createRequire(import.meta.url);
const arguments_ = process.argv.slice(2);
const check = arguments_.includes('--check');
const harfbuzz = arguments_.find((argument) => argument !== '--check');
const LIMIT = 0x11_0000;
const packed = new URL('../rust/unicode/src/unicode.bin', import.meta.url);
const crate = new URL('../../../vendor/unicode-segmentation/src/', import.meta.url);
const property = (path) => new Set(require(`@unicode/unicode-17.0.0/${path}/code-points.js`));
const plane = (valueAt) => Array.from({ length: LIMIT }, (_, codePoint) => valueAt(codePoint));

// Scripts and their extensions. Common comes first, and then those of whose letters the dense path knows.
const aliases = [...require('unicode-property-value-aliases').get('Script')];
const NEUTRAL = new Set(['Zyyy', 'Zinh', 'Zzzz']);
const scriptOf = new Array(LIMIT);
const extensionsOf = Array.from({ length: LIMIT }, () => []);
for (const script of require('@unicode/unicode-17.0.0').Script) {
  const tag = aliases.find(([alias, name]) => name === script && /^[A-Z][a-z]{3}$/u.test(alias))[0];
  for (const codePoint of property(`Script/${script}`)) scriptOf[codePoint] = tag;
  for (const codePoint of property(`Script_Extensions/${script}`)) extensionsOf[codePoint].push(tag);
}
const isPlain = (codePoint) => {
  const extensions = extensionsOf[codePoint];
  return extensions.length === 1 && extensions[0] === scriptOf[codePoint];
};
const scripts = new Set(['Zyyy']);
for (let unit = 0; unit < 0x1_0000; unit += 1) {
  if (isPlain(unit) && !NEUTRAL.has(scriptOf[unit])) scripts.add(scriptOf[unit]);
}
for (const script of scriptOf) scripts.add(script);
const scriptList = [...scripts];
const setKeys = new Map([['', 0]]);
const scriptPlane = plane((codePoint) => {
  const key = isPlain(codePoint) ? '' : extensionsOf[codePoint].toSorted().join(',');
  if (!setKeys.has(key)) setKeys.set(key, setKeys.size);
  return [scriptList.indexOf(scriptOf[codePoint]), setKeys.get(key)];
});

// Categories of graphemes, words, sentences and emoji, from the range tables of unicode-segmentation.
const segmentation = readFileSync(new URL('tables.rs', crate), 'utf8');
const CATEGORIES = [
  ['grapheme_cat', 'GraphemeCat', 'GC_Any'],
  ['word_cat', 'WordCat', 'WC_Any'],
  ['sentence_cat', 'SentenceCat', 'SC_Any'],
  ['emoji_cat', 'EmojiCat', 'EC_Any'],
  ['InCB_Extend', undefined, 'false'],
];
const categoryColumns = CATEGORIES.map(([table, , none]) => {
  const body = new RegExp(`const ${table}_table: &\\[\\([^\\]]*\\] = &\\[(.*?)\\];`, 'su').exec(segmentation)[1];
  const values = new Array(LIMIT).fill(none);
  const character = String.raw`'(?:\\u\{([0-9a-f]+)\}|(.))'`;
  const rows = [...body.matchAll(new RegExp(`\\(${character},\\s*${character}(?:,\\s*(\\w+))?\\)`, 'giu'))];
  if (rows.length !== body.split('(').length - 1) throw new Error(`${table} has rows of another form`);
  for (const [, low, lowPlain, high, highPlain, category = 'true'] of rows) {
    const [first, last] = [low, high].map((hex, at) =>
      hex === undefined ? [lowPlain, highPlain][at].codePointAt(0) : Number.parseInt(hex, 16),
    );
    values.fill(category, first, last + 1);
  }
  return values;
});
const tuples = new Map();
const categoryPlane = plane((codePoint) => {
  const key = categoryColumns.map((column) => column[codePoint]).join(',');
  if (!tuples.has(key)) tuples.set(key, tuples.size);
  return tuples.get(key);
});

// Line breaks: the class in eight bits, and what else the rules ask.
const LINE_BITS = [
  'INITIAL_PUNCTUATION',
  'FINAL_PUNCTUATION',
  'EAST_ASIAN',
  'UNASSIGNED_EXTENDED_PICTOGRAPHIC',
  'ALPHANUMERIC',
  'SCALAR',
  'RESYNC_LETTER',
  // What shaping asks, by the Unicode of HarfBuzz.
  'LETTER',
  'PICTOGRAPH',
];
const classNames = Object.entries(lineNames).sort((left, right) => left[1] - right[1]);
const nameOfClass = Object.fromEntries(classNames.map(([name, value]) => [value, name]));
const initial = property('General_Category/Initial_Punctuation');
const final = property('General_Category/Final_Punctuation');
const unassigned = property('General_Category/Unassigned');
const pictographic = property('Binary_Property/Extended_Pictographic');
// The vendored grapheme table also joins the conjuncts of two scripts Unicode leaves apart (see its GLYPH-FORK.md).
const conjunct = new Set(
  ['Binary_Property/InCB', 'Script/Gurmukhi', 'Script/Kannada'].flatMap((path) => [...property(path)]),
);
const alphanumeric = new Set(
  ['Binary_Property/Alphabetic', ...['Decimal', 'Letter', 'Other'].map((kind) => `General_Category/${kind}_Number`)]
    .map((path) => [...property(path)])
    .flat(),
);
const isInert = (grapheme) => ['Any', 'Extended_Pictographic', 'Control', 'LF', 'LV', 'LVT'].includes(grapheme);
const linePlane = plane((codePoint) => {
  const lineClass = resolve(LineBreak.get(codePoint), String.fromCodePoint(codePoint));
  const [grapheme, word, sentence] = categoryColumns.map((column) => column[codePoint].slice(3));
  const isLetter = ['AL', 'HL'].includes(nameOfClass[lineClass]);
  const isEastAsian = Boolean(EastAsianWidth.get(codePoint));
  // What the dense path leaves to the other, whatever its class: halves of pairs, U+25CC, which only that
  // knows by itself, and the scripts of class SA, where a dictionary could take the place of its rules.
  const isScalar =
    (codePoint >= 0xd800 && codePoint <= 0xdfff) ||
    codePoint === 0x25cc ||
    nameOfClass[LineBreak.get(codePoint)] === 'SA' ||
    !isInert(grapheme) ||
    conjunct.has(codePoint);
  const has = [
    initial.has(codePoint),
    final.has(codePoint),
    isEastAsian,
    pictographic.has(codePoint) && unassigned.has(codePoint),
    alphanumeric.has(codePoint),
    isScalar,
    // Letters between which one space starts lines, graphemes, words and sentences anew.
    isLetter &&
      !isEastAsian &&
      !isScalar &&
      codePoint < 0x1_0000 &&
      isPlain(codePoint) &&
      !NEUTRAL.has(scriptOf[codePoint]) &&
      ['ALetter', 'Hebrew_Letter'].includes(word) &&
      ['Upper', 'Lower', 'OLetter'].includes(sentence),
  ];
  return has.reduce((value, bit, at) => value | (bit ? 256 << at : 0), lineClass);
});

// Direction, in the order of `class_code`. The file calls classes by their short names, but by long ones where
// it has none for unassigned characters, which come first.
const BIDI = 'L R AL EN ES ET AN CS NSM BN B S WS ON LRE LRO RLE RLO PDF LRI RLI FSI PDI'.split(' ');
const LONG_BIDI = {
  Arabic_Letter: 'AL',
  Boundary_Neutral: 'BN',
  European_Terminator: 'ET',
  Left_To_Right: 'L',
  Right_To_Left: 'R',
};
const bidiPlane = new Array(LIMIT);
const bidiFile = new URL('../tests/fixtures/unicode-17.0.0/DerivedBidiClass.txt.gz', import.meta.url);
const bidiSource = gunzipSync(readFileSync(bidiFile)).toString();
for (const start of ['# @missing: ', '']) {
  const lines = new RegExp(`^${start}([0-9A-F]+)(?:\\.\\.([0-9A-F]+))?\\s*;\\s*(\\w+)`, 'gmu');
  for (const [, first, last = first, name] of bidiSource.matchAll(lines)) {
    const code = BIDI.indexOf(LONG_BIDI[name] ?? name);
    if (code < 0) throw new Error(`unknown bidi class ${name}`);
    bidiPlane.fill(code, Number.parseInt(first, 16), Number.parseInt(last, 16) + 1);
  }
}
if (bidiPlane.includes(undefined)) throw new Error('bidi classes do not cover Unicode');
const mirrorsOf17 = require('@unicode/unicode-17.0.0/Bidi_Mirroring_Glyph/index.js');
const opens = property('Bidi_Paired_Bracket_Type/Open');
const brackets = [...opens, ...property('Bidi_Paired_Bracket_Type/Close')]
  .sort((left, right) => left - right)
  .map((codePoint) => {
    const opening = opens.has(codePoint) ? String.fromCodePoint(codePoint) : mirrorsOf17.get(codePoint);
    return [codePoint, opening.normalize('NFD').codePointAt(0), opens.has(codePoint)];
  });

// Characters that shaping ignores, and those of them that rules see unless they look past them.
const IGNORABLE = [
  [0xad],
  [0x34f],
  [0x61c],
  [0x17b4, 0x17b5],
  [0x180b, 0x180f],
  [0x200b, 0x200f],
  [0x202a, 0x202e],
  [0x2060, 0x206f],
  [0xfe00, 0xfe0f],
  [0xfeff],
  [0xfff0, 0xfff8],
  [0x1_d173, 0x1_d17a],
  [0xe_0000, 0xe_0fff],
];
const HIDDEN = [[0x34f], [0x180b, 0x180d], [0x180f], [0xe_0020, 0xe_007f]];
// Shaping: bits of the shaper's records, letters, mirrors, and halves, from the tables of HarfBuzz.
const shaping = harfbuzz === undefined ? kept() : fromHarfBuzz(harfbuzz);

const out = [];
const number = (value) => {
  for (; value >= 128; value = Math.floor(value / 128)) out.push((value % 128) | 128);
  out.push(value);
};
const folded = (value) => (value < 0 ? -value * 2 - 1 : value * 2);
const signed = (value) => number(folded(value));
const gaps = (values) => values.forEach((value, at) => number(value - (values[at - 1] ?? 0)));
const steps = (values) => values.forEach((value, at) => signed(value - (values[at - 1] ?? 0)));
const sets = [...setKeys.keys()].slice(1).map((key) => key.split(','));
number(scriptList.length);
for (const script of scriptList) out.push(...Buffer.from(script));
number(sets.length);
for (const set of sets) [set.length, ...set.map((script) => scriptList.indexOf(script))].forEach(number);
const shapes = [
  writePlane((codePoint) => scriptPlane[codePoint]),
  writePlane((codePoint) => [
    linePlane[codePoint] | shaping.kinds[codePoint],
    bidiPlane[codePoint],
    categoryPlane[codePoint],
    shaping.records[codePoint],
  ]),
];
number(shaping.mirrors.length);
gaps(shaping.mirrors.map(([codePoint]) => codePoint));
for (const [codePoint, mirror] of shaping.mirrors) signed(mirror - codePoint);
number(brackets.length);
gaps(brackets.map(([codePoint]) => codePoint));
for (const [codePoint, opening, isOpening] of brackets) number(folded(opening - codePoint) * 2 + Number(isOpening));
number(shaping.pairs.length);
gaps(shaping.pairs.map(([whole]) => whole));
steps(shaping.pairs.map(([, first]) => first));
for (const [, , second, composes] of shaping.pairs) number(second * 2 + Number(composes));

/** Writes the runs of equal rows, and the rows column by column. */
function writePlane(rowAt) {
  const rows = new Map();
  const runs = [];
  for (let codePoint = 0; codePoint < LIMIT; codePoint += 1) {
    const row = rowAt(codePoint);
    const key = row.join(',');
    if (!rows.has(key)) rows.set(key, [rows.size, row]);
    const [id] = rows.get(key);
    if (runs.at(-1)?.id === id) runs.at(-1).length += 1;
    else runs.push({ id, length: 1 });
  }
  number(rows.size);
  number(runs.length);
  runs.forEach((run) => number(run.length));
  const latest = [...Array(rows.size).keys()];
  for (const { id } of runs) {
    const place = latest.indexOf(id);
    number(place);
    latest.unshift(...latest.splice(place, 1));
  }
  const all = [...rows.values()];
  all[0][1].forEach((_, column) => all.forEach(([, row]) => number(row[column])));
  return [runs.length, rows.size];
}

/** What the file has for shaping now. */
function kept() {
  const bytes = readFileSync(packed);
  let at = 0;
  const read = () => {
    let value = 0;
    for (let unit = 1; ; unit *= 128) {
      const byte = bytes[at++];
      value += (byte % 128) * unit;
      if (byte < 128) return value;
    }
  };
  const all = (count, next = read) => Array.from({ length: count }, next);
  const readSigned = () => {
    const value = read();
    return value % 2 === 0 ? value / 2 : -(value + 1) / 2;
  };
  const sum = (values) => {
    let last = 0;
    return values.map((value) => (last += value));
  };
  at = read() * 4 + at;
  all(read(), () => all(read()));
  const readPlane = (columns) => {
    const rows = all(read(), () => []);
    const latest = [...rows];
    const lengths = all(read());
    const ofRuns = lengths.map(() => {
      latest.unshift(...latest.splice(read(), 1));
      return latest[0];
    });
    for (let column = 0; column < columns; column += 1) rows.forEach((row) => row.push(read()));
    return ofRuns.flatMap((row, run) => new Array(lengths[run]).fill(row));
  };
  readPlane(2);
  const rows = readPlane(4);
  const mirrored = sum(all(read()));
  const mirrors = mirrored.map((codePoint) => [codePoint, codePoint + readSigned()]);
  all(read() * 2);
  const count = read();
  const [wholes, firsts, seconds] = [sum(all(count)), sum(all(count, readSigned)), all(count)];
  return {
    kinds: rows.map((row) => row[0] & (3 << 15)),
    records: rows.map((row) => row[3]),
    mirrors,
    pairs: wholes.map((whole, pair) => [whole, firsts[pair], seconds[pair] >> 1, seconds[pair] % 2 === 1]),
  };
}

/** What the tables of HarfBuzz say, by its own lookups, of which it has several for each at other sizes. */
function fromHarfBuzz(folder) {
  const read = (file) => readFileSync(`${folder}/src/${file}`, 'utf8');
  const each = (file, name) => {
    const parts =
      /static const u?int\d+_t (\w+)\[\d*\]\s*=\s*\{([^{}]*)\};|static inline u?int\d+_t (\w+) \(([^)]*)\)\s*\{(?:\s*\/\*.*?\*\/)?\s*return (.*?);\s*\}/gsu;
    const code = new Map();
    for (const [, array, items, inline, parameters, body] of read(file).matchAll(parts)) {
      if (code.has(array ?? inline) || items?.includes('HB_')) continue;
      if (array === undefined) {
        const names = parameters.split(',').map((parameter) => /\w+$/u.exec(parameter)[0]);
        const value = body
          .replace(/\(u?int\d+_t\)/gu, '')
          .replace(/\b(\d+)u\b/gu, '$1')
          .replace(/(_b\d\(\w+)\+(\d+),/gu, '$1.slice($2),');
        code.set(inline, `(${names}) => ${value}`);
      } else code.set(array, `[${items}]`);
    }
    const all = [...code].map(([key, value]) => `const ${key} = ${value};`).join('\n');
    return plane(new Function(`${all} return ${name};`)());
  };
  const numbers = (source, start, end) => {
    const from = source.indexOf(start);
    const part = source.slice(from + start.length, source.indexOf(end, from + start.length));
    return [...part.replace(/\/\*.*?\*\//gsu, '').matchAll(/\b(0x[0-9A-F]+|\d+)/giu)].map(([digits]) => Number(digits));
  };
  const ucd = 'hb-ucd-table.hh';
  const category = each(ucd, '_hb_ucd_gc');
  const joining = each('hb-ot-shaper-arabic-table.hh', '_hb_arabic_joining_joining_type');
  const pictograph = each('hb-unicode-emoji-table.hh', '_hb_emoji_is_Extended_Pictographic');
  const distance = each(ucd, '_hb_ucd_bmg');
  const modified = read('hb-unicode.cc')
    .split('_hb_modified_combining_class[256] =')[1]
    .split('};')[0]
    .replace(/\/\*.*?\*\//gsu, '')
    .replace(
      /HB_MODIFIED_COMBINING_CLASS_CCC\d+/gu,
      (name) => new RegExp(`define ${name} (\\d+)`, 'u').exec(read('hb-unicode.hh'))[1],
    )
    .match(/\d+/gu)
    .map(Number);
  const order = each(ucd, '_hb_ucd_ccc').map((value) => modified[value]);
  // SAKOT and PADMA come after other marks, TSA -PHRU before.
  [order[0x1a60], order[0xfc6], order[0xf39]] = [254, 254, 127];
  const within = (ranges, codePoint) => ranges.some(([first, last = first]) => codePoint >= first && codePoint <= last);
  const [LETTERS, FORMAT, SPACING, ENCLOSING, NONSPACING, DECIMAL, SEPARATOR] = [
    [5, 9],
    [1],
    [10],
    [11],
    [12],
    [13],
    [29],
  ];
  const is = (codePoint, ...kinds) => within(kinds, category[codePoint]);
  const records = plane((codePoint) => {
    const isMark = is(codePoint, SPACING, ENCLOSING, NONSPACING);
    const looksThrough = is(codePoint, FORMAT, ENCLOSING, NONSPACING) ? 6 : 0;
    const bits = {
      5: within(IGNORABLE, codePoint),
      6: within(HIDDEN, codePoint),
      7: codePoint === 0x200c,
      8: codePoint === 0x200d,
      9: isMark,
      10: isMark,
      11: is(codePoint, DECIMAL),
      12: is(codePoint, SEPARATOR),
      14: is(codePoint, NONSPACING),
      15: distance[codePoint] !== 0,
    };
    const set = Object.entries(bits).filter(([, bit]) => bit);
    return (
      (joining[codePoint] === 7 ? looksThrough : joining[codePoint]) +
      set.reduce((value, [at]) => value + 2 ** at, 0) +
      (isMark ? order[codePoint] * 2 ** 16 : 0)
    );
  });
  const singles = [0, 2].flatMap((from) =>
    numbers(read(ucd), `_hb_ucd_dm1_p${from}_map[${from === 0 ? 825 : 110}]=`, '};').map((half) => [
      from * 0x1_0000 + half,
      0,
      0,
    ]),
  );
  const doubles = [32, 64].flatMap((bits) => {
    const map = new RegExp(`_hb_ucd_dm2_u${bits}_map\\[\\d+\\]=\\s*\\{(.*?)\\};`, 'su').exec(read(ucd))[1];
    return [...map.matchAll(/\(0x(\w+), 0x(\w+), 0x(\w+)\)/gu)].map((row) =>
      row.slice(1).map((hex) => Number.parseInt(hex, 16)),
    );
  });
  const halves = [...singles, ...doubles];
  return {
    kinds: plane((codePoint) => (is(codePoint, LETTERS) ? 1 << 15 : 0) | (pictograph[codePoint] << 16)),
    records,
    mirrors: distance.flatMap((by, codePoint) => (by === 0 ? [] : [[codePoint, codePoint + by]])),
    pairs: each(ucd, '_hb_ucd_dm').flatMap((at, whole) => {
      if (at === 0) return [];
      const [first, second, composed] = halves[at - 1];
      // Fonts bring the ideographs that are in Unicode twice.
      return whole >= 0xf900 && second === 0 ? [] : [[whole, first, second, composed !== 0]];
    }),
  };
}

const lines = [
  '// Generated by scripts/generate-unicode-data.mjs. Do not edit by hand.',
  '',
  'pub const VERSION: &str = "17.0.0";',
  ...LINE_BITS.map((name, at) => `pub const ${name}: u32 = 1 << ${at + 8};`),
  '',
  ...classNames.map(([name, value]) => `pub const ${name}: u8 = ${value};`),
  '',
];
const categories = [...tuples.keys()].map((key) => {
  const names = key.split(',').map((name, at) => (at < 4 ? `${CATEGORIES[at][1]}::${name}` : name));
  return `    (${names.join(', ')}),`;
});
const written = [
  [packed, Buffer.from(out)],
  [new URL('line_break.rs', packed), Buffer.from(lines.join('\n'))],
  [
    new URL('categories.rs', crate),
    Buffer.from(`// Generated by packages/glyph/scripts/generate-unicode-data.mjs from src/tables.rs. Do not edit by hand.

use crate::tables::{emoji::EmojiCat, grapheme::GraphemeCat, sentence::SentenceCat, word::WordCat};

/// \`(grapheme, word, sentence, emoji, InCB_Extend)\`.
pub(crate) type Categories = (GraphemeCat, WordCat, SentenceCat, EmojiCat, bool);

pub(crate) static CATEGORIES: [Categories; ${tuples.size}] = [
${categories.join('\n')}
];

/// The categories of \`c\`.
#[inline]
pub(crate) fn categories(c: char) -> Categories {
    CATEGORIES[usize::from(pmndrs_glyph_unicode::unicode().row(c as u32).category)]
}
`),
  ],
];
for (const [url, bytes] of written) {
  if (!check) writeFileSync(url, bytes);
  else if (!readFileSync(url).equals(bytes))
    throw new Error(`${url.pathname} is stale; run pnpm run unicode generate-data`);
}
console.log(`${shapes.map(([runs, rows]) => `${runs} runs of ${rows} rows`).join(', ')}, ${out.length} bytes`);
if (harfbuzz === undefined) {
  console.log(
    "What shaping reads is what the file already had, as HarfBuzz's source was not given. The Rust test every_character_agrees_with_the_full_tables compares it.",
  );
}
