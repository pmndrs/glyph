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

export interface CaretQuestions {
  /** Ask about every position, not about one. */
  readonly every: boolean;
  /**
   * Accepts that a move passes over a stop beside a character no font draws, and is told each time (known fault
   * `invisible-caret`).
   */
  readonly passedInvisible?: (() => void) | undefined;
}

/** Asks a text about one caret position, or about every one. Returns the first broken answer. */
export function checkCarets(
  object: Queries,
  text: string,
  choose: Random,
  { every, passedInvisible }: CaretQuestions,
): string | null {
  const stops = boundaries(text);
  const certain =
    passedInvisible !== undefined
      ? stops.filter((stop) => !INVISIBLE_BEFORE.test(text.slice(0, stop)) && !INVISIBLE_AFTER.test(text.slice(stop)))
      : stops;
  if (certain.length === 0) return null;
  const offsets = every ? certain : [choose.pick(certain)];
  for (const offset of offsets) {
    for (const affinity of every ? AFFINITIES : [choose.pick(AFFINITIES)]) {
      const found = checkCaret(object, stops, certain, offset, affinity, choose, passedInvisible);
      if (found !== null) return found;
    }
  }
  return null;
}

function checkCaret(
  object: Queries,
  stops: readonly number[],
  certain: readonly number[],
  offset: number,
  affinity: (typeof AFFINITIES)[number],
  choose: Random,
  passedInvisible: (() => void) | undefined,
): string | null {
  const position = { offset, affinity } as const;
  const at = `${affinity} ${String(offset)}`;
  const caret = object.caret(position);
  if (![caret.rect.x, caret.rect.y, caret.rect.height].every(Number.isFinite)) return `caret ${at} is not finite`;

  const next = object.move(position, 'forward', 'grapheme').position.offset;
  // With nothing skipped, `certain` holds every stop, and the next one is the only right answer.
  const furthest = certain.find((stop) => stop > offset) ?? stops.at(-1)!;
  const expected = stops.includes(next) && next <= furthest && (next > offset || offset === stops.at(-1));
  if (!expected) return `forward from ${at} is ${String(next)}, not ${String(furthest)}`;
  if (next !== (stops.find((stop) => stop > offset) ?? offset)) passedInvisible?.();
  if (next !== offset) {
    const back = object.move({ offset: next, affinity: 'downstream' }, 'backward', 'grapheme').position.offset;
    if (back !== offset) return `forward and back from ${at} is ${String(back)}`;
  }

  for (const direction of ['left', 'right', 'up', 'down', 'forward', 'backward'] as const) {
    const unit = direction === 'up' || direction === 'down' ? 'line' : choose.pick(['grapheme', 'word'] as const);
    const moved = object.move(position, direction, unit).position.offset;
    if (!stops.includes(moved)) return `${direction} by ${unit} from ${at} is ${String(moved)}, inside a grapheme`;
  }

  // A clipped caret is parked where its text is not, so a hit there finds other text.
  if (!caret.clipped) {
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
