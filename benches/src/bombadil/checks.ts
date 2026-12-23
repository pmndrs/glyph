// Comparisons between what is on screen and a fresh copy, and the caret questions. Each returns what it found; the
// specification, not this file, decides what is allowed.
import type { GlyphLayoutInspection } from '@pmndrs/glyph';

import type { PageState } from './contract';
import { boundaries, type Random } from './model';
import type { Queries } from './stage';

/** Columns that must be equal, not close. */
const EXACT = [
  'glyphIds',
  'glyphFontSlots',
  'clusters',
  'glyphBidiLevels',
  'glyphFontSizes',
  'glyphFlags',
  'lineTextStarts',
  'lineTextEnds',
  'lineGlyphStarts',
  'lineGlyphCounts',
] as const satisfies readonly (keyof GlyphLayoutInspection)[];
const EXACT_VALUES = ['glyphCount', 'lineCount', 'missingGlyphCount', 'overflowed'] as const;
const CLOSE = [
  'x',
  'y',
  'glyphAdvances',
  'glyphInkX',
  'glyphInkY',
  'glyphInkWidths',
  'glyphInkHeights',
  'lineBaselines',
  'lineAdvances',
] as const satisfies readonly (keyof GlyphLayoutInspection)[];
const CLOSE_VALUES = [
  'width',
  'height',
  'contentWidth',
  'contentHeight',
  'firstBaseline',
  'lastBaseline',
  'minContentWidth',
  'maxContentWidth',
] as const;

export interface LayoutDifference {
  readonly structure: string | null;
  readonly delta: number;
  readonly where: string | null;
}

export function compareLayouts(live: GlyphLayoutInspection, fresh: GlyphLayoutInspection): LayoutDifference {
  for (const key of EXACT_VALUES) {
    if (live[key] !== fresh[key]) return broken(`${key} is ${String(live[key])}, fresh ${String(fresh[key])}`);
  }
  for (const key of EXACT) {
    const [left, right] = [live[key], fresh[key]];
    if (left.length !== right.length) {
      return broken(`${key} has ${String(left.length)} entries, fresh ${String(right.length)}`);
    }
    const index = left.findIndex((value, at) => value !== right[at]);
    if (index !== -1)
      return broken(`${key}[${String(index)}] is ${String(left[index])}, fresh ${String(right[index])}`);
  }
  let delta = 0;
  let where: string | null = null;
  const see = (name: string, left: number, right: number): void => {
    const difference = Object.is(left, right) ? 0 : Math.abs(left - right);
    // A NaN on one side is a difference no rounding explains.
    if (difference <= delta) return;
    delta = Number.isNaN(difference) ? Number.MAX_VALUE : difference;
    where = `${name} is ${String(left)}, fresh ${String(right)}`;
  };
  for (const key of CLOSE_VALUES) see(key, live[key], fresh[key]);
  for (const key of CLOSE) {
    const [left, right] = [live[key], fresh[key]];
    for (let index = 0; index < left.length; index += 1) see(`${key}[${String(index)}]`, left[index]!, right[index]!);
  }
  return { structure: null, delta, where };
}

const broken = (structure: string): LayoutDifference => ({ structure, delta: 0, where: null });

export function comparePixels(
  live: Uint8Array,
  fresh: Uint8Array,
  width: number,
): Omit<PageState['pixels'], 'checks' | 'inexact' | 'largest'> {
  let lit = 0;
  let different = 0;
  let channel = 0;
  let where: string | null = null;
  for (let offset = 0; offset < fresh.length; offset += 4) {
    let largest = 0;
    for (let at = offset; at < offset + 3; at += 1) largest = Math.max(largest, Math.abs(live[at]! - fresh[at]!));
    if (fresh[offset]! + fresh[offset + 1]! + fresh[offset + 2]! > 0) lit += 1;
    if (largest === 0) continue;
    different += 1;
    if (largest <= channel) continue;
    channel = largest;
    const pixel = offset / 4;
    where = `${String(pixel % width)},${String(Math.floor(pixel / width))}: ${live.slice(offset, offset + 3).join(' ')}, fresh ${fresh.slice(offset, offset + 3).join(' ')}`;
  }
  return { lit, different, channel, where };
}

type Rect = ReturnType<Queries['caret']>['rect'];
const near = (left: number, right: number): boolean => Math.abs(left - right) <= 0.01;
const sameCaret = (left: Rect, right: Rect): boolean =>
  near(left.x, right.x) && near(left.y, right.y) && near(left.height, right.height);

const AFFINITIES = ['downstream', 'upstream'] as const;
const INVISIBLE_BEFORE = /\p{Default_Ignorable_Code_Point}$/u;
const INVISIBLE_AFTER = /^\p{Default_Ignorable_Code_Point}/u;

