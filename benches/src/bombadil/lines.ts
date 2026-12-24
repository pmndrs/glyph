// Questions about one layout, without a second one to compare it with: a fault that edited and fresh texts share is
// found only so. The rules are those written down for the engine, not read from its code:
// - Lines are filled greedily (D-043), at the break places of Unicode (UAX #14, D-187).
// - A word is broken inside only when it is wider than a line, and then where shaping allows it (D-189).
// - The space that ends a line hangs and takes no room (D-257).
// - A break that is legal but reaches into shaping is taken, and its two sides are shaped again (0.2.0).
// Each question is asked only where these rules leave one answer; `null` means nothing is wrong.
import { glyphFlags, type GlyphLayoutInspection } from '@pmndrs/glyph';

import type { TextModel } from './contract';

/** More than the rounding of a place, a width or a height. */
const ROUNDING = 0.05;
/** How much of the font size a pair of glyphs may move closer or apart when a line ends between them. */
const KERNING = 0.2;

type Rect = readonly [left: number, top: number, right: number, bottom: number];
interface Column {
  readonly bounds: Rect;
  /** The boxes with their margins, and whether each is as wide as the column. */
  readonly boxes: readonly { readonly rect: Rect; readonly wide: boolean }[];
}
interface Cluster {
  readonly start: number;
  /** First glyph. */
  readonly glyph: number;
  advance: number;
  left: number;
  right: number;
  size: number;
  readonly safe: boolean;
}
interface Line {
  readonly index: number;
  readonly start: number;
  readonly end: number;
  readonly top: number;
  readonly bottom: number;
  /** In the order of the text. */
  readonly clusters: readonly Cluster[];
  readonly column: number;
}
/** Is told of a known fault, and says whether the run avoids it. */
export type Avoids = (
  name: 'rtl-space-break' | 'gap-under-box' | 'marked-space-hangs' | 'invisible-hides-break',
) => boolean;
export interface Lines {
  /** How many lines, letters or words a question looked at. */
  checked: number;
  readonly text: string;
  readonly model: TextModel;
  readonly lines: readonly Line[];
  readonly columns: readonly Column[];
  readonly layout: GlyphLayoutInspection;
}

/** The columns of a text, or undefined when a shape is not a rectangle or the text has no width. */
function columnsOf({ flow, layout, width }: TextModel): readonly Column[] | undefined {
  if (flow === undefined) {
    if (width === null) return undefined;
    const { count, gap = 0 } = layout.columns ?? { count: 1 };
    const inline = (width - (count - 1) * gap) / count;
    return Array.from({ length: count }, (_, index) => ({
      bounds: [index * (inline + gap), 0, index * (inline + gap) + inline, Infinity] as const,
      boxes: [],
    }));
  }
  const columns: Column[] = [];
  for (const { shape, exclusions = [] } of flow.regions) {
    if (shape.kind !== 'rectangle') return undefined;
    const { bounds } = shape;
    const boxes: Column['boxes'][number][] = [];
    for (const { shape: box, marginInline = 0, marginBlock = 0 } of exclusions) {
      if (box.kind !== 'rectangle') return undefined;
      const [left, top, right, bottom] = box.bounds;
      const rect = [left - marginInline, top - marginBlock, right + marginInline, bottom + marginBlock] as const;
      boxes.push({ rect, wide: rect[0] <= bounds[0] && rect[2] >= bounds[2] });
    }
    columns.push({ bounds, boxes });
  }
  return columns;
}

const HARD_BREAK = /[\n\v\f\r\u0085\u2028\u2029]/u;

