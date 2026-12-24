/// <reference types="vite/client" />
// The comparison of the flat engine with today's. Where today's engine is known to break lines at other places, Chromium
// says where they end: today's engine draws the text with these ends as hard breaks, and flat must draw the same pixels.
// Goes when the flat engine answers `glyphs()` itself.
import type { GlyphLayoutInspection } from '@pmndrs/glyph';

import type { FontOrder, TextModel } from './contract';
import type { KnownFault } from './known-faults';
import { ask, leavesOutBreak, linesOf, ownAdvance, QUESTIONS, startsAtRight, turned, type Select } from './lines';
import { boundaries, editSpans } from './model';
import { FLAT_WIDTH } from './stage';

/** Why a text is not compared. */
type Reason =
  | 'kerned-word-never-breaks'
  | 'joined-word-broken'
  | 'negative-advance'
  | 'sign-after-space'
  | 'letter-spacing'
  | 'tab-stops'
  | 'marked-space-hangs'
  | 'rtl-space-side'
  | 'paint-order'
  | 'icon-font'
  | 'fits-by-rounding'
  | 'no-judge';
export interface Judged {
  /** What today's engine draws for this text, or absent when the two cannot be compared. */
  readonly expected?: TextModel;
  readonly byChromium: boolean;
  readonly reason?: Reason;
}

const FILES = import.meta.glob<string>(
  [
    '../../fixtures/fonts/inter-v4.1/Inter-Regular.ttf',
    '../../fixtures/fonts/amiri-1.002/Amiri-Regular.ttf',
    '../../fixtures/fonts/noto-sans-devanagari/NotoSansDevanagari.ttf',
    '../../fixtures/fonts/noto-sans-cjk-showcase-v0/NotoSansCJKjp-Showcase.otf',
  ],
  { query: '?url', import: 'default' },
);
/** The faces whose source fonts are in the repository, in the order in which every stack falls back. */
const FAMILIES: Readonly<Partial<Record<FontOrder, string>>> = {
  latin: 'Inter-Regular',
  arabic: 'Amiri-Regular',
  indic: 'NotoSansDevanagari',
  cjk: 'NotoSansCJKjp-Showcase',
};
/** What only the other faces have: Bengali, Hangul and the icons. */
const ELSEWHERE = /[\p{sc=Beng}\p{sc=Hang}\p{Co}]/u;
const ICON = /\p{Co}/u;
/** Chromium and WebKit take a letter that leaves the line by less than this; Firefox and Glyph do not. Decided: ours stays. */
const TAKEN_BY_ROUNDING = 1 / 32;
const HARD_BREAK = /[\n\v\f\r\u0085\u2028\u2029]/u;
/** The compared texts whose line ends Chromium was asked for, and those where it has others than today's engine. */
export const chromium = {
  asked: new Set<string>(),
  others: new Map<string, { readonly doubted: boolean; readonly ends: string; readonly own: string }>(),
};
/** Higher than the difference of any two letters of one line. */
const LINE = 200;

export async function loadJudge(): Promise<void> {
  await Promise.all(
    Object.values(FAMILIES).map(async (name) => {
      const [, address] = Object.entries(FILES).find(([path]) => path.includes(name))!;
      document.fonts.add(await new FontFace(name, `url(${await address()})`).load());
    }),
  );
}

