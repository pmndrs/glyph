// The model side of the page: what a text is, how an edit changes it, and the seeded choices of a run. Nothing here
// asks Glyph anything, so it can disagree with Glyph.
import type { ParagraphLayout, TextFlow, TextStyle } from '@pmndrs/glyph';

import type { FontOrder, Format, SpanModel, TextModel } from './contract';

export interface Random {
  /** A whole number from 0 up to, not including, `below`. */
  below(below: number): number;
  chance(share: number): boolean;
  pick<Value>(values: readonly Value[]): Value;
}

/** mulberry32: small, and the same everywhere. */
export function random(seed: number): Random {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 0x1_0000_0000;
  };
  const below = (limit: number): number => Math.floor(next() * limit);
  return { below, chance: (share) => next() < share, pick: (values) => values[below(values.length)]! };
}

const graphemes = new Intl.Segmenter('und', { granularity: 'grapheme' });

// Decided as Apple and Chrome do it: a Kannada or Punjabi conjunct has no caret stop inside, though Unicode 17 has two
// graphemes there. Its rule GB9c for the other Indic scripts, which joins a letter, a virama and a letter of any of
// them, holds for these two as well.
const INDIC_LETTER =
  '[\u0915-\u0939\u0958-\u095f\u0978-\u097f\u0995-\u09b9\u09dc-\u09df\u09f0\u09f1\u0a15-\u0a39\u0a59-\u0a5e\u0a95-\u0ab9\u0af9\u0b15-\u0b39\u0b5c-\u0b5f\u0b71\u0c15-\u0c39\u0c58-\u0c5a\u0c95-\u0cb9\u0cde\u0d15-\u0d3a]';
const JOINED = '(?!\u200c)[\\p{Grapheme_Extend}\u200d]';
const VIRAMA = '[\u094d\u09cd\u0a4d\u0acd\u0b4d\u0c4d\u0ccd\u0d4d]';
const CONJUNCT_BEFORE = new RegExp(`${INDIC_LETTER}(?:${JOINED})*${VIRAMA}(?:${JOINED})*$`, 'u');
const CONJUNCT_AFTER = new RegExp(`^${INDIC_LETTER}`, 'u');
const inConjunct = (before: string, after: string): boolean =>
  CONJUNCT_BEFORE.test(before) && CONJUNCT_AFTER.test(after);

/**
 * Every caret stop of `text`, 0 and its length included: the grapheme boundaries of the browser's own Unicode data,
 * except those inside a Kannada or Punjabi conjunct.
 */
export function boundaries(text: string): number[] {
  const offsets = Array.from(graphemes.segment(text), (segment) => segment.index).filter(
    (index) => !inConjunct(text.slice(0, index), text.slice(index)),
  );
  offsets.push(text.length);
  return offsets.length === 1 ? [0] : offsets;
}

/**
 * What an edit leaves of the spans, one unit at a time: inserted units take the span of the unit before them, or at the
 * start of the text the span of the first unit. Glyph states the same rule as interval arithmetic; this does not.
 */
export function editSpans(model: TextModel, start: number, end: number, insert: string): SpanModel[] {
  const owner: number[] = Array.from({ length: model.text.length }, () => -1);
  for (const [index, span] of model.spans.entries()) owner.fill(index, span.start, span.end);
  const inherited = owner[start === 0 ? 0 : start - 1] ?? -1;
  owner.splice(start, end - start, ...Array.from({ length: insert.length }, () => inherited));
  const spans: SpanModel[] = [];
  for (let from = 0; from < owner.length; ) {
    let to = from + 1;
    while (to < owner.length && owner[to] === owner[from]) to += 1;
    if (owner[from] !== -1) spans.push({ start: from, end: to, style: model.spans[owner[from]!]!.style });
    from = to;
  }
  return spans;
}

/** Puts `style` on a range, cutting the spans it covers. */
export function paintSpan(model: TextModel, start: number, end: number, style: TextStyle): SpanModel[] {
  const kept = model.spans.flatMap((span) => [
    { ...span, end: Math.min(span.end, start) },
    { ...span, start: Math.max(span.start, end) },
  ]);
  return [...kept, { start, end, style }]
    .filter((span) => span.start < span.end)
    .sort((left, right) => left.start - right.start);
}