/** One layout as lines of clusters, or undefined when no question here has one answer for it. */
export function linesOf(model: TextModel, layout: GlyphLayoutInspection): Lines | undefined {
  const { text } = model;
  if (model.layout.dropCap !== undefined) return undefined;
  const columns = columnsOf(model);
  if (columns === undefined) return undefined;
  // `glyphAdvances` leaves out the space between letters and words; a cluster may hold more than one letter.
  const styles = [model.style, ...model.spans.map(({ style }) => style)];
  const letters = Math.max(...styles.map(({ letterSpacing }) => letterSpacing ?? model.style.letterSpacing ?? 0));
  const words = Math.max(...styles.map(({ wordSpacing }) => wordSpacing ?? model.style.wordSpacing ?? 0));
  const spacing = (part: string): number =>
    letters * (letters > 0 ? part.length : 1) + words * (part.match(/\s/gu)?.length ?? 0);
  const lines = layout.lines.map((line): Line => {
    const clusters = new Map<number, Cluster>();
    for (let glyph = line.glyphStart; glyph < line.glyphStart + line.glyphCount; glyph += 1) {
      const start = layout.clusters[glyph]!;
      const [left, advance] = [layout.x[glyph]!, layout.glyphAdvances[glyph]!];
      const known = clusters.get(start);
      if (known === undefined) {
        clusters.set(start, {
          start,
          glyph,
          advance,
          left,
          right: left + advance,
          size: layout.glyphFontSizes[glyph]!,
          safe: (layout.glyphFlags[glyph]! & glyphFlags.unsafeToBreak) === 0,
        });
      } else {
        known.advance += advance;
        known.left = Math.min(known.left, left);
        known.right = Math.max(known.right, left + advance);
      }
    }
    const ordered = [...clusters.values()].sort((one, other) => one.start - other.start);
    for (const [index, cluster] of ordered.entries())
      cluster.advance += spacing(text.slice(cluster.start, ordered[index + 1]?.start ?? line.textEnd));
    const inked = ordered.find(({ start }) => /\S/u.test(text[start] ?? ''));
    const top = line.baseline - line.ascent;
    return {
      index: line.index,
      start: line.textStart,
      end: line.textEnd,
      top,
      bottom: top + line.lineHeight,
      clusters: ordered,
      column:
        inked === undefined
          ? -1
          : columns.findIndex(({ bounds }) => inked.left >= bounds[0] - 1 && inked.left < bounds[2]),
    };
  });
  return { checked: 0, text, model, lines, columns, layout };
}

const sum = (clusters: readonly Cluster[]): number => clusters.reduce((total, { advance }) => total + advance, 0);
const slack = (clusters: readonly Cluster[]): number => KERNING * Math.max(0, ...clusters.map(({ size }) => size));

/** The room of every line, where that is the same for all of them. */
function lineWidth({ columns, model }: Lines): number | undefined {
  if (columns.some(({ boxes }) => boxes.some(({ wide }) => !wide))) return undefined;
  const widths = columns.map(({ bounds }) => bounds[2] - bounds[0]);
  if (widths.some((width) => Math.abs(width - widths[0]!) > ROUNDING)) return undefined;
  return widths[0]! - (model.layout.firstLineIndent ?? 0);
}

/** Where a line may break whatever the text around: after spaces between two words, and between two Han letters. */
const SPACE_BREAK = /(?<=[\p{L}\p{N}]\p{M}* +)(?=(?![\p{sc=Han}])[\p{L}\p{N}])|(?<=\p{sc=Han})(?=\p{sc=Han})/gu;
const breaksIn = (text: string): number[] => Array.from(text.matchAll(SPACE_BREAK), ({ index }) => index);
/** Where the text of a line ends that takes room: spaces hang, and invisible characters draw nothing. */
const hung = (text: string, start: number, end: number): number =>
  start + text.slice(start, end).replace(/[\s\p{Default_Ignorable_Code_Point}]+$/u, '').length;
const quote = (text: string): string => JSON.stringify(text.length > 40 ? `${text.slice(0, 40)}…` : text);

/**
 * What the next line starts with, up to a place where a break is legal: in `character` wrap its first cluster that shaping
 * can part from the rest. Undefined when that place is on a line after.
 */
function firstPiece({ text, model }: Lines, next: Line): readonly Cluster[] | undefined {
  const rest = text.slice(next.start);
  const legal = [...breaksIn(rest), rest.search(HARD_BREAK), rest.length].filter((place) => place > 0);
  const end =
    model.layout.wrap === 'character'
      ? next.clusters.find(({ start, safe }) => start > next.start && safe)?.start
      : next.start + Math.min(...legal);
  if (end === undefined) return undefined;
  if (/\S/u.test(text.slice(next.end, end))) return undefined;
  const inked = hung(text, next.start, end);
  return next.clusters.filter(({ start }) => start < inked);
}

/** 1. A line is as full as it can be: what the next one starts with would not have fitted on it. */
function fullLines(lines: Lines, avoids: Avoids): string | null {
  const width = lineWidth(lines);
  const { text, model } = lines;
  // A justified line does not show the width its spaces have by themselves.
  if (width === undefined || model.layout.wrap === 'none' || model.layout.align === 'justify') return null;
  for (const [index, line] of lines.lines.entries()) {
    const next = lines.lines[index + 1];
    if (next === undefined || HARD_BREAK.test(text.slice(line.start, next.start)) || line.clusters.length === 0)
      continue;
    if (next === lines.lines.at(-1) && lines.layout.overflowed) continue;
    const piece = firstPiece(lines, next);
    if (piece === undefined || piece.length === 0) continue;
    lines.checked += 1;
    const left = width - sum(line.clusters) - sum(piece) - slack([...piece, line.clusters.at(-1)!]);
    if (left > 0) {
      const after = next.clusters[piece.length];
      // An unsafe break after the piece, in a line with right-to-left letters or in such a paragraph.
      const mixed = model.style.direction === 'rtl' || lines.layout.glyphBidiLevels.some((level) => level % 2 === 1);
      const space = next.clusters.find(({ start }) => start > piece.at(-1)!.start && start >= (after?.start ?? 0));
      const unsafe =
        space !== undefined &&
        next.clusters.some(({ start, safe }) => start >= space.start && start <= space.start + 1 && !safe);
      if (mixed && unsafe && avoids('rtl-space-break')) continue;
      const word = quote(text.slice(next.start, hung(text, next.start, (piece.at(-1)?.start ?? next.start) + 1)));
      return `line ${String(line.index)} ${quote(text.slice(line.start, line.end))} has room for ${word} and ${left.toFixed(2)} px more`;
    }
  }
  return null;
}