/** Where Chromium starts a line that no hard break starts, or undefined when it has not the same fonts. */
export function chromiumStarts(model: TextModel): number[] | undefined {
  const { text, style, order } = model;
  if (FAMILIES[order] === undefined || ELSEWHERE.test(text)) return undefined;
  const families = [FAMILIES[order], ...Object.values(FAMILIES).filter((name) => name !== FAMILIES[order])];
  const box = document.createElement('div');
  const wrap = model.layout.wrap ?? 'word';
  const css = (one: TextModel['style']): Partial<CSSStyleDeclaration> => ({
    ...(one.fontSize === undefined ? {} : { fontSize: `${String(one.fontSize)}px` }),
    ...(one.letterSpacing === undefined ? {} : { letterSpacing: `${String(one.letterSpacing)}px` }),
    ...(one.wordSpacing === undefined ? {} : { wordSpacing: `${String(one.wordSpacing)}px` }),
  });
  Object.assign(box.style, {
    position: 'fixed',
    top: '0',
    left: '0',
    visibility: 'hidden',
    pointerEvents: 'none',
    font: `16px ${families.join(',')}`,
    lineHeight: `${String(LINE)}px`,
    width: `${String(model.width ?? FLAT_WIDTH)}px`,
    whiteSpace: wrap === 'none' ? 'pre' : 'pre-wrap',
    overflowWrap: 'break-word',
    lineBreak: wrap === 'character' ? 'anywhere' : 'auto',
    textRendering: 'geometricPrecision',
    // Glyph keeps ligatures between letters that are set apart.
    fontFeatureSettings: '"liga" 1, "clig" 1, "calt" 1',
    direction: style.direction === 'rtl' ? 'rtl' : 'ltr',
    unicodeBidi: style.direction === undefined || style.direction === 'auto' ? 'plaintext' : 'normal',
    ...css(style),
  });
  // Chromium breaks only at a line feed.
  const shown = text.replace(/\r\n/gu, '\u2060\n').replace(new RegExp(HARD_BREAK, 'gu'), '\n');
  const cuts = [...new Set([0, text.length, ...model.spans.flatMap(({ start, end }) => [start, end])])].toSorted(
    (one, other) => one - other,
  );
  const nodes: { readonly start: number; readonly end: number; readonly node: Text }[] = [];
  for (const [index, start] of cuts.slice(0, -1).entries()) {
    const end = cuts[index + 1]!;
    const node = document.createTextNode(shown.slice(start, end));
    const part = document.createElement('span');
    Object.assign(
      part.style,
      css(model.spans.findLast((span) => span.start <= start && start < span.end)?.style ?? {}),
    );
    part.append(node);
    box.append(part);
    nodes.push({ start, end, node });
  }
  document.body.append(box);
  const starts: number[] = [];
  let above: number | undefined;
  const stops = boundaries(text);
  const range = document.createRange();
  for (const [index, at] of stops.slice(0, -1).entries()) {
    const { start, end, node } = nodes.find((one) => one.start <= at && at < one.end)!;
    range.setStart(node, at - start);
    range.setEnd(node, Math.min(stops[index + 1]!, end) - start);
    const top = range.getClientRects()[0]?.top;
    if (top === undefined || HARD_BREAK.test(text[at]!)) continue;
    if (above !== undefined && top > above + LINE / 2 && !HARD_BREAK.test(text[at - 1]!)) starts.push(at);
    above = top;
  }
  box.remove();
  return starts;
}

/** The text with a hard break, which starts no paragraph, before each of these places, and no other break. */
export function broken(model: TextModel, starts: readonly number[]): TextModel {
  let made: TextModel = { ...model, layout: { wrap: 'none' } };
  for (const at of starts.toReversed())
    made = {
      ...made,
      spans: editSpans(made, at, at, '\u2028'),
      text: `${made.text.slice(0, at)}\u2028${made.text.slice(at)}`,
    };
  return made;
}

const styles = ({ style, spans }: TextModel): TextModel['style'][] => [style, ...spans.map((span) => span.style)];
/** Letters that join: whether a line that ends between two of them has their joined or their single forms is not decided. */
const JOINS = /[\p{sc=Arab}\u200d]/u;
/** A sign that UAX 14 keeps with the word before it, even behind a space. Chromium, Firefox and WebKit break there. */
const SIGN_AFTER_SPACE = /\s[\p{Pe}\p{Pf}!?,.:;/\u060c\u061b\u061f\u3001\u3002]/u;
/** Whether letter spacing goes between joined letters, and behind the last one of a line, is not decided. */
const BEYOND_LATIN = /[^\p{sc=Latin}\p{sc=Common}]/u;
const INVISIBLE = /^\p{Default_Ignorable_Code_Point}+/u;
const MARKED = /\s[\p{M}\u200d]/u;