const JAPANESE = '文字組版では、空白なしでも自然に改行します。句読点の位置を保ちながら段落が伸びていきます。';
// Vowel signs without a letter: the shaper draws a dotted circle under each.
const STRAY_DEVANAGARI = ['\u093f', ' \u093e', ' \u0947\u0902 '];
const STRAY_BENGALI = ['\u09bf', ' \u09be', ' \u09c7 '];
const SNIPPETS: Readonly<Record<string, readonly string[]>> = {
  latin: ['office affine', 'To. AV Wa', 'e\u0301a\u0308', 'fi', 'x', ' ', 'word ', 'soft\u00adhyphen', '1/2 (a)', '\n'],
  arabic: ['السلام عليكم', 'لا إله', 'مُحَمَّد', 'ب', 'كتاب\u200cها', '١٢٣', '، '],
  indic: ['नमस्ते दुनिया', 'क्षत्रिय', 'हिन्दी', 'र्कि', '\u094d', 'क', '। ', ...STRAY_DEVANAGARI],
  // Conjuncts, a reph, a vowel sign that goes before its letters, and a virama alone.
  bengali: ['অক্ষর', 'স্তবক', 'ক্ষেত্র', 'শ্রী', 'পংক্তি', 'র্ক', 'র্\u200dয', 'কি', '\u09cd', '।', ...STRAY_BENGALI],
  cjk: [JAPANESE, '空白', '、', '。', 'が'],
  emoji: ['👩‍👩‍👧‍👦', '👍🏽', '🇫🇷🇩🇪', '❤️', '1️⃣', '\u200d', '\uf005 \uf015'],
  // Whole syllables, one made of three letters, old Hangul no single character has, letters alone and compatibility ones.
  hangul: [
    '한국어 글꼴',
    '문단 줄바꿈',
    '가',
    '밟의',
    '\u1112\u1161\u11ab',
    // The letters of a syllable, typed one by one.
    '\u1112',
    '\u1161',
    '\u11ab',
    '\u1159\u119e\u11ab',
    '\u1100',
    '\u1161',
    'ㄱㅏ',
    '「각」',
  ],
  // No font here has these letters. They are for the caret, which stops inside the Tamil and Sinhala conjuncts and not in the others.
  conjunct: ['ಕ್ಕ', 'ਕ੍ਕ', 'ಸ್ತ್ರೀ', 'க்ஷ', 'ක්\u200dෂ'],
  space: [
    '\t',
    'a\tb',
    // Amiri shapes these words as one piece across a tab, which shows where a line starts or ends beside one.
    'كة\tكلة\tكبة\tكة\t',
    '\t\t',
    ' \t ',
    '\u00a0',
    'a\u00a0b',
    '\u3000',
    '\u2003',
    '\u2009',
    '\u202f',
    '\u2028',
    '\r\n',
    '  ',
  ],
  mixed: ['abc السلام 123 def', 'क abc 文字 العربية!', '\u200fabc\u200e', '(אבג) [x]', '\t', '\u2067abc\u2069'],
  // Characters that draw nothing: several in a row, and beside spaces, tabs, line ends, emoji joiners and variation signs.
  invisible: [
    '\u2067\u2069',
    '\u200f\u200f',
    'ل\u2067\u2069',
    'c\u2066\u2069 ',
    '\u200e\u200f\u2067 ب\u2069',
    ' \u200f \u200e',
    '\u2067\t\u2069\t',
    'ب\u200e\t\u200f',
    '\u200f\n\u200f',
    'a\u2066\u2069\n',
    '\u2069\u2028\u2067',
    '👍\u200d\u200f',
    '\u200e\u200d👍',
    '❤\ufe0f\u2069',
    'a\ufe0f\ufe0e\u200f',
    '\u2067\ufe0f \u2069',
  ],
};
export const SCRIPTS: readonly string[] = Object.keys(SNIPPETS);

export const snippet = (choose: Random, script: string = choose.pick(SCRIPTS)): string =>
  choose.pick(SNIPPETS[script]!);

const OF_SCRIPT = [
  ['arabic', /\p{sc=Arab}/gu],
  ['indic', /\p{sc=Deva}/gu],
  ['bengali', /\p{sc=Beng}/gu],
  ['hangul', /\p{sc=Hang}/gu],
  ['latin', /\p{sc=Latn}/gu],
] as const;

