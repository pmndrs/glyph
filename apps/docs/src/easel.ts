import { createFontStack, span, txt } from '@pmndrs/glyph';
import type { Shape } from '@pmndrs/glyph/three/shape';
import { Group } from 'three/webgpu';

import { clamp, faces, fetchFont, GOLD, handle, rare, segment, shape, Spring, takeDown } from './lib.js';
import { enamel } from './materials.js';
import { shown, type Param, type Values } from './world.js';

/** Syntax colours from the pmndrs palette's dark roles. */
const SYNTAX = {
  comment: '#a9a49d',
  keyword: '#f4aeff',
  tag: '#2bdcf6',
  attribute: '#9ff7cf',
  string: '#caf543',
  number: '#ffc043',
  value: '#ffc043',
  plain: '#fef8f4',
  mark: '#a9a49d',
} as const;
type Kind = keyof typeof SYNTAX;
const PATTERN =
  /(?<comment>\/\/.*)|(?<string>'[^']*'|"[^"]*"|`[^`$]*`)|(?<keyword>\b(?:const|let|return|import|export|from|new|await|async|if|else|for|of|try|catch|throw|function|instanceof|null|undefined|true|false)\b)|(?<tag><\/?[A-Za-z][\w.]*|\/?>)|(?<attribute>\b[A-Za-z][\w-]*(?=[=:]))|(?<number>-?\b\d+(?:\.\d+)?\b)|(?<mark>[{}()[\]=,;:.+*!<>&|?-]+)/gu;

/** The face is a wide one: at this size a letter takes half a unit, and the rows keep their distance. */
const SIZE = 0.84;
const PITCH = 1.44;
const LEADING = PITCH / SIZE;
const ADVANCE = SIZE * 0.6;
const MARGIN = 0.4;

/** The fonts that hold what a program may quote besides Latin and Arabic, by the letters they are needed for. */
const QUOTED = [
  ['hebrew', /\p{Script=Hebrew}/u],
  ['devanagari', /\p{Script=Devanagari}/u],
  ['thai', /\p{Script=Thai}/u],
  ['korean', /\p{Script=Hangul}/u],
  ['japanese', /[\p{Script=Hiragana}\p{Script=Katakana}]/u],
  ['chinese', /\p{Script=Han}/u],
] as const;

type Text = ReturnType<typeof handle.createText>;
/** One printed row: a line of the code, or the part of a long line that was turned over onto the next row. */
interface Row {
  /** Its type, which is set a few rows at a time and not at all until the row is needed. */
  made: { readonly group: Group; readonly face: Text; readonly back: Text; stamp: string } | undefined;
  readonly rise: Spring;
  stamp: string;
  text: string;
  kinds: readonly Kind[];
  /** The line of the code it prints, the column of that line it starts at, and how far it is set in. */
  line: number;
  from: number;
  indent: number;
  long: number;
  shown: number;
}

/** Where a long line is turned over: at a space where there is one, and the rest hangs set in under it. */
function turn(line: string, columns: number): { from: number; to: number; indent: number }[] {
  if (line.length <= columns) return [{ from: 0, to: line.length, indent: 0 }];
  const hang = Math.min(line.length - line.trimStart().length + 4, Math.floor(columns / 2));
  const rows: { from: number; to: number; indent: number }[] = [];
  let at = 0;
  while (line.length - at > columns - (at === 0 ? 0 : hang)) {
    const room = columns - (at === 0 ? 0 : hang);
    const space = line.lastIndexOf(' ', at + room - 1);
    const cut = space > at + room * 0.45 ? space + 1 : at + room;
    rows.push({ from: at, to: cut, indent: at === 0 ? 0 : hang });
    at = cut;
  }
  rows.push({ from: at, to: line.length, indent: hang });
  return rows;
}

/**
 * Code printed flat on the page as a specification column, every line of it lit type and none set smaller to fit. A
 * line wider than the column is turned over and hangs set in; code longer than the column has room for shows through
 * a window that the reader moves. Its origin is the left end of the rule under the window.
 */