// A grapheme of marks alone, as after a tab, a break, a space or an emoji.
const MARKS_BEFORE = /(?:^|[^\p{L}\p{M}\u200c\u200d])\p{M}[\p{M}\u200c\u200d]*$/u;
const MARK_AFTER = /^\p{M}/u;
/** Before a joiner, after which the shaper takes an emoji into the same cluster. Other letters are right. */
const JOINER_BEFORE = /(?:[\p{M}\p{Co}]|(?![\p{sc=Latn}\p{sc=Grek}\p{sc=Cyrl}\p{sc=Arab}\p{sc=Hebr}])\p{L})\u200d$/u;
const EMOJI_AFTER = /^\p{Extended_Pictographic}/u;

/**
 * A letter group that is drawn on its own must be drawn in any text of the same fonts: the first one that has a missing
 * glyph here and none alone. `joined` is told of one before a joiner and an emoji (known fault `joiner-emoji-font`).
 */
export function missingLetter(
  layout: GlyphLayoutInspection,
  text: string,
  drawnAlone: (grapheme: string) => boolean,
  joined: (() => void) | undefined,
): string | null {
  if (layout.missingGlyphCount === 0) return null;
  const stops = boundaries(text);
  const clusters = [...new Set(layout.clusters)].sort((left, right) => left - right);
  for (const start of new Set(Array.from(layout.clusters).filter((_, index) => layout.glyphIds[index] === 0))) {
    const end = clusters.find((cluster) => cluster > start) ?? text.length;
    // One cluster may hold several groups, and does not say which of them the glyph is for.
    const groups = stops.flatMap((from, index) => {
      const to = stops[index + 1];
      return to !== undefined && to > start && from < end ? [[from, to] as const] : [];
    });
    if (groups.length === 0 || !groups.every(([from, to]) => drawnAlone(text.slice(from, to)))) continue;
    const before = groups.some(([, to]) => text[to - 1] === '\u200d' && EMOJI_AFTER.test(text.slice(to)));
    if (before && joined !== undefined) joined();
    else
      return `${JSON.stringify(text.slice(groups[0]![0], groups.at(-1)![1]))} at ${String(start)} is a missing glyph`;
  }
  return null;
}

const WHITE_SPACE = /^[\t\v\f\p{Zs}]+$/u;

/**
 * White space takes room and draws nothing: how many such glyphs there are, and the first that has ink or no width.
 * `cut` says that an ellipsis may stand in for the text from the last place on. `boxedTab` is told of a tab that is the missing glyph (known fault `tab-is-a-box`).
 */
export function whiteSpace(
  layout: GlyphLayoutInspection,
  text: string,
  cut: boolean,
  boxedTab: (() => void) | undefined,
): { readonly checked: number; readonly problem: string | null } {
  let checked = 0;
  if (!/[\t\v\f\p{Zs}]/u.test(text)) return { checked, problem: null };
  const stops = boundaries(text);
  const ellipsis = cut && layout.overflowed ? Math.max(...layout.clusters) : -1;
  const ends = new Map(stops.slice(0, -1).map((start, index) => [start, stops[index + 1]!]));
  for (const [index, start] of layout.clusters.entries()) {
    const group = text.slice(start, ends.get(start));
    if (start === ellipsis || !ends.has(start) || !WHITE_SPACE.test(group)) continue;
    checked += 1;
    const [ink, advance] = [layout.glyphInkWidths[index]!, layout.glyphAdvances[index]!];
    if (ink === 0 && advance > 0) continue;
    if (group.startsWith('\t') && layout.glyphIds[index] === 0 && boxedTab !== undefined) boxedTab();
    else {
      const what = `${JSON.stringify(group)} at ${String(start)}`;
      return { checked, problem: `${what} has ${String(ink)} px of ink and advances ${String(advance)} px` };
    }
  }
  return { checked, problem: null };
}

export interface CaretQuestions {
  /** Ask about every position, not about one. */
  readonly every: boolean;
  /**
   * Accepts that a step passes over a stop beside a character no font draws, and is told each time (known fault
   * `invisible-caret`). A hit there may find the other side as well, so that is not asked either.
   */
  readonly passedInvisible?: (() => void) | undefined;
  /**
   * The same beside a mark without a letter, only where the shaper joined both sides (known fault `joined-caret`). A
   * click does not find the stop either.
   */
  readonly passedJoined?: (() => void) | undefined;
  /** Pieces of a line may lie over each other, as beside a box narrower than a word: a click there has two answers. */
  readonly mayOverlap?: boolean;
  /** The same for a joiner between a letter, mark or icon and an emoji (known fault `joiner-emoji-caret`). */
  readonly passedJoiner?: (() => void) | undefined;
}