/** Mostly text of the script the model already has, so that one long run is edited again and again. */
export function snippetFor(choose: Random, text: string): string {
  const [script, count] = OF_SCRIPT.map(([name, letters]) => [name, text.match(letters)?.length ?? 0] as const).reduce(
    (most, next) => (next[1] > most[1] ? next : most),
  );
  return count > 0 && choose.chance(0.6) ? snippet(choose, script) : snippet(choose);
}

/** Whether a text is one that `strayText` could have made: a few marks without a letter, in one script. */
export const hasStrays = (text: string): boolean => (text.match(/(?:^|\s)\p{M}/gu)?.length ?? 0) >= 2;

/** A run of one script with marks that have no letter, which the shaper numbers from the start of the run. */
export function strayText(choose: Random): string {
  const script = choose.pick(['indic', 'bengali']);
  const parts = Array.from({ length: 8 + choose.below(12) }, () => snippet(choose, script));
  for (let marks = 2 + choose.below(4); marks > 0; marks -= 1) {
    parts.splice(choose.below(parts.length), 0, choose.pick(script === 'indic' ? STRAY_DEVANAGARI : STRAY_BENGALI));
  }
  return parts.join(' ');
}

const SIZES = [8, 12, 16, 24, 32, 48];
const spansOfSize = (model: TextModel): number =>
  model.spans.filter(({ style }) => style.fontSize !== undefined || style.lineHeight !== undefined).length;
/** Whether several parts of a text have their own size or line height, as `sizes` makes them. */
export const hasSizes = (model: TextModel): boolean => spansOfSize(model) >= 2;

/** A text whose words differ in size and line height, so that the words on a line decide how tall it is. */
export function sizes(choose: Random, format: Format): Pick<TextModel, 'text' | 'spans' | 'width' | 'layout'> {
  const script = choose.pick(['arabic', 'indic', 'hangul', 'mixed']);
  let text = '';
  const spans: SpanModel[] = [];
  for (let words = 3 + choose.below(8); words > 0; words -= 1) {
    const start = text.length;
    text += choose.chance(0.8) ? choose.pick(['a', 'b', 'ijlt', 'WM', 'word']) : snippet(choose, script);
    if (choose.chance(0.6)) {
      const style = choose.chance(0.8)
        ? { fontSize: choose.pick(SIZES) }
        : { lineHeight: choose.pick([1, 1.6, 2.5]), ...(format === 'msdf' ? {} : { fontSize: choose.pick(SIZES) }) };
      // A span ends on a grapheme boundary of the whole text, which the space after it makes sure of.
      spans.push({ start, end: text.length + 1, style });
    }
    text += ' ';
  }
  const stops = new Set(boundaries(text));
  return {
    text,
    spans: spans.filter(({ start, end }) => stops.has(start) && stops.has(end)),
    width: 40 + choose.below(160),
    layout: {
      ...(choose.chance(0.2) ? { align: 'justify' as const } : {}),
      wrap: choose.pick(['word', 'word', 'word', 'character']),
    },
  };
}

/**
 * Short words of narrow and wide letters in two sizes, through one or two columns and around boxes, some as wide as the
 * column, beside a drop cap or after an indent: one other letter moves a word to a line of another width.
 */