/** 2. No line is wider than its column, unless nothing in it can break. */
function narrowLines(lines: Lines, avoids: Avoids): string | null {
  const { text, model, columns } = lines;
  if (model.layout.wrap === 'none') return null;
  for (const line of lines.lines) {
    if (line.column === -1) continue;
    const [left, , right] = columns[line.column]!.bounds;
    const inked = hung(text, line.start, line.end);
    const seen = line.clusters.filter(({ start }) => start < inked);
    // Beside a box a line has several pieces, each with a width of its own.
    const beside = columns[line.column]!.boxes.some(
      ({ rect, wide }) => !wide && rect[1] < line.bottom && rect[3] > line.top,
    );
    if (seen.length === 0 || beside) continue;
    lines.checked += 1;
    const outside = Math.max(
      left - Math.min(...seen.map((one) => one.left)),
      Math.max(...seen.map((one) => one.right)) - right,
    );
    // Closer letters move the last edge, once more for each invisible one after it.
    const closer = Math.max(0, -(model.style.letterSpacing ?? 0)) * (1 + line.end - inked);
    if (outside <= ROUNDING + closer) continue;
    // Known fault `marked-space-hangs`: a space with a mark on it, which draws, hangs like one without.
    if (/\s[\p{M}\u200d]+\s*$/u.test(text.slice(line.start, inked)) && avoids('marked-space-hangs')) continue;
    const places =
      model.layout.wrap === 'character'
        ? seen.slice(1).flatMap(({ start, safe }) => (safe ? [start] : []))
        : breaksIn(text.slice(line.start, inked)).map((place) => line.start + place);
    if (places.length === 0) continue;
    // Known fault `rtl-space-break`: a line of a right-to-left paragraph does not break at a space when shaping reaches
    // across it.
    const unsafe = places.every((place) => seen.some(({ start, safe }) => start === place && !safe));
    if (unsafe && model.style.direction !== 'ltr' && avoids('rtl-space-break')) continue;
    return `line ${String(line.index)} ${quote(text.slice(line.start, line.end))} is ${outside.toFixed(2)} px wider than its column`;
  }
  return null;
}

/** 3. No letter lies in a box or its margin, unless it is alone in its piece of the line, where nothing can break. */
function lettersOutsideBoxes(all: Lines): string | null {
  const { text, lines, columns } = all;
  for (const line of lines) {
    if (line.column === -1) continue;
    for (const { rect } of columns[line.column]!.boxes) {
      if (rect[3] <= line.top + ROUNDING || rect[1] >= line.bottom - ROUNDING) continue;
      const seen = line.clusters.filter(({ start }) => /\S/u.test(text[start] ?? ''));
      const inside = seen.filter(({ left, right }) => right > rect[0] + ROUNDING && left < rect[2] - ROUNDING);
      all.checked += seen.length;
      for (const cluster of inside) {
        const before = line.clusters[line.clusters.indexOf(cluster) - 1];
        const touches =
          cluster.safe &&
          before !== undefined &&
          (Math.abs(before.right - cluster.left) < ROUNDING || Math.abs(before.left - cluster.right) < ROUNDING);
        if (touches)
          return `${quote(text.slice(cluster.start, cluster.start + 1))} at ${String(cluster.start)} in line ${String(line.index)} is at ${cluster.left.toFixed(2)}..${cluster.right.toFixed(2)}, in the box ${rect.join(', ')}`;
      }
    }
  }
  return null;
}

/** Letters that no rule of UAX #14 parts: those of scripts that put spaces between words. */
const LETTER = '[\\p{sc=Latn}\\p{sc=Grek}\\p{sc=Cyrl}\\p{sc=Arab}\\p{sc=Deva}\\p{sc=Beng}]';
const LETTER_BEFORE = new RegExp(`(?=${LETTER})\\p{L}\\p{M}*$`, 'u');
const LETTER_AFTER = new RegExp(`^(?=${LETTER})\\p{L}`, 'u');