export class Easel {
  readonly board = new Group();
  readonly text = new Group();
  width = 0;
  height = 0;
  readonly #rows: Row[] = [];
  #count = 0;
  #ground: Shape | undefined;
  #where: Shape | undefined;
  readonly #rules: { readonly shape: Shape; readonly row: number }[] = [];
  readonly #marks: { readonly shape: Shape; readonly row: number }[] = [];
  readonly #moved = new Group();
  readonly #caret: Shape;
  #caretRow = -1;
  readonly #says: Text;
  #values: { param: Param; row: number; start: number; end: number }[] = [];
  #starts: number[] = [];
  #fault: { line: number; message: string } | undefined;
  #font: ReturnType<typeof createFontStack> | undefined;
  #fonts = '';
  /** Set when a font the code needs has come, and the code is to be written again. */
  stale = false;
  #asleep = false;
  #blink = 0;
  /** The row at the top of the window: where it is, and where it is going. */
  #scroll = 0;
  #wanted = 0;
  #laid = -1;

  constructor(
    /** How many letters a row holds, and how many rows show at once. */
    readonly columns: number,
    readonly room: number,
  ) {
    this.board.add(this.#moved);
    this.#caret = shape(this.#moved, {
      path: segment(0, -0.2, 0, SIZE),
      fill: null,
      stroke: '#ffffff',
      strokeWidth: 0.09,
      data: [1.4, 0, 0, 0],
    });
    this.#caret.visible = false;
    this.#says = handle.createText({
      font: faces.inter,
      text: ' ',
      material: enamel,
      style: { color: '#ff7a9d', fontSize: 0.8, lineHeight: 1.35 },
      constraints: { width: { mode: 'exact', size: columns * ADVANCE } },
    });
    this.text.add(this.#says);
  }

  /** Whether there is more code than shows. */
  get scrollable(): boolean {
    return this.#count > this.room;
  }
  get #most(): number {
    return Math.max(0, this.#count - this.room);
  }
  /** Moves the window by some rows, or at once to where a row is held under a finger. */
  scrollBy(rows: number, atOnce = false): void {
    this.#wanted = clamp(this.#wanted + rows, 0, this.#most);
    if (atOnce) this.#scroll = this.#wanted;
  }
  /** Whether a point of the board is in the window. */
  over(x: number, y: number): boolean {
    return x > -1.5 && x < this.width + 1 && y > -0.5 && y < this.height + 0.5;
  }
  /** The row of the code that a height on the board shows, counted from its first, with fractions. */
  rowAt(y: number): number {
    return (this.height - MARGIN - y) / PITCH + this.#wanted;
  }
  #y(row: number): number {
    return this.height - MARGIN - row * PITCH;
  }

  /** Sets the code, with a `$name` for every value that can be dragged. */
  write(source: string, params: readonly Param[], values: Values): void {
    const lines = source.split('\n');
    this.#values = [];
    this.#starts = [];
    this.stale = false;
    this.#asleep = false;
    this.#stack(source);
    let offset = 0;
    let count = 0;
    let longest = 0;
    for (const [index, written] of lines.entries()) {
      let line = '';
      const marks: { start: number; end: number; param: Param }[] = [];
      for (const [at, piece] of written.split(/\$([a-z]+)/u).entries()) {
        const param = at % 2 === 0 ? undefined : params.find((one) => one.name === piece);
        if (param === undefined) line += at % 2 === 0 ? piece : `$${piece}`;
        else {
          const start = line.length;
          line += shown(param, values[piece]!);
          marks.push({ start, end: line.length, param });
        }
      }
      this.#starts.push(offset);
      offset += line.length + 1;
      const kinds = kindsOf(line, marks);
      for (const { from, to, indent } of turn(line, this.columns)) {
        const row = (this.#rows[count] ??= {
          made: undefined,
          rise: new Spring(count > 0 ? this.#rows[0]!.rise.value : 0, 120, 11),
          stamp: '',
          text: '',
          kinds: [],
          line: 0,
          from: 0,
          indent: 0,
          long: 0,
          shown: -1,
        });
        Object.assign(row, {
          line: index,
          from,
          indent,
          long: to - from,
          text: ' '.repeat(indent) + line.slice(from, to),
          kinds: [...Array.from({ length: indent }, (): Kind => 'plain'), ...kinds.slice(from, to)],
          stamp: `${indent}\n${line.slice(from, to)}\n${kinds.slice(from, to).join()}`,
        });
        if (row.made !== undefined) paint(row);
        for (const { start, end, param } of marks)
          if (start >= from && start < to)
            this.#values.push({ param, row: count, start: indent + start - from, end: indent + end - from });
        longest = Math.max(longest, indent + to - from);
        count += 1;
      }
    }
    this.#rows.splice(count).forEach(unset);
    this.#count = count;
    this.width = longest * ADVANCE + MARGIN * 2;
    this.height = Math.min(count, this.room) * PITCH + MARGIN * 2;
    this.#wanted = clamp(this.#wanted, 0, this.#most);
    this.#scroll = clamp(this.#scroll, 0, this.#most);
    this.#laid = -1;
    const rule = (given: Shape | undefined, properties: Parameters<typeof shape>[1]): Shape => {
      given?.dispose();
      given?.removeFromParent();
      return shape(this.board, { fill: null, strokeUnits: 'pixel', ...properties });
    };
    this.#ground = rule(this.#ground, {
      path: segment(0, 0, Math.max(this.width, 12), 0),
      stroke: '#d5dadf',
      strokeWidth: 1,
      strokeOpacity: 0.7,
    });
    // A gold mark in the margin, as long as the share of the code that shows, says where in it the window is.
    const share = this.room / Math.max(count, 1);
    this.#where = rule(this.#where, {
      path: segment(-0.9, 0, -0.9, (this.height - MARGIN * 2) * Math.min(1, share)),
      stroke: GOLD,
      strokeWidth: 2,
    });
    this.#where.visible = this.scrollable;
    clear(this.#rules);
    for (const { row, start, end } of this.#values)
      this.#rules.push({
        row,
        shape: shape(
          this.#moved,
          { path: segment(0, 0, (end - start) * ADVANCE, 0), fill: null, stroke: '#ffc043', strokeWidth: 0.07 },
          MARGIN + start * ADVANCE,
          this.#y(row + 0.93),
          0.01,
        ),
      });
  }

  /** The fonts this code is set in. One that is not here yet is fetched, and the code is then to be written again. */
  #stack(source: string): void {
    const quoted = QUOTED.filter(([, letters]) => letters.test(source)).map(([name]) => name);
    const coming = quoted.filter((name) => rare[name] === undefined);
    if (coming.length > 0) void Promise.all(coming.map(fetchFont)).then(() => void (this.stale = true));
    const fonts = quoted.filter((name) => rare[name] !== undefined);
    if (this.#font !== undefined && this.#fonts === fonts.join()) return;
    this.#fonts = fonts.join();
    this.#font = createFontStack(faces.mono, faces.arabic, ...(fonts.map((name) => rare[name]) as never[]));
    this.#rows.forEach(unset);
  }

  /** Sets the type of a few more rows, those in the window first. Says whether there was one. */
  make(most: number): boolean {
    let left = most;
    const top = Math.floor(this.#wanted);
    for (let step = 0; step < this.#count && left > 0; step += 1) {
      const row = this.#rows[(top + step) % this.#count]!;
      if (row.made !== undefined) continue;
      const group = new Group();
      group.visible = false;
      const set = (z: number): Text => {
        const text = handle.createText({
          font: this.#font,
          text: ' ',
          layout: { wrap: 'none' },
          style: { color: '#57534e', fontSize: SIZE, lineHeight: LEADING, direction: 'ltr' },
          material: enamel,
        } as never);
        text.position.z = z;
        group.add(text);
        return text;
      };
      row.made = { group, back: set(-0.1), face: set(0), stamp: '' };
      row.shown = -1;
      paint(row);
      this.text.add(group);
      left -= 1;
    }
    if (left < most) this.#laid = -1;
    return left < most;
  }

  /** Says what is wrong with the code, under the line that has it. */
  fault(error: { readonly message: string; readonly at: number } | undefined): void {
    const line =
      error === undefined
        ? 0
        : Math.max(
            0,
            this.#starts.findLastIndex((start) => start <= error.at),
          );
    if (this.#fault?.message === error?.message && this.#fault?.line === line) return;
    this.#fault = error === undefined ? undefined : { line, message: error.message };
    this.#says.text = error === undefined ? ' ' : `Line ${line + 1}: ${error.message}`;
    this.#says.position.set(MARGIN, -1, 0);
  }

  /** Where a caret stands in the code, or a selection; nothing takes it away, and the window follows the caret. */
  select(range: { readonly start: number; readonly end: number } | undefined): void {
    clear(this.#marks);
    this.#caret.visible = range !== undefined;
    this.#caretRow = -1;
    this.#blink = 0;
    this.#laid = -1;
    if (range === undefined) return;
    const at = this.#placeOf(range.end);
    this.#caretRow = at.row;
    this.#caret.position.set(MARGIN + at.column * ADVANCE, this.#y(at.row + 0.86), 0.4);
    if (at.row < this.#wanted) this.#wanted = at.row;
    if (at.row > this.#wanted + this.room - 1) this.#wanted = Math.min(this.#most, at.row - this.room + 1);
    const first = this.#placeOf(range.start);
    for (let index = first.row; range.end > range.start && index <= at.row; index += 1) {
      const row = this.#rows[index]!;
      const from = index === first.row ? first.column : row.indent;
      const to = index === at.row ? at.column : row.indent + row.long;
      this.#marks.push({
        row: index,
        shape: shape(
          this.#moved,
          {
            path: segment(0, 0, Math.max(0.2, (to - from) * ADVANCE), 0),
            fill: null,
            stroke: GOLD,
            strokeWidth: PITCH * 0.94,
            strokeCap: 'butt',
            strokeOpacity: 0.3,
          },
          MARGIN + from * ADVANCE,
          this.#y(index + 0.55),
          0.02,
        ),
      });
    }
  }
  /** The row an offset into the code is printed on, and the column of that row. */
  #placeOf(offset: number): { row: number; column: number } {
    const line = Math.max(
      0,
      this.#starts.findLastIndex((start) => start <= offset),
    );
    const column = offset - this.#starts[line]!;
    let found = 0;
    for (let index = 0; index < this.#count; index += 1) {
      const row = this.#rows[index]!;
      if (row.line === line && row.from <= column) found = index;
    }
    const row = this.#rows[found]!;
    return { row: found, column: row.indent + Math.min(column - row.from, row.long) };
  }

  /** The offset nearest a point of the board, in its own units, or nothing outside it. */
  offsetAt(x: number, y: number): number | undefined {
    if (x < -1 || x > Math.max(this.width, 12) + 1 || y < 0 || y > this.height) return undefined;
    const row = this.#rows[Math.min(this.#count - 1, Math.max(0, Math.floor(this.rowAt(y))))];
    if (row === undefined) return undefined;
    const column = Math.max(0, Math.min(row.long, Math.round((x - MARGIN) / ADVANCE) - row.indent));
    return this.#starts[row.line]! + row.from + column;
  }
  paramAt(x: number, y: number): Param | undefined {
    if (y < 0 || y > this.height) return undefined;
    const row = Math.floor(this.rowAt(y));
    const column = (x - MARGIN) / ADVANCE;
    return this.#values.find((value) => value.row === row && column > value.start - 0.8 && column < value.end + 0.8)
      ?.param;
  }

  settle(): void {
    this.make(Infinity);
    for (const { rise } of this.#rows) rise.settle(1);
    this.#scroll = this.#wanted;
    this.#laid = -1;
  }

  update(delta: number, time: number, open: number): void {
    this.make(2);
    // Folded away and lying still, it takes no work at all.
    if (open > 0.001) this.#asleep = false;
    else if (this.#asleep) return;
    this.board.visible = open > 0.01;
    this.text.visible = open > 0.03;
    this.#ground?.set({ strokeEnd: clamp(open * 2.2, 0.0001) });
    this.#blink += delta;
    this.#caret.set({ opacity: this.#blink % 1.1 < 0.6 ? 1 : 0 });
    const glow = clamp(open * 4 - 3) * (0.55 + 0.45 * Math.sin(time * 3));
    for (const rule of this.#rules) if (rule.shape.visible) rule.shape.set({ opacity: glow });
    const gap = this.#wanted - this.#scroll;
    this.#scroll = Math.abs(gap) < 0.004 ? this.#wanted : this.#scroll + gap * (1 - Math.exp(-delta * 16));
    const scroll = this.#scroll;
    let rising = false;
    const [above, below] = [scroll > 0.02, scroll < this.#most - 0.02];
    for (let index = 0; index < this.#count; index += 1) {
      const row = this.#rows[index]!;
      const place = index - scroll;
      const inside = place > -1 && place < this.room;
      row.rise.target = inside && open > 0.42 + Math.min(Math.max(place, 0), 18) * 0.024 ? 1 : 0;
      const { made } = row;
      if (made === undefined || (!inside && row.rise.value === 0 && row.rise.velocity === 0)) {
        if (made?.group.visible === true) made.group.visible = false;
        continue;
      }
      // Once the column is up, a row that comes into the window is simply there.
      if (inside && open > 0.97 && row.rise.value === 0 && row.rise.velocity === 0) row.rise.settle(1);
      const value = inside ? Math.max(0, row.rise.step(delta)) : 0;
      if (!inside) row.rise.settle(0);
      if (Math.abs(row.rise.velocity) > 0.001) rising = true;
      // A row fades as it leaves the window, and the last one showing stays faint while there is more beyond it.
      const edge = Math.min(
        above ? clamp(place + 0.45) : clamp(place + 1),
        below ? clamp(this.room - 0.55 - place) : 1,
      );
      made.group.position.set(MARGIN, this.#y(place), 0.02 + value * 0.1);
      made.group.visible = value > 0.01 && edge > 0.01;
      const opacity = Math.round(clamp(value * 1.4) * edge * 8) / 8;
      if (row.shown !== opacity) {
        row.shown = opacity;
        for (const text of [made.face, made.back]) text.style = { ...text.style, opacity };
      }
    }
    this.#asleep = open <= 0.001 && !rising;
    if (scroll === this.#laid && !rising) return;
    this.#laid = scroll;
    this.#moved.position.y = scroll * PITCH;
    const seen = (row: number): boolean => row - scroll > -0.5 && row - scroll < this.room - 0.5;
    for (const mark of [...this.#rules, ...this.#marks]) mark.shape.visible = seen(mark.row);
    if (this.#caretRow >= 0) this.#caret.visible = seen(this.#caretRow);
    if (this.#where !== undefined && this.scrollable) {
      const run = (this.height - MARGIN * 2) * (1 - this.room / this.#count);
      this.#where.position.y = MARGIN + run * (1 - scroll / this.#most);
    }
  }

  dispose(): void {
    this.#rows.forEach(unset);
    this.#says.dispose();
    takeDown(this.board);
    this.board.removeFromParent();
    this.text.removeFromParent();
  }
}

function kindsOf(line: string, marks: readonly { start: number; end: number }[]): Kind[] {
  const kinds: Kind[] = Array.from({ length: line.length }, () => 'plain');
  for (const match of line.matchAll(PATTERN)) {
    const kind = Object.entries(match.groups!).find(([, text]) => text !== undefined)![0] as Kind;
    kinds.fill(kind, match.index, match.index + match[0].length);
  }
  for (const { start, end } of marks) kinds.fill('value', start, end);
  return kinds;
}

function unset(row: Row): void {
  row.made?.group.removeFromParent();
  row.made?.face.dispose();
  row.made?.back.dispose();
  row.made = undefined;
}

function paint({ made, stamp, text: line, kinds }: Row): void {
  if (made === undefined || made.stamp === stamp) return;
  made.stamp = stamp;
  const runs: { text: string; kind: Kind }[] = [];
  // By code unit: a run never ends inside a letter, since a letter is all of one kind.
  for (let at = 0; at < line.length; at += 1) {
    if (runs.at(-1)?.kind === kinds[at]) runs.at(-1)!.text += line[at]!;
    else runs.push({ text: line[at]!, kind: kinds[at]! });
  }
  const strings = ['', ...runs.map(() => '')];
  made.back.text = line.trim() === '' ? ' ' : line;
  made.face.text = (
    line.trim() === ''
      ? ' '
      : txt(
          Object.assign([...strings], { raw: strings }) as unknown as TemplateStringsArray,
          ...runs.map(({ text, kind }) => span({ color: SYNTAX[kind] })`${text}`),
        )
  ) as never;
}

function clear(marks: { readonly shape: Shape }[]): void {
  for (const { shape: one } of marks.splice(0)) {
    one.removeFromParent();
    one.dispose();
  }
}
