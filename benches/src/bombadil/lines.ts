// Questions about one layout, without a second one to compare it with: a fault that edited and fresh texts share is
// found only so. The rules are those written down for the engine, not read from its code:
// - Lines are filled greedily (D-043), at the break places of Unicode (UAX #14, D-187).
// - A word is broken inside only when it is wider than a line, and then between any two graphemes, whose sides are both
//   shaped again (decisions/words-too-long-break-anywhere.md).
// - The space that ends a line hangs and takes no room (D-257).
// - A break that is legal but reaches into shaping is taken, and its two sides are shaped again (0.2.0).
// Each question is asked only where these rules leave one answer; `null` means nothing is wrong.
import { glyphFlags, type GlyphLayoutInspection, type LayoutBox } from '@pmndrs/glyph';

import type { TextModel } from './contract';
import { boundaries } from './model.ts';

/** More than the rounding of a place, a width or a height. */
const ROUNDING = 0.05;
/** How much of the font size a pair of glyphs may move closer or apart when a line ends between them. */
const KERNING = 0.2;

type Rect = readonly [left: number, top: number, right: number, bottom: number];
interface Column {
  readonly bounds: Rect;
  /** The boxes with their margins, and whether each is as wide as the column. */
  readonly boxes: readonly { readonly rect: Rect; readonly wide: boolean; readonly side: string }[];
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
  name:
    | 'marked-space-hangs'
    | 'empty-line-left-out'
    | 'flow-without-width'
    | 'exact-gap'
    | 'word-over-box'
    | 'kerned-word-never-breaks',
) => boolean;
export interface Lines {
  /** How many lines, letters or words a question looked at. */
  checked: number;
  readonly text: string;
  readonly model: TextModel;
  readonly lines: readonly Line[];
  readonly columns: readonly Column[];
  readonly layout: GlyphLayoutInspection;
  /** The selection rectangles of a range of the text. */
  readonly select: Select;
}
export type Select = (start: number, end: number) => readonly LayoutBox[];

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
    for (const { shape: box, marginInline = 0, marginBlock = 0, wrapSide = 'both' } of exclusions) {
      if (box.kind !== 'rectangle') return undefined;
      const [left, top, right, bottom] = box.bounds;
      const rect = [left - marginInline, top - marginBlock, right + marginInline, bottom + marginBlock] as const;
      boxes.push({ rect, wide: rect[0] <= bounds[0] && rect[2] >= bounds[2], side: wrapSide });
    }
    columns.push({ bounds, boxes });
  }
  return columns;
}

/** Letters and characters that make a paragraph, or a part of one, run right to left. */
const RIGHT_TO_LEFT = /[\p{sc=Arab}\p{sc=Hebr}\u061c\u200f\u202b\u202e\u2067]/u;
const MARKED_SPACE = /\s[\p{M}\u200d]+\s*$/u;
const HARD_BREAK = /[\n\v\f\r\u0085\u2028\u2029]/u;

const PARAGRAPH_END = /[\n\r\u0085\u2029]/u;
/** What has a direction of its own: letters, the marks that take room beside one, icons for private use, flag letters and
 * the danda. */
const STRONG = /[\p{L}\p{Mc}\p{Nl}\p{Co}\p{RI}\u0964\u0965\u061c\u200e\u200f]/u;

/** Whether the paragraph of a place in a text runs right to left: by its style, or else as rules P2 and P3 of UAX 9 say. */
function startsAtRight(text: string, { style }: TextModel, at: number): boolean {
  if (style.direction === 'ltr' || style.direction === 'rtl') return style.direction === 'rtl';
  const start = Math.max(
    0,
    ...Array.from(text.slice(0, at).matchAll(/[\n\r\u0085\u2029]/gu), ({ index }) => index + 1),
  );
  let isolates = 0;
  for (const [character] of text.slice(start).matchAll(/[^]/gu)) {
    if (PARAGRAPH_END.test(character)) return false;
    if (/[\u2066-\u2068]/u.test(character)) isolates += 1;
    else if (character === '\u2069') isolates = Math.max(0, isolates - 1);
    else if (isolates === 0 && STRONG.test(character)) return RIGHT_TO_LEFT.test(character);
  }
  return false;
}

/** One layout as lines of clusters, or undefined when no question here has one answer for it. */
export function linesOf(model: TextModel, layout: GlyphLayoutInspection, select: Select): Lines | undefined {
  const { text } = model;
  if (model.layout.dropCap !== undefined) return undefined;
  const columns = columnsOf(model);
  if (columns === undefined) return undefined;
  // `glyphAdvances` leaves out the space between letters and words; a cluster may hold more than one letter.
  const styles = [model.style, ...model.spans.map(({ style }) => style)];
  const letters = Math.max(...styles.map(({ letterSpacing }) => letterSpacing ?? model.style.letterSpacing ?? 0));
  const words = Math.max(...styles.map(({ wordSpacing }) => wordSpacing ?? model.style.wordSpacing ?? 0));
  const spacing = (part: string): number =>
    // Invisible characters take none.
    letters * (letters > 0 ? part.replace(/\p{Default_Ignorable_Code_Point}/gu, '').length : 1) +
    words * (part.match(/[ \t\u00a0]/gu)?.length ?? 0);
  let column = 0;
  let above = -Infinity;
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
        // A mark without an advance may be drawn beyond its letter, and takes no room there.
        const [bare, mark] = [known.right === known.left, advance === 0];
        known.advance += advance;
        if (!mark) known.left = bare ? left : Math.min(known.left, left);
        if (!mark) known.right = bare ? left + advance : Math.max(known.right, left + advance);
      }
    }
    const ordered = [...clusters.values()].sort((one, other) => one.start - other.start);
    for (const [index, cluster] of ordered.entries())
      cluster.advance += spacing(text.slice(cluster.start, ordered[index + 1]?.start ?? line.textEnd));
    const inked = ordered.filter(({ start }) => /[^\s\p{Default_Ignorable_Code_Point}]/u.test(text[start] ?? ''));
    const top = line.baseline - line.ascent;
    // A line that is too wide may reach into another column, but its start edge stands in its own. Columns are filled in
    // order, and only a new column brings a line back up.
    const holding = (x: number): number => columns.findIndex(({ bounds }) => x >= bounds[0] - 1 && x <= bounds[2] + 1);
    const edges = inked.length === 0 ? [] : [leftOf(inked), rightOf(inked)];
    // Letters set closer let the last one reach past the right edge.
    if (startsAtRight(text, model, line.textStart) && edges.length > 0) edges.unshift(edges.pop()! - closerBy(model));
    const ends = edges.map(holding).filter((end) => end !== -1);
    const later = ends.filter((end) => (top < above - ROUNDING ? end > column : end >= column));
    column = later[0] ?? ends[0] ?? column;
    if (ends.length > 0) above = top;
    return {
      index: line.index,
      start: line.textStart,
      end: line.textEnd,
      top,
      bottom: top + line.lineHeight,
      clusters: ordered,
      column: ends.length === 0 ? -1 : column,
    };
  });
  return { checked: 0, text, model, lines, columns, layout, select };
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

/** How much closer negative letter spacing brings two letters, in any part of a text. */
const closerBy = ({ style, spans }: TextModel): number =>
  Math.max(0, ...[style, ...spans.map((span) => span.style)].map(({ letterSpacing }) => -(letterSpacing ?? 0)));