/** Asks a text about one caret position, or about every one. Returns the first broken answer. */
export function checkCarets(
  object: Queries & { glyphs(): GlyphLayoutInspection },
  text: string,
  choose: Random,
  questions: CaretQuestions,
): string | null {
  const stops = boundaries(text);
  let clusters: ReadonlySet<number> | undefined;
  /** Who is told when a step passes over a stop, or undefined when none may. */
  const passes = (stop: number): (() => void) | undefined => {
    const [before, after] = [text.slice(0, stop), text.slice(stop)];
    const joined =
      JOINER_BEFORE.test(before) && EMOJI_AFTER.test(after)
        ? questions.passedJoiner
        : MARKS_BEFORE.test(before) || MARK_AFTER.test(after)
          ? questions.passedJoined
          : undefined;
    if (joined !== undefined) {
      clusters ??= new Set(object.glyphs().clusters);
      if (!clusters.has(stop)) return joined;
    }
    // Last, because it is the widest: a joiner is an invisible character as well.
    return INVISIBLE_BEFORE.test(before) || INVISIBLE_AFTER.test(after) ? questions.passedInvisible : undefined;
  };
  for (const offset of questions.every ? stops : [choose.pick(stops)]) {
    for (const affinity of questions.every ? AFFINITIES : [choose.pick(AFFINITIES)]) {
      const mayMissHit = questions.mayOverlap === true || passes(offset) !== undefined;
      const found = checkCaret(object, stops, passes, offset, affinity, choose, mayMissHit);
      if (found !== null) return found;
    }
  }
  return null;
}

function checkCaret(
  object: Queries,
  stops: readonly number[],
  passes: (stop: number) => (() => void) | undefined,
  offset: number,
  affinity: (typeof AFFINITIES)[number],
  choose: Random,
  mayMissHit: boolean,
): string | null {
  const position = { offset, affinity } as const;
  const at = `${affinity} ${String(offset)}`;
  const caret = object.caret(position);
  if (![caret.rect.x, caret.rect.y, caret.rect.height].every(Number.isFinite)) return `caret ${at} is not finite`;

  const next = object.move(position, 'forward', 'grapheme').position.offset;
  const nearest = stops.find((stop) => stop > offset) ?? offset;
  if (next !== nearest) {
    const passed = stops.filter((stop) => stop > offset && stop < next).map(passes);
    if (!stops.includes(next) || next < offset || passed.length === 0 || passed.includes(undefined)) {
      return `forward from ${at} is ${String(next)}, not ${String(nearest)}`;
    }
    passed[0]!();
  }
  if (next !== offset) {
    const back = object.move({ offset: next, affinity: 'downstream' }, 'backward', 'grapheme').position.offset;
    if (back !== offset) {
      const passed = stops.filter((stop) => stop > back && stop <= offset).map(passes);
      if (!stops.includes(back) || back > offset || passed.includes(undefined)) {
        return `forward and back from ${at} is ${String(back)}`;
      }
      passed[0]!();
    }
  }

  for (const direction of ['left', 'right', 'up', 'down', 'forward', 'backward'] as const) {
    const unit = direction === 'up' || direction === 'down' ? 'line' : choose.pick(['grapheme', 'word'] as const);
    const moved = object.move(position, direction, unit).position.offset;
    if (!stops.includes(moved)) return `${direction} by ${unit} from ${at} is ${String(moved)}, inside a grapheme`;
  }

  // A clipped caret is parked where its text is not, so a hit there finds other text.
  if (!caret.clipped && !mayMissHit) {
    const hit = object.hitTest({ x: caret.rect.x, y: caret.rect.y + caret.rect.height / 2 });
    if (!stops.includes(hit.offset)) return `a hit on caret ${at} is ${String(hit.offset)}, inside a grapheme`;
    const found = object.caret(hit);
    // Several offsets may share one place (text without width, both sides of a wrap or of a direction change).
    const places = [found.rect, found.secondary].filter((rect) => rect !== undefined);
    const wanted = [caret.rect, caret.secondary].filter((rect) => rect !== undefined);
    if (!places.some((place) => wanted.some((want) => sameCaret(place, want)))) {
      return `a hit on caret ${at} (${rectText(caret.rect)}) finds ${hit.affinity} ${String(hit.offset)} (${rectText(found.rect)})`;
    }
  }

  const [start, end] = [offset, choose.pick(stops)].sort((left, right) => left - right) as [number, number];
  for (const rect of object.rangeRects(start, end)) {
    if (![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) || rect.width < 0 || rect.height < 0) {
      return `rangeRects(${String(start)}, ${String(end)}) holds ${rectText(rect)}`;
    }
  }
  return null;
}

const rectText = (rect: Rect): string =>
  [rect.x, rect.y, rect.width, rect.height].map((value) => value.toFixed(3)).join(' ');