/** 4. A word is broken inside only when it does not fit on a line of its own. */
function wholeWords(lines: Lines, avoids: Avoids): string | null {
  const width = lineWidth(lines);
  const { text, model } = lines;
  if (width === undefined || model.layout.wrap === 'character' || lines.layout.overflowed) return null;
  if (model.layout.align === 'justify') return null;
  const clusters = lines.lines.flatMap((line) => line.clusters);
  for (const line of lines.lines.slice(1)) {
    if (!LETTER_BEFORE.test(text.slice(0, line.start)) || !LETTER_AFTER.test(text.slice(line.start))) continue;
    const start = line.start - /\S*$/u.exec(text.slice(0, line.start))![0].length;
    const end = line.start + /^\S*/u.exec(text.slice(line.start))![0].length;
    const word = clusters.filter((cluster) => cluster.start >= start && cluster.start < end);
    lines.checked += 1;
    const left = width - sum(word) - slack(word);
    // Known fault `invisible-hides-break`: without a glyph of its own, a direction mark after a space joins the cluster of
    // the space, and the line does not break between them.
    const hidden = start > 0 && !clusters.some((cluster) => cluster.start === start);
    if (hidden && avoids('invisible-hides-break')) continue;
    if (model.layout.wrap === 'none' || left > 0)
      return `${quote(text.slice(start, end))} is broken before line ${String(line.index)} and would fit on one line, with ${left.toFixed(2)} px more`;
  }
  return null;
}

/**
 * Lines stand as high as they fit: no line could move up in its column without touching a box, with its margin, or the
 * line above. Asked where every box is as wide as its column and all lines have one height. It does not say that a line
 * ends inside its column.
 */
function highLines(all: Lines, avoids: Avoids): string | null {
  const { lines, columns, model } = all;
  if (model.flow === undefined || columns.some(({ boxes }) => boxes.some(({ wide }) => !wide))) return null;
  const height = lines[0] === undefined ? 0 : lines[0].bottom - lines[0].top;
  if (lines.some(({ top, bottom }) => Math.abs(bottom - top - height) > ROUNDING)) return null;
  // The column and the end of the line above, or undefined after an empty line, which does not show its column.
  let above: { readonly column: number; readonly bottom: number } | undefined = { column: -1, bottom: 0 };
  for (const { index, top, bottom, column } of lines) {
    const before = above;
    above = column === -1 ? undefined : { column, bottom };
    if (before === undefined || column === -1 || column < before.column) continue;
    const { bounds, boxes } = columns[column]!;
    const from = column === before.column ? before.bottom : bounds[1];
    all.checked += 1;
    const higher = [from, ...boxes.map(({ rect }) => rect[3])].filter(
      (place) =>
        place >= from &&
        place < top - ROUNDING &&
        boxes.every(({ rect }) => rect[3] <= place || rect[1] >= place + height),
    );
    if (higher.length === 0 || (!higher.includes(from) && avoids('gap-under-box'))) continue;
    return `line ${String(index)} stands at ${top.toFixed(2)} and fits at ${Math.min(...higher).toFixed(2)}`;
  }
  return null;
}

const ASK = {
  full: fullLines,
  narrow: narrowLines,
  boxes: lettersOutsideBoxes,
  words: wholeWords,
  high: highLines,
} as const satisfies Record<string, (lines: Lines, avoids: Avoids) => string | null>;
export type Question = keyof typeof ASK;
export const QUESTIONS = Object.keys(ASK) as Question[];

export function ask(
  question: Question,
  lines: Lines,
  avoids: Avoids,
): { readonly checked: number; readonly problem: string | null } {
  lines.checked = 0;
  const problem = ASK[question](lines, avoids);
  return { checked: lines.checked, problem };
}

/** The layout with the fault planted that `question` must find. */
export function spoil(question: Question, layout: GlyphLayoutInspection): GlyphLayoutInspection {
  // Letters a tenth as wide leave room on every line, and in every word.
  if (question === 'full' || question === 'words')
    return { ...layout, glyphAdvances: layout.glyphAdvances.map((advance) => advance / 10) };
  if (question === 'narrow') return { ...layout, x: layout.x.map((x) => x - 1) };
  if (question === 'boxes') {
    const lines = layout.lines.map((line) => ({ ...line, baseline: line.baseline + line.lineHeight / 2 }));
    return { ...layout, lines };
  }
  return { ...layout, lines: layout.lines.map((line) => ({ ...line, baseline: line.baseline + line.index / 2 })) };
}