export function flowing(
  choose: Random,
  { style }: TextModel,
): Pick<TextModel, 'text' | 'spans' | 'width' | 'layout' | 'style' | 'flow'> {
  const script = choose.pick(['arabic', 'indic', 'hangul', 'mixed']);
  const direction = choose.pick([undefined, 'ltr', 'ltr', 'rtl'] as const);
  const rtl = direction === 'rtl';
  let text = '';
  const spans: SpanModel[] = [];
  for (let words = 8 + choose.below(10); words > 0; words -= 1) {
    const start = text.length;
    text += choose.chance(0.03)
      ? snippet(choose, script)
      : rtl && choose.chance(0.5)
        ? choose.pick(BACKWARD_WORDS)
        : distinctLetters(choose);
    if (choose.chance(0.33)) spans.push({ start, end: text.length, style: { fontSize: 32 } });
    text += choose.chance(0.33) ? '\n' : ' ';
  }
  // With one size and boxes as wide as the column, the place of every line is known (`linePlaces`).
  const plain = choose.chance(0.4);
  if (plain) spans.length = 0;
  const stops = new Set(boundaries(text));
  const count = 1 + choose.below(2);
  const inline = 60 + 10 * choose.below(8);
  const block = choose.pick([150, 400]);
  const unwrapped = !plain && choose.chance(0.2);
  const regions = Array.from({ length: count }, (_, index) => {
    const left = index * (inline + 8);
    let last: number | undefined;
    const box = (key: string) => {
      // As wide as the column, in its middle, or at one side like a float.
      const [before, after] = plain
        ? [0, 0]
        : choose.pick([
            [0, 0],
            [0, 0],
            [20, 20],
            [0, 30],
            [30, 0],
            [24, 0],
          ] as const);
      // The second box may leave room for about one line under the first.
      const top: number = plain && last !== undefined ? last + choose.pick([19, 19.2, 20]) : 8 * choose.below(12);
      const bottom = top + 10 + 30 * choose.below(3);
      const bounds = [left + before, top, left + inline - after, bottom] as const;
      const marginBlock = plain ? choose.pick([0, 0, 6]) : 0;
      last = bottom + 2 * marginBlock;
      const wrapSide = choose.pick(['both', 'both', 'inline-start', 'inline-end', 'largest'] as const);
      return { key, shape: { kind: 'rectangle' as const, bounds }, wrapSide, marginBlock };
    };
    return {
      key: `column ${String(index)}`,
      shape: { kind: 'rectangle' as const, bounds: [left, 0, left + inline, block] as const },
      exclusions: ['a', 'b'].slice(choose.pick([0, 1, 1, 1, 2])).map(box),
    };
  });
  return {
    text,
    spans: spans.filter(({ start, end }) => stops.has(start) && stops.has(end)),
    width: count * (inline + 8) - 8,
    layout: {
      ...(choose.chance(0.1) ? { firstLineIndent: choose.pick([12, 40]) } : {}),
      ...(unwrapped ? { wrap: 'none' as const } : {}),
      ...(!plain && !unwrapped && choose.chance(0.4)
        ? {
            dropCap: {
              lines: 2 + choose.below(2),
              align: choose.pick(['text-top', 'baseline'] as const),
              marginBlock: choose.pick([0, 12, 30]),
            },
          }
        : {}),
    },
    style: {
      ...(style.color === undefined ? {} : { color: style.color }),
      ...(direction === undefined ? {} : { direction }),
      fontSize: 16,
      lineHeight: 1.2,
    },
    flow: { regions },
  };
}

/** The same columns with their boxes at other heights, which lays the lines out again without a change of the text. */
export function moveBoxes(choose: Random, flow: TextFlow): TextFlow {
  return {
    regions: flow.regions.map((region) => ({
      ...region,
      exclusions: (region.exclusions ?? []).map((box) => {
        if (box.shape.kind !== 'rectangle') return box;
        const [left, top, right, bottom] = box.shape.bounds;
        const next = 8 * choose.below(12);
        return { ...box, shape: { ...box.shape, bounds: [left, next, right, next + bottom - top] as const } };
      }),
    })),
  };
}

/** Whether a text is one that `column` could have made. */
export const isColumn = (model: TextModel): boolean =>
  model.style.direction === 'rtl' && model.width !== null && model.width <= 60 && model.text.includes(' ');

/** Words for right-to-left lines, some of which run left to right. */
const BACKWARD_WORDS = ['السلام', 'لا', 'مُحَمَّد', 'ب', '١٢٣', 'abc', 'a', '(ب)', '12', 'אבג', 'x،'];
/** Up to four letters, narrow and wide, and no letter twice, so that each has a place of its own. */
function distinctLetters(choose: Random): string {
  const letters = new Set(Array.from({ length: 1 + choose.below(4) }, () => choose.pick([...'ijltnaeocWMmw'])));
  return [...letters].join('');
}