/** How much narrower negative word spacing makes a space, in any part of a text. */
const narrowerBy = ({ style, spans }: TextModel): number =>
  Math.max(0, ...[style, ...spans.map((span) => span.style)].map(({ wordSpacing }) => -(wordSpacing ?? 0)));

/** Known fault `flow-without-width`: without a width, lines are aligned to the widest place of all regions, not to theirs. */
const freeFlow = ({ model }: Lines): boolean => model.flow !== undefined && model.width === null;

/** Where a line may break whatever the text around: after spaces between two words, and between two Han letters. */
const SPACE_BREAK = /(?<=[\p{L}\p{N}]\p{M}* +)(?=(?![\p{sc=Han}])[\p{L}\p{N}])|(?<=\p{sc=Han})(?=\p{sc=Han})/gu;
const breaksIn = (text: string): number[] => Array.from(text.matchAll(SPACE_BREAK), ({ index }) => index);
/** Where the text of a line ends that takes room: spaces hang, and invisible characters draw nothing. */
const hung = (text: string, start: number, end: number): number =>
  start +
  text.slice(start, end).replace(/[ \t\u3000\n\v\f\r\u0085\u2028\u2029\p{Default_Ignorable_Code_Point}]+$/u, '').length;
const quote = (text: string): string => JSON.stringify(text.length > 40 ? `${text.slice(0, 40)}…` : text);

/**
 * Whether a line may end before a cluster inside a word: between any two graphemes, though not before a space, which hangs.
 * The engine still leaves out places that are not `safe`, where shaping reaches across: `kerned-word-never-breaks`.
 */
const opens = (text: string, { start }: Cluster): boolean =>
  !/^[\s\p{M}\p{Default_Ignorable_Code_Point}]/u.test(text.slice(start)) &&
  !/\p{Default_Ignorable_Code_Point}$/u.test(text.slice(0, start));
/** Joined letters take other forms when they are parted, and so other widths. */
const joined = (text: string, { start }: Cluster): boolean =>
  /\p{sc=Arab}\p{M}*$/u.test(text.slice(0, start)) && /^\p{sc=Arab}/u.test(text.slice(start));

/**
 * What the next line starts with, up to a place where a break is legal: in `character` wrap its first cluster that shaping
 * can part from the rest, or with `anywhere` its first grapheme. Undefined when that place is on a line after.
 */
function firstPiece({ text, model }: Lines, next: Line, anywhere = false): readonly Cluster[] | undefined {
  const rest = text.slice(next.start);
  const legal = [...breaksIn(rest), rest.search(HARD_BREAK), rest.length].filter((place) => place > 0);
  const end =
    model.layout.wrap === 'character'
      ? next.clusters.find(
          (one) => one.start > next.start && (one.safe || (anywhere && opens(text, one) && !joined(text, one))),
        )?.start
      : next.start + Math.min(...legal);
  if (end === undefined) return undefined;
  if (/\S/u.test(text.slice(next.end, end))) return undefined;
  const inked = hung(text, next.start, end);
  return next.clusters.filter(({ start }) => start < inked);
}

/** The advance of a cluster with the spacing of its own part of the text; `advance` has the widest of the whole text. */
export function ownAdvance({ text, model, layout }: Lines, { start, glyph }: Cluster): number {
  const { letterSpacing = model.style.letterSpacing ?? 0, wordSpacing = model.style.wordSpacing ?? 0 } =
    model.spans.findLast((span) => span.start <= start && start < span.end)?.style ?? {};
  let own = letterSpacing + (/^[ \t\u00a0]/u.test(text.slice(start)) ? wordSpacing : 0);
  for (let one = glyph; layout.clusters[one] === start; one += 1) own += layout.glyphAdvances[one]!;
  return own;
}

/**
 * Whether the engine may have left out a break of this text because shaping reaches across the place
 * (`kerned-word-never-breaks`). An engine that breaks there lays the text out in another way.
 */