/** How the flat engine should draw a text, said by today's engine and, where that is known to be wrong, by Chromium. */
export function judge(
  full: TextModel,
  object: { glyphs(): GlyphLayoutInspection; rangeRects: Select },
  avoids: (name: KnownFault) => boolean,
  /** Planted fault `moved-end`. */
  moved = false,
): Judged {
  // The flat engine lays these texts out without regions, indents and drop caps.
  const { flow: _, ...rest } = full;
  const model: TextModel = { ...rest, layout: { wrap: full.layout.wrap ?? 'word' }, width: full.width ?? FLAT_WIDTH };
  const { text } = model;
  const layout = object.glyphs();
  const no = (reason: Reason): Judged => ({ byChromium: false, reason });
  // Today's engine draws letter by letter within a font, and font by font: a shadow can cover the next letter.
  if (styles(model).some(({ shadow }) => shadow !== undefined) && new Set(layout.glyphFontSlots).size > 1)
    return no('paint-order');
  const lines = linesOf(model, layout, (start, end) => object.rangeRects(start, end));
  if (lines === undefined) return no('no-judge');
  let suspect = leavesOutBreak(lines);
  for (const question of QUESTIONS)
    ask(question, lines, (name) => {
      if (name === 'kerned-word-never-breaks') suspect = true;
      return avoids(name);
    });
  // The engine under the flat one is older than 35817ae11 and 3f886e524: in text that runs from right to left it left out
  // breaks at spaces, and set a tab or the last space of a line on the wrong side. Goes when that branch has both.
  suspect ||=
    turned(lines) &&
    lines.lines.some(({ clusters }) => clusters.some(({ start, safe }) => !safe && text[start - 1] === ' '));
  const atRight = (at: number): boolean => startsAtRight(text, model, at);
  if (Array.from(text.matchAll(/\t/gu)).some(({ index }) => atRight(index))) return no('rtl-space-side');

  // Where spacing makes an advance negative, the line gets shorter with more letters, and no answer is the right one.
  const backward = lines.lines.some(({ clusters }) => clusters.some((one) => ownAdvance(lines, one) < 0));
  if (suspect && backward) return no('negative-advance');
  const signs = SIGN_AFTER_SPACE.test(text);
  if (suspect && signs) return no('sign-after-space');
  const apart = BEYOND_LATIN.test(text) && styles(model).some(({ letterSpacing = 0 }) => letterSpacing !== 0);
  if (suspect && apart) return no('letter-spacing');
  // A tab is as wide as a space here, and goes to the next stop in Chromium. Not decided.
  const tabs = text.includes('\t');
  if (suspect && tabs) return no('tab-stops');
  const own = lines.lines.slice(1).flatMap(({ start }) => (HARD_BREAK.test(text[start - 1]!) ? [] : [start]));
  // A character that draws nothing takes no room at the end of a line, nor at the start of the next: ours is as good.
  const visible = (at: number): number => at + (INVISIBLE.exec(text.slice(at))?.[0].length ?? 0);
  const ends = (): number[] | undefined =>
    chromiumStarts(model)?.map(
      (at) => own.find((one) => visible(one) === visible(at)) ?? (model.layout.wrap === 'character' ? visible(at) : at),
    );
  const starts = suspect ? ends() : undefined;
  if (suspect && (starts === undefined || layout.missingGlyphCount > 0))
    return no(ICON.test(text) ? 'icon-font' : 'no-judge');
  const advances = lines.lines.flatMap(({ clusters }) =>
    clusters.map((one) => ({ start: one.start, advance: ownAdvance(lines, one) })),
  );
  /** Whether one of these lines is wider than its column by no more than Chromium lets pass. */
  const rounds = (places: readonly number[]): boolean => {
    const breaks = Array.from(text.matchAll(new RegExp(HARD_BREAK, 'gu')), ({ index }) => index + 1);
    const cuts = [...new Set([0, ...places, ...breaks, text.length])].toSorted((one, other) => one - other);
    return cuts.slice(1).some((end, index) => {
      const from = cuts[index]!;
      const to = from + text.slice(from, end).trimEnd().length;
      let over = -model.width!;
      for (const { start, advance } of advances) if (start >= from && start < to) over += advance;
      return over > 0 && over <= TAKEN_BY_ROUNDING;
    });
  };
  if (starts !== undefined && starts.join() !== own.join() && rounds(starts)) return no('fits-by-rounding');
  if (starts?.some((at) => JOINS.test(text[at]!) && /[\p{sc=Arab}\u200d]\p{M}*$/u.test(text.slice(0, at))) === true)
    return no('joined-word-broken');
  // In `word` wrap the flat engine has this fault too: a word too long for its line is not broken between kerned letters.
  if (starts !== undefined && model.layout.wrap === 'word' && starts.join() !== own.join())
    return no('kerned-word-never-breaks');
  const expected =
    starts === undefined
      ? model
      : broken(model, moved ? starts.map((at) => boundaries(text.slice(0, at)).at(-2)!) : starts);
  const cuts = [0, ...(starts ?? lines.lines.slice(1).map(({ start }) => start)), text.length];
  const parts = cuts.slice(1).map((end, index) => ({ start: cuts[index]!, line: text.slice(cuts[index], end) }));
  if (parts.some(({ line }) => new RegExp(`${MARKED.source}+\\s*$`, 'u').test(line))) return no('marked-space-hangs');
  // A space of a fixed width takes room, and moves the line where it stands at the wrong side.
  const fixed = /[\u1680\u2000-\u2006\u2008-\u200a\u205f]\s*$/u;
  if (parts.some(({ start, line }) => fixed.test(line) && atRight(start))) return no('rtl-space-side');
  const underlined = styles(model).some(({ decoration }) => decoration !== undefined);
  if (underlined && parts.some(({ start, line }) => /[ \t]\s*$/u.test(line) && atRight(start)))
    return no('rtl-space-side');
  const asked = suspect || backward || signs || apart || tabs || layout.missingGlyphCount > 0 ? starts : ends();
  if (asked !== undefined) {
    const { style, spans, order, width, layout: wrapped } = model;
    const key = JSON.stringify({ order, width, text, spans, style, layout: wrapped });
    chromium.asked.add(key);
    if (asked.join() !== own.join() && !rounds(asked))
      chromium.others.set(key, { doubted: suspect, ends: broken(model, asked).text, own: broken(model, own).text });
  }
  return { expected, byChromium: starts !== undefined };
}

const bare = ({ decoration: _, ...style }: TextModel['style']): TextModel['style'] => style;

/** What makes a text one that today's engine lays out without a known fault: whole words, wide enough lines, bare spaces. */
export function plain(model: TextModel, narrowest: number): Partial<TextModel> | undefined {
  // Tabs and lines under letters: only until the flat engine stands on 3f886e524.
  const text = model.text.replace(/\s(?=[\p{M}\u200d])/gu, 'x').replace(/\t/gu, 'x');
  const underlined = styles(model).some(({ decoration }) => decoration !== undefined);
  const wraps = model.layout.wrap === 'character';
  const wide = model.width !== null && model.width < narrowest;
  if (text === model.text && !wraps && !wide && !underlined) return undefined;
  return {
    ...(text === model.text && !underlined
      ? {}
      : { text, spans: model.spans.map((span) => ({ ...span, style: bare(span.style) })) }),
    ...(underlined ? { style: bare(model.style) } : {}),
    ...(wraps ? { layout: { ...model.layout, wrap: 'word' } } : {}),
    ...(wide ? { width: Math.ceil(narrowest) } : {}),
  };
}