/** A right-to-left text of one word per line: the column is as narrow as a word, or every word ends its paragraph. */
export function column(
  choose: Random,
  style: TextStyle,
): Pick<TextModel, 'text' | 'spans' | 'width' | 'layout' | 'style'> {
  const word = (): string => choose.pick(BACKWARD_WORDS);
  const words = Array.from({ length: 2 + choose.below(8) }, word);
  return {
    text: words.reduce((text, next) => text + choose.pick([' ', ' ', '\n', ' \n', '  ']) + next),
    spans: [],
    width: choose.pick([24, 40, 60]),
    layout: choose.chance(0.5) ? { align: choose.pick(['start', 'center', 'end', 'justify'] as const) } : {},
    style: { ...style, direction: 'rtl' },
  };
}

/** Whether a text is one that `tight` makes, or was one before an edit. */
export const isTight = (model: TextModel): boolean =>
  model.width !== null && model.width <= 150 && /[A-Za-z]{8}/u.test(model.text);

/**
 * One to three long words without a place to break in a narrow column, some with a first letter wider than the column. In
 * a part of them the letters stand closer, down to where one letter takes less than no room, or wider.
 */
export function tight(choose: Random): Pick<TextModel, 'text' | 'spans' | 'width' | 'layout' | 'order'> {
  const word = (): string =>
    choose.pick(['', '', 'W', 'M']) +
    Array.from({ length: 8 + choose.below(20) }, () => choose.pick([...'abdeghnopquWMw'])).join('');
  const text = Array.from({ length: 1 + choose.below(3) }, word).join(' ');
  const spans: SpanModel[] = [];
  if (choose.chance(0.8)) {
    const start = choose.below(text.length);
    const end = start + 1 + choose.below(Math.min(20, text.length - start));
    spans.push({ start, end, style: { letterSpacing: choose.pick([-3, -3, -8, -20, 5]) } });
  }
  return {
    text,
    spans,
    order: 'latin',
    width: choose.pick([10, 24, 40, 60, 90, 150]),
    layout: { wrap: choose.pick(['word', 'character']) },
  };
}

const LINKED_PAIRS = ['AV', 'AV', 'To', 'xo', 'xo', 'Ty', 'WA', 'yo', 'kv', 'LT'];
const LINKED_LETTERS = [...'AaVvWTYyoxkLen'];
/** Brackets, digits, quotes and dashes: Inter gives them another form or place beside letters. */
const SIGNS = [...'()[]{}0147/-\u2013\u2014\u2019\u201c\u201d"\'.,:+*'];
const linkedLetter = (choose: Random): string => choose.pick(choose.chance(0.3) ? SIGNS : LINKED_LETTERS);

/** Whether a text is one that `linked` makes, or was one before an edit. */
export const isLinked = (model: TextModel): boolean =>
  model.width !== null &&
  model.width <= 150 &&
  (/[^\sA-Za-z]\S{8}|\S{8}[^\sA-Za-z]/u.test(model.text) || /(\S\S)\1{3}/u.test(model.text));

/**
 * Long words in a narrow column whose letters the font shapes together, also across brackets, digits, quotes and dashes:
 * kerned pairs again and again, up to three times as long as the 32 letters the engine shapes anew at most.
 */
export function linked(choose: Random): Pick<TextModel, 'text' | 'spans' | 'width' | 'layout' | 'order' | 'style'> {
  const part = (): string => choose.pick(LINKED_PAIRS).repeat(1 + choose.below(choose.chance(0.3) ? 40 : 8));
  const sign = (): string =>
    choose.chance(0.3) ? '' : Array.from({ length: 1 + choose.below(3) }, () => choose.pick(SIGNS)).join('');
  const word = (): string => Array.from({ length: 1 + choose.below(3) }, () => part() + sign()).join('');
  return {
    text: Array.from({ length: 1 + choose.below(3) }, word).join(' '),
    spans: [],
    order: 'latin',
    style: { fontSize: choose.pick([16, 16, 27.5]) },
    width: choose.chance(0.7) ? 16 + choose.below(40) : 16 + choose.below(134),
    layout: { wrap: choose.pick(['word', 'word', 'character']) },
  };
}

/** Mostly puts as many letters in the place of some, which is all that lets the engine keep the lines below. */
export function editLinked(choose: Random, text: string): { start: number; end: number; insert: string } {
  const start = choose.below(text.length);
  const end = Math.min(text.length, start + choose.pick([1, 1, 1, 2, 3]));
  const length = choose.chance(0.8) ? end - start : choose.below(4);
  return { start, end, insert: Array.from({ length }, () => linkedLetter(choose)).join('') };
}