export function leavesOutBreak(all: Lines): boolean {
  const { text, model, lines } = all;
  if (model.layout.wrap === 'none') return false;
  // A justified line does not show how wide its letters are by themselves.
  const width = model.layout.align === 'justify' ? undefined : lineWidth(all);
  const rooms = (clusters: readonly Cluster[]): number =>
    clusters.reduce((total, one) => total + ownAdvance(all, one), 0);
  // Also after a joiner, where a word that is too long may break.
  const left = ({ start, safe }: Cluster): boolean => !safe && !/^[\s\p{M}]/u.test(text.slice(start));
  // A ligature is one cluster of several characters, and has no place to break inside.
  const ligates = ({ clusters, end }: Line, at: number): boolean =>
    /^\p{L}/u.test(text.slice(clusters[at]!.start)) &&
    boundaries(text.slice(clusters[at]!.start, clusters[at + 1]?.start ?? hung(text, clusters[at]!.start, end)))
      .length > 2;
  const inside = (line: Line): boolean => line.clusters.some((one, at) => (at > 0 && left(one)) || ligates(line, at));
  // Between a letter and a sign a line may break before a word is torn.
  const sign = ({ start }: Cluster): boolean =>
    !/\p{L}\p{M}*$/u.test(text.slice(0, start)) || !/^\p{L}/u.test(text.slice(start));
  return lines.some((line, index) => {
    const own = line.clusters.filter(({ start }) => start < hung(text, line.start, line.end));
    const next = lines[index + 1];
    // Too wide, or in regions, where the width of the place is not known here.
    if (inside({ ...line, clusters: own }) && (width === undefined || rooms(own) > width + ROUNDING)) return true;
    if (next === undefined || HARD_BREAK.test(text.slice(line.start, next.start))) return false;
    // In `word` wrap a word goes to the next line whole, unless it is torn here already.
    const whole = /\s$/u.test(text.slice(0, next.start));
    if (!whole && own.slice(1).some((one) => left(one) && sign(one))) return true;
    if (model.layout.wrap !== 'character' && whole) return false;
    if (next.clusters.length > 0 && ligates(next, 0)) return true;
    const second = next.clusters[1];
    if (second === undefined || !left(second)) return false;
    return (
      width === undefined ||
      rooms(line.clusters) + ownAdvance(all, next.clusters[0]!) <= width + slack([next.clusters[0]!])
    );
  });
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
    const room = (piece: readonly Cluster[] | undefined): number =>
      // Behind a no-break space that spacing made negative the pen stands before letters already drawn.
      piece === undefined || piece.length === 0 || piece.some(({ advance }) => advance < 0)
        ? -Infinity
        : width - sum(line.clusters) - sum(piece) - slack([...piece, line.clusters.at(-1)!]);
    const over = model.layout.wrap === 'character' ? room(firstPiece(lines, next, true)) : -Infinity;
    const piece = firstPiece(lines, next) ?? [];
    if (piece.length === 0 && over === -Infinity) continue;
    lines.checked += 1;
    const left = room(piece);
    if (left > 0) {
      // Known fault `marked-space-hangs`: after such a space the next line may have no place to break but this one.
      if (/\s\p{M}/u.test(text.slice(line.start, next.end)) && avoids('marked-space-hangs')) continue;
      // Beside a sign the start of a line, which was shaped again, no longer says that shaping reached across: "LT—oT".
      const last = next.clusters.indexOf(piece.at(-1)!);
      const across = [next.clusters[0]!, next.clusters[last + 1]].some(
        (one) => one !== undefined && /[!-@[-`{-~\u2013-\u201d]/u.test(text.slice(one.start - 1, one.start + 1)),
      );
      if (model.layout.wrap === 'character' && across && avoids('kerned-word-never-breaks')) continue;
      const word = quote(text.slice(next.start, hung(text, next.start, (piece.at(-1)?.start ?? next.start) + 1)));
      return `line ${String(line.index)} ${quote(text.slice(line.start, line.end))} has room for ${word} and ${left.toFixed(2)} px more`;
    }
    if (over <= 0 || avoids('kerned-word-never-breaks')) continue;
    return `line ${String(line.index)} ${quote(text.slice(line.start, line.end))} has room for the next letter and ${over.toFixed(2)} px more`;
  }
  return null;
}

/** 2. No line is wider than its column, unless it holds a single grapheme. */
function narrowLines(lines: Lines, avoids: Avoids): string | null {
  const { text, model, columns } = lines;
  if (model.layout.wrap === 'none') return null;
  for (const line of lines.lines) {
    if (line.column === -1) continue;
    const [left, , right] = columns[line.column]!.bounds;
    const inked = hung(text, line.start, line.end);
    // A justified line may make a space at its edge narrower, which still says its own width.
    const seen = line.clusters.filter(
      ({ start }) => start < inked && (model.layout.align !== 'justify' || /\S/u.test(text[start] ?? '')),
    );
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
    // Closer letters and words move the last edge, once more for each letter without a glyph of its own.
    const closer = (closerBy(model) + narrowerBy(model)) * (1 + line.end - line.start - seen.length);
    if (outside <= ROUNDING + closer + offsets(lines, seen)) continue;
    // Known fault `marked-space-hangs`: a space with a mark on it, which draws, hangs like one without.
    // The line cannot end before what hangs either.
    if (/\s\p{M}/u.test(text.slice(line.start, line.end)) && avoids('marked-space-hangs')) continue;
    const spaces = breaksIn(text.slice(line.start, inked)).map((place) => line.start + place);
    // Only between letters: beside a bracket shaping can reach further back than this line, which then does not show it.
    const between = ({ start }: Cluster) =>
      /\p{L}\p{M}*$/u.test(text.slice(0, start)) && /^\p{L}/u.test(text.slice(start));
    const parted =
      model.layout.wrap === 'character'
        ? seen.slice(1).flatMap((one) => (one.safe && between(one) ? [one.start] : []))
        : [];
    const places = [...parted, ...spaces];
    if (places.length === 0) {
      if (!seen.slice(1).some((one) => opens(text, one)) || avoids('kerned-word-never-breaks')) continue;
      return `line ${String(line.index)} ${quote(text.slice(line.start, line.end))} is ${outside.toFixed(2)} px wider than its column, and is not broken inside`;
    }
    return `line ${String(line.index)} ${quote(text.slice(line.start, line.end))} is ${outside.toFixed(2)} px wider than its column`;
  }
  return null;
}

/** 3. No letter lies in a box or its margin. */
function lettersOutsideBoxes(all: Lines, avoids: Avoids): string | null {
  const { text, lines, columns } = all;
  // Nothing breaks there, so no letter can go past a box.
  if (all.model.layout.wrap === 'none') return null;
  for (const line of lines) {
    if (line.column === -1) continue;
    for (const { rect } of columns[line.column]!.boxes) {
      if (rect[3] <= line.top + ROUNDING || rect[1] >= line.bottom - ROUNDING) continue;
      const seen = line.clusters.filter(({ start }) => /\S/u.test(text[start] ?? ''));
      // Closer letters let the last one of a line reach past its end.
      const near = ROUNDING + closerBy(all.model);
      const inside = seen.filter(({ left, right }) => right > rect[0] + near && left < rect[2] - ROUNDING);
      all.checked += seen.length;
      for (const cluster of inside) {
        const before = line.clusters[line.clusters.indexOf(cluster) - 1];
        const touches =
          cluster.safe &&
          before !== undefined &&
          (Math.abs(before.right - cluster.left) < ROUNDING || Math.abs(before.left - cluster.right) < ROUNDING);
        // Known fault `marked-space-hangs`: what follows such a space has no room of its own.
        if (/\s[\p{M}\u200d]/u.test(text.slice(line.start, line.end)) && avoids('marked-space-hangs')) continue;
        if (!touches) {
          // A piece that no place beside the box holds goes below it, or is left out where the column ends there. Browsers
          // put it below the end of the column.
          if (avoids('word-over-box')) continue;
        }
        return `${quote(text.slice(cluster.start, cluster.start + 1))} at ${String(cluster.start)} in line ${String(line.index)} is at ${cluster.left.toFixed(2)}..${cluster.right.toFixed(2)}, in the box ${rect.join(', ')}`;
      }
    }
  }
  return null;
}

/** Letters that no rule of UAX #14 parts: those of scripts that put spaces between words. */
const LETTER = '[\\p{sc=Latn}\\p{sc=Grek}\\p{sc=Cyrl}\\p{sc=Arab}\\p{sc=Deva}\\p{sc=Beng}]';
const LETTER_BEFORE = new RegExp(`(?=${LETTER})\\p{L}\\p{M}*$`, 'u');
/** A no-break space joins two words (LB12). */
const UNBROKEN = '(?:\\S|[\u00a0\u2007\u202f])*';
/** No line starts with these, also not after a space (LB13, LB15d), or, for a mark, because it is one with the space. */
const STAYS = '[\\p{M}\\p{Pe}\\p{Pf}!?,.:;/،؛؟、。]';
/** Where two words are one piece in spite of the space between them. An opening bracket or quote keeps what follows (LB14, LB15a). */
const JOINED = new RegExp(`^\\s+${STAYS}`, 'u');
const LETTER_AFTER = new RegExp(`^(?=${LETTER})\\p{L}`, 'u');

/** 4. A word is broken inside only when it does not fit on a line of its own. */
function wholeWords(lines: Lines): string | null {
  const width = lineWidth(lines);
  const { text, model } = lines;
  if (width === undefined || model.layout.wrap === 'character' || lines.layout.overflowed) return null;
  if (model.layout.align === 'justify') return null;
  const clusters = lines.lines.flatMap((line) => line.clusters);
  for (const line of lines.lines.slice(1)) {
    if (!LETTER_BEFORE.test(text.slice(0, line.start)) || !LETTER_AFTER.test(text.slice(line.start))) continue;
    const start = line.start - new RegExp(`${UNBROKEN}$`, 'u').exec(text.slice(0, line.start))![0].length;
    const end = line.start + new RegExp(`^${UNBROKEN}`, 'u').exec(text.slice(line.start))![0].length;
    const word = clusters.filter((cluster) => cluster.start >= start && cluster.start < end);
    lines.checked += 1;
    const left = width - sum(word) - slack(word);
    // Such words are one piece with their neighbour. For a mark after a space browsers break there, the engine does not.
    const space = start - /\s*$/u.exec(text.slice(0, start))![0].length;
    if ([space, end].some((place) => JOINED.test(text.slice(place)) || /[\p{Ps}\p{Pi}]$/u.test(text.slice(0, place))))
      continue;
    if (model.layout.wrap === 'none' || left > 0)
      return `${quote(text.slice(start, end))} is broken before line ${String(line.index)} and would fit on one line, with ${left.toFixed(2)} px more`;
  }
  return null;
}

/** What a word of plain letters may consist of, so that every cluster is one letter with one glyph. */
const PLAIN = /^[A-Za-z]$/u;

/**
 * 12. Where a word is torn, the line has no room for the next letter; it is itself no wider than its column if it has more
 * than one; and in word wrap the word is wider than a line. The pen says so
 * without a tolerance, but for letters set so close that the pen goes back: then a line may be full and have room later.
 */
function tornWords(all: Lines, avoids: Avoids): string | null {
  const width = lineWidth(all);
  const { text, model, layout, lines } = all;
  if (width === undefined || model.layout.wrap === 'none' || model.layout.align === 'justify') return null;
  if (layout.overflowed || turned(all) || (model.layout.firstLineIndent ?? 0) !== 0) return null;
  const spacingAt = (at: number): number =>
    model.spans.findLast(({ start, end, style }) => start <= at && at < end && style.letterSpacing !== undefined)?.style
      .letterSpacing ??
    model.style.letterSpacing ??
    0;
  /** How far the pen goes for each cluster of a line. */
  const steps = ({ clusters }: Line): readonly number[] =>
    clusters.map(({ left, glyph, start }, index) => {
      const next = clusters[index + 1];
      if (next !== undefined) return next.left - left;
      // Of several glyphs, as a letter with its marks, each takes room.
      let room = spacingAt(start);
      for (let one = glyph; layout.clusters[one] === start; one += 1) room += layout.glyphAdvances[one]!;
      return room;
    });
  const total = (values: readonly number[]): number => values.reduce((one, other) => one + other, 0);
  for (const [index, line] of lines.entries()) {
    const next = lines[index + 1];
    const [last, first] = [line.clusters.at(-1), next?.clusters[0]];
    if (next === undefined || last === undefined || first === undefined || first.start !== next.start) continue;
    if (!PLAIN.test(text.slice(last.start, next.start)) || !PLAIN.test(text[next.start] ?? '')) continue;
    const [taken, following] = [steps(line), steps(next)];
    const forward = [...taken, ...following].every((step) => step >= 0);
    const used = total(taken);
    const what = `line ${String(line.index)} ${quote(text.slice(line.start, line.end))}`;
    const parts = next.clusters.findIndex(({ safe }, at) => at > 0 && safe);
    const piece = total(following.slice(0, parts === -1 ? undefined : parts));
    const whole = parts !== -1 || (lines[index + 2]?.start ?? text.length) === text.length;
    all.checked += 1;
    // The next letter has the width it has at the start of a line, which is another one where shaping reaches across: "ba"
    // is 0.2 px wider in Inter than its two letters. The layout no longer says that shaping did.
    const kerned = slack([last, first]);
    if (forward && whole && used + piece + kerned <= width - ROUNDING)
      return `${what} is torn ${(width - used).toFixed(2)} px before its end, and ${piece.toFixed(2)} px come next`;
    if (
      used > width + ROUNDING &&
      line.clusters.some(({ safe }, at) => at > 0 && safe && total(taken.slice(0, at)) <= width)
    )
      return `${what} is ${(used - width).toFixed(2)} px too wide, and could be torn before`;
    // The same where shaping reaches across the place, which moves letters by a little.
    const letter = forward && following.length > 1 && used + following[0]! + kerned <= width;
    const sooner = used > width + ROUNDING && taken.length > 1 && taken[0]! + kerned <= width;
    if ((letter || sooner) && !avoids('kerned-word-never-breaks'))
      return `${what} is ${used.toFixed(2)} px wide in a column of ${width.toFixed(2)} px, and ${following[0]!.toFixed(2)} px come next`;
    // Where spacing makes an advance negative, the line gets shorter with more letters, and no answer is the right one.
    if (model.layout.wrap === 'character' || !forward) continue;
    const start = next.start - /[A-Za-z]*$/u.exec(text.slice(0, next.start))![0].length;
    const end = next.start + /^[A-Za-z]*/u.exec(text.slice(next.start))![0].length;
    // Only between spaces is it sure that nothing else belongs to the word.
    // An opening bracket or quote is one piece with the word behind its space.
    if (/(?:[^ ]|[\p{Ps}\p{Pi}] +)$/u.test(text.slice(0, start)) || /^[^ ]/u.test(text.slice(end))) continue;
    const word = lines.flatMap((one) => {
      const own = steps(one);
      return one.clusters.flatMap((cluster, at) => (cluster.start >= start && cluster.start < end ? [own[at]!] : []));
    });
    if (word.length === end - start && total(word) + kerned <= width - ROUNDING)
      return `${quote(text.slice(start, end))} is torn after line ${String(line.index)} and is ${total(word).toFixed(2)} px wide, which fits`;
  }
  return null;
}

/** The widest room of a column between two heights, or 0 where boxes leave none. Undefined for boxes side by side. */
function widestRoom({ bounds, boxes }: Column, top: number, bottom: number): number | undefined {
  const cutting = boxes.filter(({ rect }) => rect[1] < bottom && rect[3] > top);
  if (cutting.some(({ wide }) => wide)) return 0;
  if (cutting.length === 0) return bounds[2] - bounds[0];
  if (cutting.length > 1) return undefined;
  const [{ rect, side }] = cutting as [Column['boxes'][number]];
  const [before, after] = [rect[0] - bounds[0], bounds[2] - rect[2]];
  return side === 'inline-start' ? before : side === 'inline-end' ? after : Math.max(before, after);
}

/**
 * Lines stand as high as they fit: a line could not start at the end of the line above, nor at the lower edge of a box. It
 * fits where the room is wide enough for its first piece. It does not say that a line ends inside its column.
 */
function highLines(all: Lines, avoids: Avoids): string | null {
  const { text, lines, columns, model } = all;
  if (model.flow === undefined || model.layout.wrap === 'none') return null;
  const wide = columns.every(({ boxes }) => boxes.every((box) => box.wide));
  // Beside a box another place gives a line other words, and so another height. The sides are those of a text from left to right.
  const level = lines.every(({ top, bottom }) => Math.abs(bottom - top - lines[0]!.bottom + lines[0]!.top) <= ROUNDING);
  if (!wide && (!level || model.style.direction !== 'ltr')) return null;
  // The column and the end of the line above, or undefined after an empty line, which does not show its column.
  let above: { readonly column: number; readonly bottom: number } | undefined = { column: -1, bottom: 0 };
  for (const line of lines) {
    const { index, top, bottom, column } = line;
    const before = above;
    // Known fault `marked-space-hangs`: with such a space a line leaves its column, and does not show it either.
    const outside = MARKED_SPACE.test(text.slice(line.start, line.end)) && avoids('marked-space-hangs');
    above = column === -1 || outside ? undefined : { column, bottom };
    if (before === undefined || column === -1 || outside || column < before.column) continue;
    const { bounds, boxes } = columns[column]!;
    const from = column === before.column ? before.bottom : bounds[1];
    const piece = wide ? [] : firstPiece(all, line);
    if (piece === undefined || (!wide && piece.length === 0)) continue;
    all.checked += 1;
    const need = wide ? ROUNDING : sum(piece) + slack(piece) + (index === 0 ? (model.layout.firstLineIndent ?? 0) : 0);
    const fits = (inset: number): number[] =>
      [from, ...boxes.map(({ rect }) => rect[3])].filter(
        (place) =>
          place >= from &&
          place < top - ROUNDING &&
          (widestRoom(columns[column]!, place + inset, place + bottom - top - inset) ?? 0) >= need,
      );
    // A line fits in a gap of its own height, but for the last bits of the numbers.
    const higher = fits(1e-3);
    // Known fault `exact-gap`: those bits make it too high for that gap.
    if (higher.length > 0 && fits(-1e-3).length === 0 && avoids('exact-gap')) continue;
    if (higher.length > 0)
      return `line ${String(index)} ${quote(text.slice(line.start, line.end))} stands at ${top.toFixed(2)} and fits at ${Math.min(...higher).toFixed(2)}`;
  }
  return null;
}

/** What a line draws, without an ellipsis and what hangs after it: only word spaces and tabs do. */
const drawn = ({ text }: Lines, line: Line): readonly Cluster[] => {
  const inked = line.start + text.slice(line.start, line.end).replace(HANGING, '').length;
  return line.clusters.filter(({ start }) => start < inked);
};
/** The spaces that hang at the end of a line. Browsers let no other space do so, although CSS Text 3 asks for it. */
const HANGING = /[ \t\u3000\p{Default_Ignorable_Code_Point}]+$/u;
/** The text after the last line, but for spaces that hang there; an empty last line is a line too. */
const leftOut = ({ text, lines }: Lines): string => text.slice(lines.at(-1)?.end).replace(/^[ \t\u3000]+$/u, '');
const leftOf = (clusters: readonly Cluster[]): number => Math.min(...clusters.map(({ left }) => left));
const rightOf = (clusters: readonly Cluster[]): number => Math.max(...clusters.map(({ right }) => right));
/** An Arabic font may kern by drawing a letter beside its place, so the drawn letters and their widths differ a little. */
const offsets = ({ text }: Lines, clusters: readonly Cluster[]): number =>
  clusters.length > 0 && RIGHT_TO_LEFT.test(text)
    ? Math.min(slack(clusters), Math.abs(sum(clusters) - rightOf(clusters) + leftOf(clusters)))
    : 0;
/** The most that the space between letters and words can add at one place of a text. */
const spacingOf = ({ model }: Lines): number =>
  Math.max(
    ...[model.style, ...model.spans.map(({ style }) => style)].map(
      ({ letterSpacing = 0, wordSpacing = 0 }) => Math.abs(letterSpacing) + Math.abs(wordSpacing),
    ),
  );

/** Whether a line's paragraph runs right to left: what the style says, or its first letter with a direction. */
function rightToLeft({ text, model, layout }: Lines, line: Line): boolean | undefined {
  if (model.style.direction === 'ltr') return false;
  if (model.style.direction === 'rtl') return true;
  const start = Math.max(
    0,
    ...Array.from(text.slice(0, line.start).matchAll(/[\n\r\u0085\u2029]/gu), ({ index }) => index + 1),
  );
  const levels = line.clusters.map(({ glyph }) => layout.glyphBidiLevels[glyph]!);
  if (levels.includes(0)) return false;
  return /^(?:(?![A-Za-z])[\p{ASCII}\s])*(?=[\p{sc=Arab}\p{sc=Hebr}])\p{L}/u.test(text.slice(start)) ? true : undefined;
}

/**
 * A line that does not wrap stays beside a box, starts behind one that lies at the start of its column, and runs out of the
 * column or over a box that lies further on, as beside a CSS float. Only where it starts at that edge is this one place.
 */
function unwrappedLines(all: Lines, avoids: Avoids): string | null {
  const { text, model, columns, lines } = all;
  if ((model.layout.align ?? 'start') !== 'start') return null;
  for (const line of lines) {
    const seen = drawn(all, line);
    const rtl = rightToLeft(all, line);
    if (seen.length === 0 || line.column === -1 || rtl === undefined || line.clusters.at(-1)!.start >= line.end)
      continue;
    const { bounds, boxes } = columns[line.column]!;
    const beside = boxes.filter(({ rect }) => rect[3] > line.top + ROUNDING && rect[1] < line.bottom - ROUNDING);
    if (beside.length !== 1) continue;
    const [{ rect, wide, side }] = beside as [Column['boxes'][number]];
    if (wide)
      return `line ${String(line.index)} ${quote(text.slice(line.start, line.end))} stands in a box as wide as its column`;
    // Known fault `marked-space-hangs`: such a space hangs outside, and the line starts behind it.
    if (MARKED_SPACE.test(text.slice(line.start, line.end)) && avoids('marked-space-hangs')) continue;
    // A box that leaves a narrow place before it, or lets text stand at one side only, has no float to compare with.
    const before = rtl ? bounds[2] - rect[2] : rect[0] - bounds[0];
    if (side !== 'both' || (before > 0 && before < 24)) continue;
    const start = before > 0 ? (rtl ? bounds[2] : bounds[0]) : rtl ? rect[0] : rect[2];
    const edge = rtl ? rightOf(seen) : leftOf(seen);
    const near = ROUNDING + spacingOf(all) * (1 + line.end - line.start - seen.length) + offsets(all, seen);
    all.checked += 1;
    if (Math.abs(edge - start) > near)
      return `line ${String(line.index)} ${quote(text.slice(line.start, line.end))} does not wrap and starts at ${edge.toFixed(2)}, not at ${start.toFixed(2)}`;
  }
  return null;
}

/** 5. Lines stand where their alignment puts them, and a justified line reaches both edges with equal spaces. */
function alignedLines(all: Lines, avoids: Avoids): string | null {
  const { text, model, columns, lines } = all;
  const width = lineWidth(all);
  if ((width === undefined && model.layout.wrap !== 'none') || (model.layout.firstLineIndent ?? 0) !== 0) return null;
  if (model.layout.wrap === 'none') {
    const problem = unwrappedLines(all, avoids);
    if (problem !== null) return problem;
  }
  for (const [index, line] of lines.entries()) {
    // `unwrappedLines` asks for these.
    const beside = columns[line.column]?.boxes.some(({ rect }) => rect[3] > line.top && rect[1] < line.bottom);
    if (width === undefined && beside === true) continue;
    const seen = drawn(all, line);
    const rtl = rightToLeft(all, line);
    // An ellipsis takes part in the width of its line.
    if (seen.length === 0 || line.column === -1 || rtl === undefined || line.clusters.at(-1)!.start >= line.end)
      continue;
    if (MARKED_SPACE.test(text.slice(line.start, line.end)) && avoids('marked-space-hangs')) continue;
    const { bounds } = columns[line.column]!;
    const before = leftOf(seen) - bounds[0];
    const after = bounds[2] - rightOf(seen);
    const edge = rtl ? after : before;
    // The space after the last letter can make a line too wide.
    if (before + after < spacingOf(all) && Math.abs(edge) < ROUNDING + spacingOf(all)) continue;
    if (before + after < ROUNDING) {
      // A line that is too wide keeps its start at the start edge, whatever its alignment.
      const near = ROUNDING + spacingOf(all) * (1 + line.end - line.start - seen.length) + offsets(all, seen);
      if (before + after > -near || Math.abs(edge) < near) continue;
      // Justifying makes spaces narrower than their advance, also the one a line starts with.
      if (model.layout.align === 'justify' && /\s/u.test(text[line.start]!)) continue;
      return `line ${String(line.index)} ${quote(text.slice(line.start, line.end))} is too wide, and starts ${edge.toFixed(2)} px inside its column`;
    }
    // Before a wrap no browser lets a space hang that an invisible character parts from another space. Without the other
    // space, Firefox counts it and the others do not.
    if (/[ \t\u3000]\p{Default_Ignorable_Code_Point}+[ \t\u3000]*$/u.test(text.slice(line.start, line.end))) continue;
    // Letter spacing is counted for each letter of a cluster.
    const near = ROUNDING + spacingOf(all) * (1 + line.end - line.start - seen.length) + offsets(all, seen);
    all.checked += 1;
    const next = lines[index + 1];
    const last = next === undefined || HARD_BREAK.test(text.slice(line.start, next.start));
    const align = model.layout.align ?? 'start';
    const what = `line ${String(line.index)} ${quote(text.slice(line.start, line.end))}, ${align}, ${rtl ? 'right to left' : 'left to right'}, leaves ${before.toFixed(2)} px before and ${after.toFixed(2)} px after it`;
    if (widensAtEdge(all, seen)) continue;
    if (align === 'justify' && /\u00a0[ \t\u3000]*$/u.test(text.slice(line.start, line.end))) continue;
    if (align === 'justify' && !last) {
      // With an upper limit for its spaces a line may end early.
      if (model.layout.justify?.maxWordSpaceRatio !== undefined) continue;
      const spaces = seen.filter(({ start }) => /[ \t\u00a0]/u.test(text[start] ?? ''));
      // Known fault `marked-space-hangs`: a space with a mark on it is not widened either.
      const marked = spaces.some((space) => /^ \p{M}/u.test(text.slice(space.start)));
      if (marked && avoids('marked-space-hangs')) continue;
      if (spaces.length > 0 && Math.max(Math.abs(before), Math.abs(after)) > near) {
        return what;
      }
      if (spacingOf(all) > 0) continue;
      const visual = seen.toSorted((one, other) => one.left - other.left);
      const added = spaces.map((space) => visual[visual.indexOf(space) + 1]!.left - space.right);
      if (Math.max(...added) - Math.min(...added) > ROUNDING)
        return `line ${String(line.index)} ${quote(text.slice(line.start, line.end))} has spaces widened by ${added.map((one) => one.toFixed(2)).join(', ')} px`;
      continue;
    }
    const left = align === 'center' ? undefined : (align === 'end') === rtl;
    const off = left === undefined ? before - after : left ? before : after;
    if (Math.abs(off) <= near) continue;
    return what;
  }
  return null;
}

/** Whether a justified line may widen a space at its left or right edge, which then shows no width of its own. */
function widensAtEdge({ text, model }: Lines, seen: readonly Cluster[]): boolean {
  if (model.layout.align !== 'justify') return false;
  const [left, right] = [leftOf(seen), rightOf(seen)];
  return seen.some((one) => (one.left === left || one.right === right) && /[ \t\u00a0]/u.test(text[one.start] ?? ''));
}

/** 6. The sizes a layout reports are those of its lines and glyphs. */
function trueSizes(all: Lines, avoids: Avoids): string | null {
  const { layout, lines, model } = all;
  if (lines.length === 0) return null;
  all.checked += 1;
  const differ = (what: string, one: number, other: number, by = ROUNDING): string | null =>
    Math.abs(one - other) > by ? `${what} is ${one.toFixed(2)}, its lines give ${other.toFixed(2)}` : null;
  const inks = (start: number, count: number): Rect | undefined => {
    if (count === 0) return undefined;
    const at = Array.from({ length: count }, (_, index) => start + index);
    return [
      Math.min(...at.map((glyph) => layout.glyphInkX[glyph]!)),
      Math.min(...at.map((glyph) => layout.glyphInkY[glyph]!)),
      Math.max(...at.map((glyph) => layout.glyphInkX[glyph]! + layout.glyphInkWidths[glyph]!)),
      Math.max(...at.map((glyph) => layout.glyphInkY[glyph]! + layout.glyphInkHeights[glyph]!)),
    ];
  };
  const inkOf = (what: string, box: LayoutBox | undefined, ink: Rect | undefined): string | null => {
    if (box === undefined || ink === undefined) return null;
    const found = [box.x, box.y, box.x + box.width, box.y + box.height];
    return found.every((edge, side) => Math.abs(edge - ink[side]!) <= ROUNDING)
      ? null
      : `${what} is ${found.map((edge) => edge.toFixed(2)).join(', ')}, its glyphs give ${ink.map((edge) => edge.toFixed(2)).join(', ')}`;
  };
  const cut = leftOut(all) !== '';
  return (
    differ('firstBaseline', layout.firstBaseline, layout.lines[0]!.baseline) ??
    differ('lastBaseline', layout.lastBaseline, layout.lines.at(-1)!.baseline) ??
    // Of a text that is cut it is the width of the whole, which is not less than what is seen.
    (cut
      ? layout.contentWidth < Math.max(...layout.lines.map(({ advance }) => advance)) - ROUNDING
        ? `contentWidth is ${layout.contentWidth.toFixed(2)}, less than a line that is seen`
        : null
      : differ('contentWidth', layout.contentWidth, Math.max(...layout.lines.map(({ advance }) => advance)))) ??
    (model.flow === undefined && model.layout.columns === undefined && !cut
      ? differ('contentHeight', layout.contentHeight, lines.at(-1)!.bottom)
      : null) ??
    inkOf('inkBounds', layout.inkBounds, inks(0, layout.glyphCount)) ??
    layout.lines.reduce<string | null>((problem, line, index) => {
      if (problem !== null) return problem;
      const seen = drawn(all, lines[index]!);
      const part = all.text.slice(line.textStart, line.textEnd);
      const unwidened = model.layout.align === 'justify' && /\s\p{M}/u.test(part);
      if ((MARKED_SPACE.test(part) || unwidened) && avoids('marked-space-hangs')) return null;
      // A space hangs only at the very end, and a justified line may widen one at its edge.
      const loose =
        /[ \t\u3000]\p{Default_Ignorable_Code_Point}+[ \t\u3000]*$/u.test(part) ||
        (model.layout.align === 'justify' && /^[ \t\u00a0]|\u00a0[ \t\u3000]*$/u.test(part));
      const plain =
        seen.length > 0 &&
        lines[index]!.clusters.at(-1)!.start < line.textEnd &&
        lineWidth(all) !== undefined &&
        !loose;
      // Letter spacing is counted for each letter of a cluster.
      const near = ROUNDING + spacingOf(all) * (1 + part.length - seen.length) + offsets(all, seen);
      const indent = index === 0 ? (model.layout.firstLineIndent ?? 0) : 0;
      return (
        inkOf(`inkBounds of line ${String(index)}`, line.inkBounds, inks(line.glyphStart, line.glyphCount)) ??
        (plain && !widensAtEdge(all, seen)
          ? differ(`advance of line ${String(index)}`, line.advance, rightOf(seen) - leftOf(seen) + indent, near)
          : null)
      );
    }, null)
  );
}

/** 7. The selection rectangles of a line, and of its two halves, cover each part of it once. */
function wholeSelections(all: Lines): string | null {
  const { text, columns, lines, select } = all;
  for (const line of lines) {
    const clusters = line.clusters.filter(({ start }) => start < line.end);
    const near = ROUNDING + spacingOf(all) + offsets(all, clusters);
    // Beside a box a line has gaps.
    if (clusters.length === 0 || columns[line.column]?.boxes.some(({ wide }) => !wide) === true) continue;
    // A joiner alone takes no room.
    if (rightOf(clusters) - leftOf(clusters) < ROUNDING || line.column === -1) continue;
    all.checked += 1;
    const middle = clusters[clusters.length >> 1]!.start;
    const ranges =
      middle > line.start
        ? [
            [line.start, middle],
            [middle, line.end],
          ]
        : [[line.start, line.end]];
    for (const parts of [[[line.start, line.end]], ranges]) {
      const boxes = parts.flatMap(([start, end]) => select(start!, end!)).toSorted((one, other) => one.x - other.x);
      const what = `line ${String(line.index)} ${quote(text.slice(line.start, line.end))}, selected as ${JSON.stringify(parts)},`;
      const [left, right] = [leftOf(clusters), rightOf(clusters)];
      if (boxes.length === 0) return `${what} has no rectangle`;
      const high = boxes.find(
        ({ y, height }) => Math.abs(y - line.top) > ROUNDING || Math.abs(y + height - line.bottom) > ROUNDING,
      );
      if (high !== undefined)
        return `${what} is marked at ${high.y.toFixed(2)}..${(high.y + high.height).toFixed(2)}, the line is at ${line.top.toFixed(2)}..${line.bottom.toFixed(2)}`;
      const ends = [boxes[0]!.x, boxes.at(-1)!.x + boxes.at(-1)!.width] as const;
      // A space at the right edge says its own width, not the one justification gave it. Such a line fills its column.
      const filled = widensAtEdge(all, clusters) && Math.abs(ends[1] - columns[line.column]!.bounds[2]) <= near;
      if (Math.abs(ends[0] - left) > near || (Math.abs(ends[1] - right) > near && !filled))
        return `${what} is marked from ${ends.map((end) => end.toFixed(2)).join(' to ')}, it is at ${left.toFixed(2)} to ${right.toFixed(2)}`;
      for (const [index, box] of boxes.slice(1).entries()) {
        const gap = box.x - boxes[index]!.x - boxes[index]!.width;
        if (Math.abs(gap) > ROUNDING)
          return `${what} has a${gap > 0 ? ' gap' : 'n overlap'} of ${Math.abs(gap).toFixed(2)} px at ${box.x.toFixed(2)}`;
      }
    }
  }
  return null;
}

/** 8. No more lines than allowed; text is left out only at that limit, and an ellipsis stands only where it is. */
function linesWithinLimit(all: Lines, avoids: Avoids): string | null {
  const { text, model, layout, lines, columns } = all;
  const { maxLines = Infinity, overflow = 'visible' } = model.layout;
  const line = lines.at(-1);
  if (line === undefined) return null;
  if (maxLines !== Infinity || model.flow !== undefined) all.checked += 1;
  if (lines.length > maxLines) return `${String(lines.length)} lines, ${String(maxLines)} are allowed`;
  const cut = leftOut(all) !== '';
  // An ellipsis also stands where the last line is wider than its column.
  if (cut && lines.length < maxLines && model.flow === undefined && overflow !== 'ellipsis')
    return `${quote(text.slice(line.end))} is left out after ${String(lines.length)} lines`;
  // Known fault `empty-line-left-out`: `overflowed` and `contentHeight` do not count an empty last line, an ellipsis does.
  const empty = /^(?:\r\n|[\n\v\f\r\u0085\u2028\u2029])$/u.test(leftOut(all));
  if (cut && !layout.overflowed && empty && avoids('empty-line-left-out')) return null;
  if (cut && !layout.overflowed) return `${quote(text.slice(line.end))} is left out and nothing says so`;
  const inserted = line.clusters.filter(({ start }) => start >= line.end);
  const expected = cut && overflow === 'ellipsis';
  if (inserted.length > 0 !== expected)
    return expected
      ? `${quote(text.slice(line.end))} is left out without an ellipsis`
      : 'an ellipsis stands after the whole text';
  const width = lineWidth(all);
  // `lineWidth` leaves the indent of the first line out for every line.
  const indent = model.layout.firstLineIndent ?? 0;
  const own = width === undefined ? Infinity : width + (lines.length === 1 ? 0 : indent);
  const reach = expected && line.clusters.length > 2 ? rightOf(line.clusters) - leftOf(line.clusters) - own : 0;
  if (reach > ROUNDING + spacingOf(all) && columns.length === 1)
    return `the line with the ellipsis is ${reach.toFixed(2)} px wider than its column`;
  return null;
}

/** 9. No line starts with a space but the first of a paragraph: the space hangs after the line above (LB7, D-257). */
function lineStarts(all: Lines): string | null {
  const { text, lines } = all;
  for (const [index, line] of lines.entries()) {
    const above = lines[index - 1];
    if (above === undefined || HARD_BREAK.test(text.slice(above.start, line.start))) continue;
    all.checked += 1;
    if (!/[ \t\u3000]/u.test(text[line.start] ?? '')) continue;
    return `line ${String(line.index)} ${quote(text.slice(line.start, line.end))} starts with a space`;
  }
  return null;
}

/** Whether some of a text may run against its paragraph. */
const turned = ({ text, model }: Lines): boolean => model.style.direction === 'rtl' || RIGHT_TO_LEFT.test(text);
/** Letters of scripts that run left to right, and of those that run right to left, but for their digits. A
    mark without a letter takes its direction from what stands before it. */
const FORWARD =
  /^(?=\p{L})[\p{sc=Latn}\p{sc=Grek}\p{sc=Cyrl}\p{sc=Deva}\p{sc=Beng}\p{sc=Hang}\p{sc=Hani}\p{sc=Hira}\p{sc=Kana}]+$/u;
const BACKWARD = /^(?=\p{L})(?:(?!\p{N})[\p{sc=Arab}\p{sc=Hebr}\p{Mn}])+$/u;

/**
 * The space that ends a line, and every tab, has the direction of the paragraph (UAX 9, L1). So the space hangs at the end of
 * the line, and what stands before a tab in the text stands before it in the line.
 */
function spaceSides(all: Lines, line: Line): string | null {
  const { text, model, columns } = all;
  // What has no width stands on either side of its neighbour.
  const [space, letters] = [
    line.clusters.at(-1),
    drawn(all, line).filter(({ left, right }) => right - left > ROUNDING),
  ];
  if (space === undefined || letters.length === 0) return null;
  // Beside a box the line has several pieces, and letters set closer or a line cut short have no clear end.
  if (closerBy(model) + narrowerBy(model) > 0 || (columns[line.column]?.boxes.length ?? 0) > 0) return null;
  if (line === all.lines.at(-1) && all.layout.overflowed) return null;
  const rtl = startsAtRight(text, model, line.start);
  for (const tab of letters.filter(({ start }) => text[start] === '\t')) {
    all.checked += 1;
    const wrong = letters.find(
      (one) => one !== tab && one.start < tab.start === (rtl ? one.left < tab.left : one.left > tab.left),
    );
    if (wrong !== undefined)
      return `line ${String(line.index)} ${quote(text.slice(line.start, line.end))} runs ${rtl ? 'right to left' : 'left to right'}, and has ${quote(text[wrong.start]!)} at ${wrong.left.toFixed(2)} on the wrong side of its tab at ${tab.left.toFixed(2)}`;
  }
  if (!/^ $/u.test(text.slice(space.start, line.end))) return null;
  all.checked += 1;
  const near = ROUNDING + offsets(all, letters);
  if (rtl ? space.right <= leftOf(letters) + near : space.left >= rightOf(letters) - near) return null;
  return `line ${String(line.index)} ${quote(text.slice(line.start, line.end))} runs ${rtl ? 'right to left' : 'left to right'}, and its last space is at ${space.left.toFixed(2)}, the letters at ${leftOf(letters).toFixed(2)}..${rightOf(letters).toFixed(2)}`;
}

/** 10. The letters of a word stand in the order in which they are read. */
function lettersInOrder(all: Lines, avoids: Avoids): string | null {
  const { text, columns, lines } = all;
  if (/[\u202d\u202e]/u.test(text)) return null;
  for (const line of lines) {
    const side = spaceSides(all, line);
    if (side !== null) return side;
    const boxes = (columns[line.column]?.boxes ?? []).filter(
      ({ wide, rect }) => !wide && rect[3] > line.top && rect[1] < line.bottom,
    );
    for (const [index, next] of line.clusters.entries()) {
      const one = line.clusters[index - 1];
      if (one === undefined) continue;
      const pair = [
        text.slice(one.start, next.start),
        text.slice(next.start, line.clusters[index + 1]?.start ?? line.end),
      ];
      const forward = pair.every((part) => FORWARD.test(part));
      if (!forward && !pair.every((part) => BACKWARD.test(part))) continue;
      const [left, right] = one.left < next.left ? [one, next] : [next, one];
      // A word may be broken at a box, and goes on at the other side; there letters in the wrong order touch.
      if (boxes.length > 0 && Math.abs(right.left - left.right) > slack([one, next]) / 2) continue;
      // Known fault `word-over-box`: a word that no place holds reaches over the start of the next.
      const starts = boxes.some(
        ({ rect }) => Math.min(Math.abs(next.left - rect[2]), Math.abs(next.right - rect[0])) < 1,
      );
      all.checked += 1;
      if (forward === (left === one)) continue;
      if (starts && avoids('word-over-box')) continue;
      return `line ${String(line.index)} ${quote(text.slice(line.start, line.end))} has ${quote(pair[0]!)} at ${one.left.toFixed(2)} and the next letter, ${quote(pair[1]!)}, at ${next.left.toFixed(2)}`;
    }
  }
  return null;
}

const ASK = {
  full: fullLines,
  narrow: narrowLines,
  boxes: lettersOutsideBoxes,
  words: wholeWords,
  torn: tornWords,
  high: highLines,
  aligned: alignedLines,
  sizes: trueSizes,
  selected: wholeSelections,
  limit: linesWithinLimit,
  starts: lineStarts,
  ordered: lettersInOrder,
} as const satisfies Record<string, (lines: Lines, avoids: Avoids) => string | null>;
export type Question = keyof typeof ASK;
export const QUESTIONS = Object.keys(ASK) as Question[];

/** Those that ask where lines stand in their column. */
const PLACED: ReadonlySet<Question> = new Set(['narrow', 'boxes', 'high', 'aligned', 'selected', 'ordered']);

/** Whether letters or spaces are set closer than one is wide. Then a line has no first or last letter, and no width. */
function penGoesBack({ text, model, lines, layout }: Lines): boolean {
  const words = -narrowerBy(model);
  return lines.some(({ clusters }) =>
    clusters.some(({ glyph, start }) => {
      const own = layout.glyphAdvances[glyph]!;
      return own > 0 && own + (/[ \t\u00a0]/u.test(text[start] ?? '') ? words : 0) < closerBy(model);
    }),
  );
}

export function ask(
  question: Question,
  lines: Lines,
  avoids: Avoids,
): { readonly checked: number; readonly problem: string | null } {
  lines.checked = 0;
  if (freeFlow(lines) && PLACED.has(question) && avoids('flow-without-width')) return { checked: 0, problem: null };
  if ((PLACED.has(question) || question === 'sizes') && penGoesBack(lines)) return { checked: 0, problem: null };
  const problem = ASK[question](lines, avoids);
  return { checked: lines.checked, problem };
}

/** The layout and its selection with the fault planted that `question` must find. */
export function spoil(
  question: Question,
  layout: GlyphLayoutInspection,
  select: Select,
  text: string,
): readonly [GlyphLayoutInspection, Select] {
  const lines = (change: (line: GlyphLayoutInspection['lines'][number]) => object): GlyphLayoutInspection => ({
    ...layout,
    lines: layout.lines.map((line) => ({ ...line, ...change(line) })),
  });
  switch (question) {
    // Letters a tenth as wide leave room on every line, and in every word.
    case 'full':
    case 'words':
      return [{ ...layout, glyphAdvances: layout.glyphAdvances.map((advance) => advance / 10) }, select];
    case 'torn':
      return [
        {
          ...layout,
          x: layout.x.map((x) => x / 10),
          glyphAdvances: layout.glyphAdvances.map((advance) => advance / 10),
        },
        select,
      ];
    case 'narrow':
    case 'aligned':
      return [{ ...layout, x: layout.x.map((x) => x - 1) }, select];
    case 'boxes':
      return [lines(({ baseline, lineHeight }) => ({ baseline: baseline + lineHeight / 2 })), select];
    case 'high':
      return [lines(({ baseline, index }) => ({ baseline: baseline + index / 2 })), select];
    case 'sizes':
      return [{ ...layout, contentWidth: layout.contentWidth - 1 }, select];
    case 'selected':
      return [layout, (start, end) => select(start, end).map((box) => ({ ...box, width: box.width - 1 }))];
    // One word of three letters or more is drawn from its end.
    case 'ordered': {
      const word = /[a-z]{3,}/u.exec(text);
      const glyphs = Array.from(layout.clusters.entries()).filter(
        ([, start]) => word !== null && start >= word.index && start < word.index + word[0].length,
      );
      const x = layout.x.slice();
      for (const [index, [glyph]] of glyphs.entries()) x[glyph] = layout.x[glyphs.at(-1 - index)![0]]!;
      return [{ ...layout, x }, select];
    }
    // The space above, which hangs there.
    case 'starts':
      return [lines(({ index, textStart }) => ({ textStart: textStart - Math.min(index, 1) })), select];
    case 'limit':
      return [lines(({ index, textEnd }) => (index === layout.lineCount - 1 ? { textEnd: textEnd - 1 } : {})), select];
  }
}
