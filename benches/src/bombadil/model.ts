// The model side of the page: what a text is, how an edit changes it, and the seeded choices of a run. Nothing here
// asks Glyph anything, so it can disagree with Glyph.
import type { ParagraphLayout, TextStyle } from '@pmndrs/glyph';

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

/** Every grapheme boundary of `text`, 0 and its length included, by the browser's own Unicode data. */
export function boundaries(text: string): number[] {
  const offsets = Array.from(graphemes.segment(text), (segment) => segment.index);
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
  mixed: ['abc السلام 123 def', 'क abc 文字 العربية!', '\u200fabc\u200e', '(אבג) [x]', '\t', '\u2067abc\u2069'],
};
export const SCRIPTS: readonly string[] = Object.keys(SNIPPETS);

export const snippet = (choose: Random, script: string = choose.pick(SCRIPTS)): string =>
  choose.pick(SNIPPETS[script]!);

const OF_SCRIPT = [
  ['arabic', /\p{sc=Arab}/gu],
  ['indic', /\p{sc=Deva}/gu],
  ['bengali', /\p{sc=Beng}/gu],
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
    ...(choose.chance(0.2) ? { wordSpacing: 4 } : {}),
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
    ...(choose.chance(0.15) ? { firstLineIndent: 12 } : {}),
  };
}

export const width = (choose: Random): number | null => choose.pick([null, 90, 180.5, 260, 400]);

export function textModel(choose: Random, id: number, formats: readonly Format[]): TextModel {
  const format = choose.pick(formats);
  const text = Array.from({ length: 1 + choose.below(4) }, () => snippet(choose)).join(' ');
  return {
    id,
    text,
    spans: [],
    format,
    order: choose.pick<FontOrder>(['latin', 'arabic', 'indic', 'bengali', 'cjk']),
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