export function paste(choose: Random): string {
  // A paste of one script is one long run for the shaper, where an edit can reach far.
  const script = choose.chance(0.4) ? choose.pick(SCRIPTS) : undefined;
  const parts = Array.from({ length: 3 + choose.below(script === undefined ? 12 : 30) }, () => snippet(choose, script));
  return parts.join(choose.pick(['', ' ', ' ']));
}

const COLORS = ['#ffffff', '#ff8040', '#80c0ff', '#60e080', '#ffd16680'];

export function spanStyle(choose: Random, format: Format): TextStyle {
  return choose.pick<() => TextStyle>([
    () => ({ color: choose.pick(COLORS) }),
    () => ({ fontSize: choose.pick([12, 16, 24, 32]) }),
    () => ({ letterSpacing: choose.pick([-1, 0.5, 3]) }),
    () => ({ opacity: choose.pick([0, 0.4, 1]) }),
    () => ({ decoration: { underline: true, lineThrough: choose.chance(0.5) } }),
    () => (format === 'msdf' ? { outline: { color: '#ff3030', width: 1 } } : { lineHeight: 1.6 }),
  ])();
}

export function textStyle(choose: Random, format: Format): TextStyle {
  return {
    fontSize: choose.pick([14, 16, 20, 27.5, 32]),
    color: choose.pick(COLORS),
    ...(choose.chance(0.3) ? { lineHeight: choose.pick([1, 1.35, 2]) } : {}),
    ...(choose.chance(0.2) ? { letterSpacing: choose.pick([-0.5, 1.25]) } : {}),
    ...(choose.chance(0.2) ? { wordSpacing: choose.pick([4, 4, -2, -8]) } : {}),
    ...(choose.chance(0.2) ? { decoration: { underline: true } } : {}),
    ...(choose.chance(0.2) ? { opacity: 0.6 } : {}),
    ...(choose.chance(0.3) ? { direction: choose.pick(['auto', 'ltr', 'rtl'] as const) } : {}),
    ...(format === 'msdf' && choose.chance(0.3) ? { shadow: { color: '#3060ff', offset: [1.5, 1.5] as const } } : {}),
  };
}

export function paragraphLayout(choose: Random): ParagraphLayout {
  return {
    ...(choose.chance(0.6) ? { align: choose.pick(['start', 'center', 'end', 'justify'] as const) } : {}),
    ...(choose.chance(0.5) ? { wrap: choose.pick(['none', 'word', 'character'] as const) } : {}),
    ...(choose.chance(0.2)
      ? { maxLines: 1 + choose.below(3), overflow: choose.pick(['visible', 'clip', 'ellipsis'] as const) }
      : {}),
    ...(choose.chance(0.2)
      ? { justify: choose.pick([{ minWordSpaceRatio: 0.5 }, { minWordSpaceRatio: 0.8, maxWordSpaceRatio: 1.5 }]) }
      : {}),
    ...(choose.chance(0.15) ? { firstLineIndent: 12 } : {}),
  };
}

export const ORDERS: readonly FontOrder[] = ['latin', 'arabic', 'indic', 'bengali', 'cjk', 'hangul'];

/** Half of the widths are any, so that lines end anywhere. */
export const width = (choose: Random): number | null =>
  choose.chance(0.5) ? 10 + choose.below(300) : choose.pick([null, 40, 90, 180.5, 260, 400]);

export function textModel(choose: Random, id: number, formats: readonly Format[]): TextModel {
  const format = choose.pick(formats);
  const text = Array.from({ length: 1 + choose.below(4) }, () => snippet(choose)).join(' ');
  return {
    id,
    text,
    spans: [],
    format,
    order: choose.pick(ORDERS),
    style: textStyle(choose, format),
    layout: paragraphLayout(choose),
    width: width(choose),
    x: 8 + choose.below(400) + choose.pick([0, 0.5, 0.25]),
    y: 8 + choose.below(420) + choose.pick([0, 0.5]),
  };
}

/** Removes what a format cannot draw, so moving a text to it is not a refused input. */
export function withoutEffects(style: TextStyle): TextStyle {
  const { outline: _outline, shadow: _shadow, ...rest } = style;
  return rest;
}
