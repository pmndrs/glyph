import { path } from '@pmndrs/glyph/shape';

import { BUILDINGS, type Elevation } from './drawings.js';
import { LIVE } from './islands/index.js';
import { letters, type FontName, type Letter } from './lib.js';

type Pen = Parameters<Extract<Parameters<typeof path>[0], (pen: never) => unknown>>[0];
type Draw = (pen: Pen) => void;

/** Every drawing is this wide, and stands on y = 0. */
const W = 34;
const ln = (pen: Pen, x0: number, y0: number, x1: number, y1: number): void => void pen.moveTo(x0, -y0).lineTo(x1, -y1);
const box = (pen: Pen, x: number, y: number, w: number, h: number): void => void pen.rect(x, -y - h, w, h);
/** A dimension line with its two ticks. */
const span = (pen: Pen, x0: number, x1: number, y: number): void => {
  ln(pen, x0, y, x1, y);
  ln(pen, x0, y - 0.6, x0, y + 0.6);
  ln(pen, x1, y - 0.6, x1, y + 0.6);
};
const made = (bold: Draw, fine: Draw, gold: Draw): Elevation => ({
  width: W,
  bold: path((pen) => {
    ln(pen, 0, 0, W, 0);
    bold(pen);
  }),
  fine: path((pen) => {
    // A path has to hold something, and every drawing has ground under it.
    ln(pen, 0, -0.5, W, -0.5);
    fine(pen);
  }),
  gold: path((pen) => {
    ln(pen, 0, -1.2, 1.2, -1.2);
    gold(pen);
  }),
});

interface Laid {
  readonly letters: readonly Letter[];
  /** Where each letter's pen stands. */
  readonly xs: readonly number[];
  readonly size: number;
  readonly base: number;
  readonly top: number;
  readonly left: number;
  readonly right: number;
}
/** Sets a few letters as large as the wall allows, centred, with room under them for what hangs below the line. */
function lay(font: FontName, text: string, gap = 0, high = 13.5, wide = 29): Laid {
  const probe = letters(font, text, 10);
  const end = probe.at(-1)!;
  const top10 = Math.max(...probe.map(({ path: one }) => -one.bounds.y));
  const foot10 = Math.max(0, ...probe.map(({ path: one }) => one.bounds.y + one.bounds.height));
  const wide10 = end.x + end.advance + gap * 10 * (probe.length - 1);
  const size = 10 * Math.min(wide / wide10, high / (top10 + foot10));
  const set = letters(font, text, size);
  const last = set.at(-1)!;
  const width = last.x + last.advance + gap * size * (set.length - 1);
  const left = (W - width) / 2;
  return {
    letters: set,
    xs: set.map((letter, index) => left + letter.x + index * gap * size),
    size,
    base: (foot10 / 10) * size + 1.4,
    top: (top10 / 10) * size,
    left,
    right: left + width,
  };
}
const outline = (pen: Pen, letter: Letter, x: number, base: number, flip: boolean, dx = 0, dy = 0): void => {
  const at = (value: number): number => (flip ? W - (x + value) : x + value) + dx;
  for (const contour of letter.contours) {
    contour.forEach((s, index) => {
      if (index === 0) pen.moveTo(at(s[0]!), s[1]! - base - dy);
      if (s[6]) pen.lineTo(at(s[4]!), s[5]! - base - dy);
      else pen.quadTo(at(s[2]!), s[3]! - base - dy, at(s[4]!), s[5]! - base - dy);
    });
    pen.close();
  }
};

interface Options {
  /** Extra room between letters, in ems: tracking. */
  readonly gap?: number;
  /** Shows the points and handles the outline is drawn from. */
  readonly nodes?: boolean;
  /** Inks the letters with ruled lines. */
  readonly hatch?: boolean;
  /** A second outline, moved by this much. */
  readonly shadow?: readonly [number, number];
  /** The box each letter's ink fills. */
  readonly boxes?: boolean;
  /** Reversed, as a punch is cut. */
  readonly mirror?: boolean;
  /** A letter no font has: drawn as the empty box a reader would meet. */
  readonly missing?: number;
  /** A caret before this letter. */
  readonly caret?: number;
  /** A selection over these letters. */
  readonly select?: readonly [number, number];
  /** An underline and a line through. */
  readonly rules?: boolean;
  /** The gap after this letter is the subject. */
  readonly space?: number;
  /** Which way it reads. */
  readonly arrow?: 'left' | 'right';
}

/** A few letters as a type specimen the size of a wall: their outline, the lines they sit on, and what is measured. */
function specimen(text: string, font: FontName, options: Options = {}): Elevation {
  const set = lay(font, text, options.gap);
  const { base, top } = set;
  const flip = options.mirror === true;
  const edge = (index: number): number =>
    index >= set.letters.length ? set.right : set.xs[index]! - (options.gap ?? 0) * set.size * (index > 0 ? 0.5 : 0);
  return made(
    (pen) => {
      for (const [index, letter] of set.letters.entries())
        if (index !== options.missing) outline(pen, letter, set.xs[index]!, base, flip);
    },
    (pen) => {
      // The lines the letters sit on and reach to: the floors of the wall.
      ln(pen, 0.6, base, W - 0.6, base);
      ln(pen, 0.6, base + top, W - 0.6, base + top);
      for (const [index, letter] of set.letters.entries()) {
        const x = set.xs[index]!;
        const { bounds } = letter.path;
        if (options.nodes === true)
          for (const contour of letter.contours)
            for (const s of contour) {
              pen.rect(x + s[0]! - 0.22, s[1]! - base - 0.22, 0.44, 0.44);
              if (s[6]) continue;
              pen
                .moveTo(x + s[0]!, s[1]! - base)
                .lineTo(x + s[2]!, s[3]! - base)
                .lineTo(x + s[4]!, s[5]! - base);
              pen.ellipse(x + s[2]!, s[3]! - base, 0.2);
            }
        else {
          const [l, r] = flip ? [W - x - letter.advance, W - x] : [x, x + letter.advance];
          ln(pen, l, base - 0.9, l, base + top + 0.9);
          ln(pen, r, base - 0.9, r, base + top + 0.9);
        }
        if (options.boxes === true)
          box(pen, x + bounds.x, base - bounds.y - bounds.height, bounds.width, bounds.height);
        if (options.shadow !== undefined) outline(pen, letter, x, base, flip, options.shadow[0], options.shadow[1]);
        if (options.hatch === true)
          for (let y = bounds.y + 0.35; y < bounds.y + bounds.height; y += 0.7) {
            let from: number | undefined;
            for (let at = bounds.x - 0.1; at <= bounds.x + bounds.width + 0.2; at += 0.12) {
              const inside = letter.path.contains(at, y);
              if (inside && from === undefined) from = at;
              if (!inside && from !== undefined) {
                const [a, b] = flip ? [W - x - from, W - x - at] : [x + from, x + at];
                ln(pen, a, base - y, b, base - y);
                from = undefined;
              }
            }
          }
      }
    },
    (pen) => {
      const over = base + top + 2.4;
      if (options.space !== undefined) {
        const after = set.letters[options.space]!;
        span(pen, set.xs[options.space]! + after.advance, set.xs[options.space + 1]!, base + top / 2);
      } else if (options.gap !== undefined)
        for (let index = 1; index < set.letters.length; index += 1) {
          const before = set.letters[index - 1]!;
          span(pen, set.xs[index - 1]! + before.advance, set.xs[index]!, base + top / 2);
        }
      else if (options.caret === undefined && options.select === undefined && options.missing === undefined) {
        ln(pen, set.left, over, set.right, over);
        for (const index of [...set.letters.keys(), set.letters.length])
          ln(pen, edge(index), over - 0.6, edge(index), over + 0.6);
      }
      if (options.caret !== undefined) {
        const x = edge(options.caret);
        ln(pen, x, base - 1.2, x, base + top + 1.2);
        ln(pen, x - 0.7, base - 1.2, x + 0.7, base - 1.2);
        ln(pen, x - 0.7, base + top + 1.2, x + 0.7, base + top + 1.2);
      }
      if (options.select !== undefined)
        box(pen, edge(options.select[0]), base - 1, edge(options.select[1]) - edge(options.select[0]), top + 2);
      if (options.missing !== undefined) {
        const letter = set.letters[options.missing]!;
        const x = set.xs[options.missing]! + letter.advance * 0.12;
        const [w, h] = [letter.advance * 0.76, top * 0.74];
        box(pen, x, base, w, h);
        ln(pen, x, base, x + w, base + h);
        ln(pen, x, base + h, x + w, base);
      }
      if (options.rules === true) {
        ln(pen, set.left, base - 0.9, set.right, base - 0.9);
        ln(pen, set.left, base + top * 0.36, set.right, base + top * 0.36);
      }
      if (options.arrow !== undefined) {
        const [from, to] = options.arrow === 'left' ? [set.right, set.left] : [set.left, set.right];
        const back = Math.sign(from - to) * 1.3;
        ln(pen, from, over, to, over);
        pen
          .moveTo(to + back, -(over + 0.8))
          .lineTo(to, -over)
          .lineTo(to + back, -(over - 0.8));
      }
    },
  );
}

/** One letter at a run of sizes on one line: a stair. */
function ladder(text: string, font: FontName): Elevation {
  const sizes = [5, 7.5, 10.5, 14, 18];
  let at = 1.5;
  const steps = sizes.map((size) => {
    const [letter] = letters(font, text, size);
    const x = at;
    at += letter!.advance + 0.7;
    return { letter: letter!, x, top: -letter!.path.bounds.y };
  });
  const fit = (W - 3) / (at - 1.5);
  const base = 1.4;
  return made(
    (pen) => {
      for (const { letter, x } of steps)
        for (const contour of letter.contours) {
          contour.forEach((s, index) => {
            const to = (px: number, py: number): readonly [number, number] => [
              1.5 + (x - 1.5 + px) * fit,
              py * fit - base,
            ];
            if (index === 0) pen.moveTo(...to(s[0]!, s[1]!));
            if (s[6]) pen.lineTo(...to(s[4]!, s[5]!));
            else pen.quadTo(...to(s[2]!, s[3]!), ...to(s[4]!, s[5]!));
          });
          pen.close();
        }
    },
    (pen) => {
      ln(pen, 0.6, base, W - 0.6, base);
      for (const { x, top } of steps) ln(pen, 1.5 + (x - 1.5) * fit, base + top * fit, W - 0.6, base + top * fit);
    },
    (pen) => {
      for (const [index, { top }] of steps.entries()) {
        const x = W - 0.6 - (steps.length - 1 - index) * 0.9;
        ln(pen, x, base, x, base + top * fit);
        ln(pen, x - 0.4, base + top * fit, x + 0.4, base + top * fit);
      }
    },
  );
}

/** Something small held in a micrometer: the frame, the screw with its scale, and the thimble that is read. */
function caliper(text: string, font: FontName): Elevation {
  const set = lay(font, text, 0, 5.6, 9.4);
  // The jaws close on the letters, which stand in the middle of the frame's mouth.
  const [mid, floor] = [11.6, 6.2];
  const half = (set.right - set.left) / 2;
  const [l, r] = [mid - half - 0.35, mid + half + 0.35];
  const axis = floor + set.top / 2;
  const move = mid - (set.left + set.right) / 2;
  const barrel = 20.6;
  return made(
    (pen) => {
      for (const [index, letter] of set.letters.entries()) outline(pen, letter, set.xs[index]! + move, floor, false);
      // The frame: two arcs about the mouth, joined by the anvil on one side and the barrel on the other.
      pen
        .moveTo(3.2, -(axis + 1.1))
        .lineTo(3.2, -axis)
        .arcTo(7.9, axis - 1, 0, false, false, 19, -axis)
        .lineTo(barrel, -axis);
      pen.moveTo(4.9, -(axis - 1.1)).arcTo(6.3, axis - 3.4, 0, false, false, 17.5, -(axis - 1.1));
      pen
        .moveTo(3.2, -(axis + 1.1))
        .lineTo(l, -(axis + 1.1))
        .lineTo(l, -(axis - 1.1))
        .lineTo(4.9, -(axis - 1.1));
      box(pen, r, axis - 0.8, barrel - r, 1.6);
      box(pen, barrel, axis - 1.5, 5, 3);
      pen
        .moveTo(barrel + 5, -(axis + 1.5))
        .lineTo(barrel + 6, -(axis + 2.2))
        .lineTo(32, -(axis + 2.2))
        .lineTo(32, -(axis - 2.2))
        .lineTo(barrel + 6, -(axis - 2.2))
        .lineTo(barrel + 5, -(axis - 1.5));
    },
    (pen) => {
      ln(pen, barrel, axis, barrel + 5, axis);
      for (let i = 0; i <= 10; i += 1)
        ln(pen, barrel + 0.4 + i * 0.44, axis, barrel + 0.4 + i * 0.44, axis + (i % 5 === 0 ? 1.1 : 0.6));
      for (let i = -4; i <= 4; i += 1) {
        const y = axis + 2.2 * Math.sin((i / 4.6) * (Math.PI / 2));
        ln(pen, barrel + 6, y, i % 2 === 0 ? 29.4 : 28.4, y);
      }
      ln(pen, l, floor, r, floor);
      ln(pen, l, floor + set.top, r, floor + set.top);
    },
    (pen) => {
      span(pen, l, r, axis + set.top / 2 + 3);
      ln(pen, l, axis + 1.5, l, axis + set.top / 2 + 2.4);
      ln(pen, r, axis + 1.2, r, axis + set.top / 2 + 2.4);
    },
  );
}

/** A letter as the squares of a screen: each one whose middle the ink covers. */
function raster(text: string, font: FontName, cell = 0.95): Elevation {
  const set = lay(font, text, 0, 15, 28);
  const cells: (readonly [number, number])[] = [];
  for (const [index, letter] of set.letters.entries()) {
    const x = set.xs[index]!;
    const { bounds } = letter.path;
    for (let cx = Math.floor((x + bounds.x) / cell); cx * cell < x + bounds.x + bounds.width; cx += 1)
      for (let cy = Math.floor(-(bounds.y + bounds.height) / cell); cy * cell < -bounds.y; cy += 1)
        if (letter.path.contains((cx + 0.5) * cell - x, -(cy + 0.5) * cell)) cells.push([cx, cy]);
  }
  const lit = cells[Math.floor(cells.length * 0.62)] ?? [0, 0];
  return made(
    (pen) => {
      for (const [cx, cy] of cells) box(pen, cx * cell + 0.08, set.base + cy * cell + 0.08, cell - 0.16, cell - 0.16);
    },
    (pen) => {
      for (const [index, letter] of set.letters.entries()) outline(pen, letter, set.xs[index]!, set.base, false);
    },
    (pen) => {
      box(pen, lit[0] * cell - 0.15, set.base + lit[1] * cell - 0.15, cell + 0.3, cell + 0.3);
      span(pen, lit[0] * cell, (lit[0] + 1) * cell, set.base + set.top + 2.2);
      ln(
        pen,
        (lit[0] + 0.5) * cell,
        set.base + (lit[1] + 1) * cell + 0.4,
        (lit[0] + 0.5) * cell,
        set.base + set.top + 2.2,
      );
    },
  );
}

/** The same letter many times over, in bays: what is drawn together. */
function repeat(text: string, font: FontName, columns: number, rows: number): Elevation {
  const bay = (W - 2) / columns;
  const high = Math.min(5.4, 15 / rows);
  const [letter] = letters(font, text, high * 0.9);
  const inset = (bay - letter!.advance) / 2;
  return made(
    (pen) => {
      for (let row = 0; row < rows; row += 1)
        for (let column = 0; column < columns; column += 1) {
          if ((row * 5 + column * 3) % 7 === 6) continue;
          outline(pen, letter!, 1 + column * bay + inset, 1.2 + row * high + high * 0.22, false);
        }
    },
    (pen) => {
      for (let column = 0; column <= columns; column += 1)
        ln(pen, 1 + column * bay, 0, 1 + column * bay, rows * high + 1.2);
      for (let row = 0; row <= rows; row += 1) ln(pen, 1, 1.2 + row * high, W - 1, 1.2 + row * high);
    },
    (pen) => {
      box(pen, 1 - 0.3, 1.2 - 0.3, bay * Math.min(3, columns) + 0.6, high + 0.6);
      span(pen, 1, 1 + bay * Math.min(3, columns), rows * high + 3);
    },
  );
}

interface Pose {
  readonly x: number;
  readonly y: number;
  readonly turn?: number;
  readonly wide?: number;
  readonly high?: number;
  /** Drawn as the place it left, not as the letter. */
  readonly faint?: boolean;
}
/** Letters each put where a rule says, turned and squeezed about the middle of their foot. */
function posed(
  text: string,
  font: FontName,
  size: number,
  where: (index: number, count: number) => Pose | readonly Pose[],
  fine: Draw,
  gold: Draw,
): Elevation {
  const all = [...text].filter((one) => one !== ' ');
  const set = all.map((one) => letters(font, one, size)[0]!);
  const put = (pen: Pen, letter: Letter, { x, y, turn = 0, wide = 1, high = 1 }: Pose): void => {
    const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
    const at = (px: number, py: number): readonly [number, number] => {
      const [dx, dy] = [(px - letter.advance / 2) * wide, -py * high];
      return [x + dx * cos - dy * sin, -(y + dx * sin + dy * cos)];
    };
    for (const contour of letter.contours) {
      contour.forEach((s, index) => {
        if (index === 0) pen.moveTo(...at(s[0]!, s[1]!));
        if (s[6]) pen.lineTo(...at(s[4]!, s[5]!));
        else pen.quadTo(...at(s[2]!, s[3]!), ...at(s[4]!, s[5]!));
      });
      pen.close();
    }
  };
  const draw = (pen: Pen, faint: boolean): void => {
    for (const [index, letter] of set.entries())
      for (const pose of [where(index, set.length)].flat()) if ((pose.faint === true) === faint) put(pen, letter, pose);
  };
  return made(
    (pen) => draw(pen, false),
    (pen) => {
      draw(pen, true);
      fine(pen);
    },
    gold,
  );
}
const ring = (pen: Pen, x: number, y: number, rx: number, ry = rx): void => void pen.ellipse(x, -y, rx, ry);
/** A line through what `y` gives across the wall. */
const curve = (pen: Pen, y: (x: number) => number, from = 1.5, to = W - 1.5): void => {
  pen.moveTo(from, -y(from));
  for (let x = from; x < to; x += 0.5) pen.lineTo(Math.min(to, x + 0.5), -y(Math.min(to, x + 0.5)));
};

type Mode =
  | 'wrap'
  | 'measure'
  | 'right'
  | 'justify'
  | 'indent'
  | 'columns'
  | 'overflow'
  | 'maxlines'
  | 'dropcap'
  | 'anchor'
  | 'around'
  | 'regions'
  | 'shaped'
  | 'sides'
  | 'projected';

/** A paragraph as a wall: every word a block, every line a course, laid the way the feature lays them. */
function blocks(mode: Mode): Elevation {
  const rows = 8;
  const pitch = 1.95;
  const top = 1.4 + rows * pitch;
  const frames: (readonly [number, number, number])[] =
    mode === 'columns'
      ? [
          [3, 15.6, 0],
          [18.4, 31, 0],
        ]
      : mode === 'regions'
        ? [
            [3, 14.5, 3],
            [19.5, 31, 0],
          ]
        : [[5, 29, 0]];
  const hole = { x: 14.5, y: 1.4 + 4.2 * pitch, r: 3.6 };
  const words: number[][] = [];
  const beyond: number[][] = [];
  let k = 0;
  for (const [x0, x1, drop] of frames)
    for (let row = drop; row < rows; row += 1) {
      const y = top - (row + 1) * pitch + 0.45;
      const squeeze = mode === 'shaped' ? ((rows - 1 - row) / rows) * 9 : mode === 'projected' ? (row / rows) * 5 : 0;
      let from = x0 + (mode === 'shaped' ? squeeze : mode === 'projected' ? (rows - row) * 0.6 : 0);
      const to = x1 - (mode === 'shaped' ? squeeze : mode === 'projected' ? (rows - row) * 0.6 : 0);
      if (mode === 'indent' && row === 0) from += 3.2;
      if (mode === 'dropcap' && row < 3) from += 6.4;
      if (mode === 'sides' && row > 0 && row < 5) from += 7.5;
      const line: [number, number][] = [];
      let at = from;
      const limit = mode === 'overflow' ? W - 1 : to;
      for (;;) {
        const long = 1.5 + ((k * 7 + 3) % 5) * 0.85;
        if (at + long > limit || to - from < 2) break;
        line.push([at, long]);
        at += long + 0.7;
        k += 1;
      }
      const spare = to - (at - 0.7);
      const last = row === rows - 1;
      line.forEach((word, index) => {
        if (mode === 'right') word[0] += spare;
        if (mode === 'justify' && !last && line.length > 1) word[0] += (spare * index) / (line.length - 1);
      });
      for (const [x, long] of line) {
        if (mode === 'around' && Math.hypot(x + long / 2 - hole.x, y + 0.5 - hole.y) < hole.r + long / 2) continue;
        if (mode === 'maxlines' && row > 3) continue;
        (mode === 'overflow' && x + long > to ? beyond : words).push([x, y, long]);
      }
    }
  const [first] = frames;
  return made(
    (pen) => {
      if (mode === 'shaped') {
        pen
          .moveTo(first![0], 0)
          .lineTo((first![0] + first![1]) / 2, -(top + 4))
          .lineTo(first![1], 0);
        return;
      }
      for (const [x0, x1, drop] of frames) {
        const high = top - drop * pitch + 0.8;
        const lean = mode === 'projected' ? rows * 0.6 : 0;
        pen
          .moveTo(x0 + lean, 0)
          .lineTo(x0, -high)
          .lineTo(x1, -high)
          .lineTo(x1 - lean, 0);
      }
      if (mode === 'dropcap') {
        const [cap] = letters('serif', 'Q', 7.2);
        outline(pen, cap!, first![0] + 0.2, top - 3 * pitch + 0.6, false);
      }
    },
    (pen) => {
      for (const [x, y, long] of words) box(pen, x!, y!, long!, 1);
    },
    (pen) => {
      const [x0, x1] = first!;
      if (mode === 'around') pen.ellipse(hole.x, -hole.y, hole.r - 0.5);
      else if (mode === 'sides') box(pen, x0 + 0.4, top - 5 * pitch + 0.3, 6.4, 4 * pitch - 0.5);
      else if (mode === 'overflow') {
        for (const [x, y, long] of beyond) box(pen, x!, y!, long!, 1);
        ln(pen, x1, -1, x1, top + 2);
      } else if (mode === 'maxlines') {
        for (const dot of [0, 1.1, 2.2]) pen.ellipse(x1 - 4 + dot, -(top - 4 * pitch + 0.9), 0.28);
        ln(pen, x0, top - 4 * pitch - 0.3, x1, top - 4 * pitch - 0.3);
      } else if (mode === 'anchor') {
        const [cx, cy] = [(x0 + x1) / 2, top / 2 + 0.6];
        ln(pen, cx - 1.6, cy, cx + 1.6, cy);
        ln(pen, cx, cy - 1.6, cx, cy + 1.6);
        pen.ellipse(cx, -cy, 0.9);
      } else if (mode === 'regions') {
        const [, a1] = frames[0]!;
        const [b0] = frames[1]!;
        pen
          .moveTo(a1 + 0.6, -1.9)
          .quadTo((a1 + b0) / 2, -1.9, (a1 + b0) / 2, -(top / 2))
          .quadTo((a1 + b0) / 2, -(top - 0.9), b0 - 0.6, -(top - 0.9));
      } else if (mode === 'indent') span(pen, x0, x0 + 3.2, top - pitch + 0.95);
      else span(pen, x0, x1, top + 2.6);
    },
  );
}

const spec = specimen;
/** What stands at each place: a drawing of the feature itself, in the feature's own material, which is type. */
const DRAWN: Readonly<Record<string, () => Elevation>> = {
  type: () => spec('Ag', 'serif', { nodes: true }),
  'type/text': () => spec('Aa', 'serif'),
  'type/size': () => ladder('a', 'serif'),
  'type/tracking': () => spec('AVA', 'serif', { gap: 0.3 }),
  'type/word-space': () => spec('to be', 'serif', { space: 1 }),
  'type/features': () => spec('fi', 'serif', { nodes: true }),
  'type/ligatures': () => spec('fi', 'serif', { boxes: true, nodes: true }),
  'type/code-ligatures': () => spec('=>', 'mono', { boxes: true }),
  'type/color': () => spec('Aa', 'black', { hatch: true }),
  'type/spans': () => spec('Rr', 'serif', { boxes: true }),
  'type/rules': () => spec('Uxy', 'inter', { rules: true }),
  'type/styles': () => ladder('A', 'black'),

  paragraph: () => blocks('justify'),
  'paragraph/measure': () => blocks('measure'),
  'paragraph/wrap': () => blocks('wrap'),
  'paragraph/align': () => blocks('right'),
  'paragraph/justify': () => blocks('justify'),
  'paragraph/indent': () => blocks('indent'),
  'paragraph/columns': () => blocks('columns'),
  'paragraph/overflow': () => blocks('overflow'),
  'paragraph/max-lines': () => blocks('maxlines'),
  'paragraph/drop-cap': () => blocks('dropcap'),
  'paragraph/anchor': () => blocks('anchor'),
  'paragraph/layouts': () => blocks('columns'),

  flow: () => blocks('around'),
  'flow/around': () => blocks('around'),
  'flow/regions': () => blocks('regions'),
  'flow/shape': () => blocks('shaped'),
  'flow/sides': () => blocks('sides'),
  'flow/project': () => blocks('projected'),

  scripts: () => spec('عربي', 'arabic', { arrow: 'left' }),
  'scripts/arabic': () => spec('سلام', 'arabic', { nodes: true }),
  'scripts/direction': () => spec('abc', 'serif', { arrow: 'left' }),
  'scripts/language': () => spec('ي', 'arabic', { nodes: true }),
  'scripts/fallback': () => spec('Aa', 'serif', { boxes: true }),
  'scripts/missing': () => spec('a?c', 'serif', { missing: 1 }),

  'scripts/line-breaks': () => blocks('wrap'),
  // Letters hang from one line, and the vowel's hook reaches back over the letter before it.
  'scripts/devanagari': () =>
    made(
      (pen) => {
        ln(pen, 2, 12, 32, 12);
        for (const x of [9, 17, 25, 31]) ln(pen, x, 12, x, 2);
        for (const x of [12.2, 20.2]) ring(pen, x, 6.4, 2.6, 2.8);
        pen.moveTo(9, -12).quadTo(9.5, -17, 14, -16.4).quadTo(17, -16, 17, -12);
      },
      (pen) => {
        for (const y of [2, 14.6]) ln(pen, 1, y, 33, y);
        for (const x of [5, 9, 17, 25, 31]) ln(pen, x, 0, x, 1.2);
      },
      (pen) => {
        pen.moveTo(21, -14.4).quadTo(14, -20.5, 7, -14.4);
        pen.moveTo(8.6, -14.6).lineTo(7, -14.4).lineTo(7.2, -16);
      },
    ),
  // Three runs on one line, each with its own way to go.
  'scripts/mixed': () => {
    const runs = [
      [32, 23.4],
      [12.4, 21.6],
      [10.6, 2],
    ] as const;
    return made(
      (pen) => {
        for (const [from, to] of runs) box(pen, Math.min(from, to), 2, Math.abs(to - from), 7);
      },
      (pen) => {
        for (const [from, to] of runs)
          for (let k = 1; k < 5; k += 1) ln(pen, from + ((to - from) * k) / 5, 2, from + ((to - from) * k) / 5, 9);
      },
      (pen) => {
        for (const [from, to] of runs) {
          const back = Math.sign(from - to) * 1.3;
          ln(pen, from, 11.4, to, 11.4);
          pen
            .moveTo(to + back, -12.2)
            .lineTo(to, -11.4)
            .lineTo(to + back, -10.6);
        }
      },
    );
  },
  // A letter on its line with one storey under it and two over it.
  'scripts/thai': () =>
    made(
      (pen) => {
        for (const x of [4, 14, 24]) box(pen, x, 5, 6, 6);
        ln(pen, 1, 5, 33, 5);
      },
      (pen) => {
        for (const y of [2, 5, 11, 14, 17]) ln(pen, 1, y, 33, y);
        for (const x of [4, 10, 14, 20, 24, 30]) ln(pen, x, 1, x, 17.6);
      },
      (pen) => {
        pen.moveTo(4.6, -11.8).quadTo(7, -14.6, 9.4, -11.8).close();
        ln(pen, 8.4, 14.6, 8.4, 16.6);
        pen.moveTo(18, -4.2).quadTo(18, -2.4, 19.6, -2.4).lineTo(19.6, -4.2);
        pen.moveTo(24.6, -11.8).quadTo(27, -14.6, 29.4, -11.8).close();
      },
    ),
  // Two blocks, and the parts each is put together from.
  'scripts/korean': () =>
    made(
      (pen) => {
        for (const x of [3, 18.5]) box(pen, x, 1.6, 12.5, 12.5);
        box(pen, 4, 7.4, 5.6, 5.7);
        box(pen, 10.6, 7.4, 3.9, 5.7);
        box(pen, 4, 2.6, 10.5, 3.8);
        box(pen, 19.5, 9.8, 10.5, 3.3);
        box(pen, 19.5, 7.4, 10.5, 1.4);
        box(pen, 19.5, 2.6, 10.5, 3.8);
      },
      (pen) => {
        for (const y of [1.6, 14.1]) ln(pen, 0.6, y, 33.4, y);
        for (const x of [3, 15.5, 18.5, 31]) ln(pen, x, 0.6, x, 17.4);
      },
      (pen) => {
        span(pen, 3, 15.5, 16.4);
        span(pen, 18.5, 31, 16.4);
      },
    ),
  // The squared paper Chinese is written on, a letter to a square.
  'scripts/chinese': () =>
    made(
      (pen) => {
        for (let k = 0; k <= 3; k += 1) ln(pen, 3, 1.6 + k * 4.6, 30.6, 1.6 + k * 4.6);
        for (let k = 0; k <= 6; k += 1) ln(pen, 3 + k * 4.6, 1.6, 3 + k * 4.6, 15.4);
      },
      (pen) => {
        for (let k = 0; k < 18; k += 1) {
          const [x, y] = [3 + (k % 6) * 4.6, 1.6 + Math.floor(k / 6) * 4.6];
          if (k === 11) continue;
          ln(pen, x + 0.6, y + 2.3, x + 4, y + 2.3);
          ln(pen, x + 2.3, y + 0.6, x + 2.3, y + 4);
        }
      },
      (pen) => {
        box(pen, 26, 6.2, 4.6, 4.6);
        ring(pen, 8.9, 2.9, 0.5);
        pen.moveTo(28.3, -8.5).lineTo(28.3, -5).lineTo(9.6, -4.4);
      },
    ),
  // Fonts one behind another, asked from the front.
  'scripts/every-script': () =>
    made(
      (pen) => {
        for (let k = 0; k < 8; k += 1) {
          const [x, y] = [2 + k * 2.4, k * 1.1];
          if (k === 0) box(pen, x, y, 13, 9);
          else
            pen
              .moveTo(x, -(y + 7.9))
              .lineTo(x, -(y + 9))
              .lineTo(x + 13, -(y + 9))
              .lineTo(x + 13, -y)
              .lineTo(x + 10.6, -y);
        }
        const [letter] = letters('serif', 'A', 9);
        outline(pen, letter!, 5.4, 1.4, false);
      },
      (pen) => {
        for (const y of [1.4, 7.4]) ln(pen, 2, y, 15, y);
        ln(pen, 15, 0, 31.8, 7.7);
        ln(pen, 2, 9, 18.8, 16.7);
      },
      (pen) => {
        ln(pen, 17.6, 0.4, 32.4, 7.2);
        pen.moveTo(30.6, -7.3).lineTo(32.4, -7.2).lineTo(31.6, -5.6);
      },
    ),

  editing: () => spec('edit', 'serif', { caret: 2 }),
  'editing/caret': () => spec('ab', 'serif', { caret: 1 }),
  'editing/hit-test': () => spec('hit', 'serif', { boxes: true, caret: 2 }),
  'editing/selection': () => spec('select', 'serif', { select: [1, 4] }),
  'editing/units': () => spec('fi', 'serif', { boxes: true, caret: 1 }),
  'editing/move': () => spec('abc', 'serif', { caret: 1, arrow: 'right' }),
  'editing/replace': () => spec('old', 'serif', { select: [0, 3] }),
  'editing/split-caret': () => spec('ab', 'serif', { caret: 2, arrow: 'left' }),
  'editing/field': () => spec('say_', 'mono', { boxes: true, caret: 3 }),
  'editing/input-methods': () => spec('nihon', 'serif', { rules: true }),
  'editing/offsets': () => spec('é', 'serif', { nodes: true, caret: 1 }),

  anatomy: () => spec('g', 'serif', { nodes: true }),
  'anatomy/outline': () => spec('R', 'serif', { nodes: true }),
  'anatomy/measure': () => blocks('measure'),
  'anatomy/lines': () => blocks('wrap'),
  'anatomy/glyphs': () => spec('glyph', 'serif', { boxes: true }),
  'anatomy/widths': () => blocks('indent'),
  'anatomy/flags': () => spec('fifl', 'serif', { caret: 2 }),
  'anatomy/on-layout': () => spec('fit', 'serif', { select: [0, 3] }),
  'anatomy/spaces': () => blocks('anchor'),
  'anatomy/borrow': () => spec('g', 'black', { hatch: true }),

  ink: () => raster('a', 'black'),
  'ink/formats': () => raster('S', 'serif', 1.3),
  'ink/outline': () => spec('O', 'black', { shadow: [0.55, 0.55] }),
  'ink/drop-shadow': () => spec('Aa', 'black', { shadow: [1.2, -1.2] }),
  'ink/cast-shadow': () => spec('A', 'black', { shadow: [3.4, -1.6], hatch: true }),
  'ink/material': () => spec('M', 'black', { hatch: true }),
  'ink/pixel-snapping': () => raster('e', 'inter', 0.8),

  'ink/ladder': () => ladder('e', 'serif'),
  'ink/strikes': () => raster('16', 'mono', 1.25),
  // The grid a letter is stored on: the nearer a dot is to the edge, the larger it is drawn.
  'ink/msdf': () => {
    const { letters: set, xs, base } = lay('black', 'R', 0, 13, 28);
    const [letter] = set;
    const near = letter!.contours.flatMap((contour) =>
      contour.flatMap((s) =>
        [0, 0.25, 0.5, 0.75].map((t) => {
          const at = (a: number, b: number, c: number): number =>
            s[6] ? a + (c - a) * t : (1 - t) ** 2 * a + 2 * t * (1 - t) * b + t * t * c;
          return [xs[0]! + at(s[0]!, s[2]!, s[4]!), base - at(s[1]!, s[3]!, s[5]!)] as const;
        }),
      ),
    );
    return made(
      (pen) => outline(pen, letter!, xs[0]!, base, false),
      (pen) => {
        for (let x = 8; x <= 26; x += 1.2)
          for (let y = 0.8; y <= 16; y += 1.2) {
            const far = Math.min(...near.map(([a, b]) => Math.hypot(a - x, b - y)));
            if (far < 2.4) ring(pen, x, y, 0.5 - far * 0.17);
          }
      },
      (pen) => {
        for (const reach of [1.2, 2.4])
          box(pen, xs[0]! - reach, base - reach, letter!.advance + reach * 2, 13 + reach * 2);
      },
    );
  },
  'ink/slug': () => spec('&', 'serif', { nodes: true, boxes: true }),
  'ink/positions': () => spec('xy', 'black', { hatch: true, boxes: true }),
  'ink/relief': () => spec('R', 'black', { shadow: [0.8, -0.8], hatch: true }),
  'ink/marble': () =>
    posed(
      'MB',
      'black',
      15,
      (i) => ({ x: 9.4 + i * 14.4, y: 1.8 }),
      (pen) => {
        for (let k = 0; k < 9; k += 1)
          curve(pen, (x) => 2 + k * 1.3 + Math.sin(x * 0.5 + k * 1.3) * 0.7 + Math.sin(x * 0.17 + k) * 1.1, 2, 32);
      },
      (pen) => curve(pen, (x) => 7 + Math.sin(x * 0.5 + 1) * 0.7 + Math.sin(x * 0.17) * 1.1, 2, 32),
    ),
  'ink/bloom': () => spec('Glow', 'black', { shadow: [0.3, 0.3], boxes: true }),

  scale: () => repeat('a', 'serif', 8, 3),
  'scale/groups': () => repeat('g', 'serif', 6, 3),
  'scale/order': () => spec('123', 'black', { shadow: [0.9, 0.9] }),
  'scale/batching': () => repeat('b', 'inter', 9, 4),
  'scale/split': () => spec('SPLIT', 'black', { gap: 0.22 }),
  'scale/handles': () => repeat('h', 'serif', 5, 2),
  'scale/on-demand': () => spec('1/60', 'mono', { select: [0, 1] }),
  'scale/capacity': () => repeat('n', 'mono', 8, 3),

  motion: () =>
    posed(
      'MOTION',
      'black',
      6,
      (i) => ({ x: 4.5 + i * 5, y: 6 + Math.sin(i * 1.1) * 3, turn: Math.cos(i * 1.1) * 0.45 }),
      (pen) => curve(pen, (x) => 3.4 + Math.sin((x - 4.5) * 0.22) * 3),
      (pen) => ln(pen, 4.5, 14.5, 29.5, 14.5),
    ),
  'motion/circle': () =>
    posed(
      'roundandround',
      'serif',
      4,
      (i, all) => {
        const turn = (i / all) * Math.PI * 2;
        return { x: 17 + Math.sin(turn) * 6, y: 9.6 + Math.cos(turn) * 6, turn: -turn };
      },
      (pen) => {
        ring(pen, 17, 9.6, 6);
        ring(pen, 17, 9.6, 9);
      },
      (pen) => {
        ln(pen, 17, 9.6, 23, 9.6);
        ring(pen, 17, 9.6, 0.4);
      },
    ),
  'motion/ribbon': () =>
    posed(
      'RIBBON',
      'black',
      6,
      (i) => ({
        x: 4.5 + i * 5,
        y: 6.5 + Math.sin(i * 1.4) * 2.6,
        turn: Math.cos(i * 1.4) * 0.5,
        wide: 0.7 + 0.3 * Math.abs(Math.cos(i * 1.4)),
      }),
      (pen) => {
        curve(pen, (x) => 5.6 + Math.sin((x - 4.5) * 0.28) * 2.6);
        curve(pen, (x) => 11.6 + Math.sin((x - 4.5) * 0.28) * 2.6);
      },
      (pen) => curve(pen, (x) => 8.6 + Math.sin((x - 4.5) * 0.28) * 2.6, 4, 12),
    ),
  'motion/apart': () =>
    posed(
      'BREAK',
      'black',
      6.5,
      (i) => [
        { x: 5 + i * 6, y: 1.6, faint: true },
        { x: 5 + i * 6 + (i - 2) * 0.6, y: [9, 12, 7.5, 13, 8][i]!, turn: [0.7, -0.4, 0.25, 0.9, -0.8][i]! },
      ],
      () => undefined,
      (pen) => {
        for (const [i, y] of [9, 12, 7.5, 13, 8].entries()) ln(pen, 5 + i * 6, 6.4, 5 + i * 6 + (i - 2) * 0.6, y - 0.6);
      },
    ),
  'motion/orbit': () =>
    posed(
      'INORBITINORBIT',
      'black',
      4,
      (i, all) => {
        const turn = (i / all) * Math.PI * 2;
        const near = 0.72 + 0.28 * Math.cos(turn);
        return {
          x: 17 + Math.sin(turn) * 13,
          y: 7.6 - Math.cos(turn) * 4.4,
          wide: near * (0.25 + 0.75 * Math.abs(Math.cos(turn))) * Math.sign(Math.cos(turn) || 1),
          high: near,
        };
      },
      (pen) => ring(pen, 17, 7.6, 13, 4.4),
      (pen) => {
        ln(pen, 17, 3.2, 17, 15);
        ring(pen, 17, 7.6, 0.4);
      },
    ),
  'motion/flap': () =>
    posed(
      'CAIRO',
      'mono',
      8.6,
      (i) => ({ x: 5 + i * 6, y: 4 + (i > 2 ? [0, 0, 0, 1.4, 2.6][i]! : 0), high: [1, 1, 1, 0.55, 0.16][i]! }),
      (pen) => {
        for (let i = 0; i < 5; i += 1) box(pen, 2.4 + i * 6, 2.6, 5.2, 9.6);
      },
      (pen) => {
        for (let i = 0; i < 5; i += 1) ln(pen, 2.4 + i * 6, 7.4, 7.6 + i * 6, 7.4);
      },
    ),
  'motion/words': () =>
    posed(
      'SAYIT',
      'black',
      7,
      (i) => (i < 3 ? { x: 5 + i * 5.4, y: 1.4 } : { x: 24 + (i - 3) * 4.4, y: 9.4 }),
      (pen) => {
        for (const x of [22.4, 25, 28, 30.4]) ln(pen, x, 1.6, x, 8.6);
      },
      (pen) => {
        ln(pen, 26, 7.8, 26, 2);
        pen.moveTo(25.2, -3.2).lineTo(26, -2).lineTo(26.8, -3.2);
      },
    ),
  'motion/drum': () =>
    posed(
      'MonTueWedThu',
      'serif',
      6,
      (i) => {
        const [row, column] = [Math.floor(i / 3), i % 3];
        const [y, high] = (
          [
            [12.6, 0.42],
            [8, 0.86],
            [3.6, 0.8],
            [1.6, 0.32],
          ] as const
        )[row]!;
        return { x: 12 + column * 4.6, y, high };
      },
      (pen) => {
        for (const x of [5, 28]) ring(pen, x, 8.2, 2, 7.2);
        ln(pen, 5, 15.4, 28, 15.4);
        ln(pen, 5, 1, 28, 1);
      },
      (pen) => {
        ln(pen, 2, 8.2, 32, 8.2);
        ring(pen, 5, 8.2, 0.4);
        ring(pen, 28, 8.2, 0.4);
      },
    ),
  'motion/ripple': () =>
    posed(
      'ripple',
      'serif',
      7,
      (i) => ({ x: 5 + i * 4.8, y: 5 + Math.sin(i * 1.7) * 1.6 }),
      (pen) => {
        for (const r of [4, 7, 10, 13]) ring(pen, 17, 3, r, r * 0.22);
      },
      (pen) => ring(pen, 17, 3, 1.4, 0.4),
    ),
  'motion/letter-index': () =>
    posed(
      '01234',
      'mono',
      6.4,
      (i) => ({ x: 5 + i * 6, y: 3 + i * 1.7 }),
      (pen) => {
        for (let i = 0; i < 5; i += 1) ln(pen, 5 + i * 6, 0, 5 + i * 6, 2.6 + i * 1.7);
      },
      (pen) => ln(pen, 3, 2.2, 31, 10.2),
    ),

  space: () =>
    posed(
      'XYZ',
      'black',
      8,
      (i) => ({ x: 7 + i * 10, y: 3 + i * 2.2, wide: 1 - i * 0.12, high: 1 - i * 0.12 }),
      (pen) => {
        for (let i = 0; i < 3; i += 1) box(pen, 3 + i * 10, 2 + i * 2.2, 8 - i * 0.8, 7.6 - i * 0.8);
      },
      (pen) => {
        ln(pen, 1.5, 1.4, 11, 1.4);
        ln(pen, 1.5, 1.4, 1.5, 11);
        ln(pen, 1.5, 1.4, 6, 4);
      },
    ),
  'space/place': () =>
    posed(
      'HERE',
      'black',
      7,
      (i) => ({ x: 6 + i * 7.4, y: 2.4 + i * 1.6, high: 1 - i * 0.14, wide: 1 - i * 0.14 }),
      (pen) => {
        ln(pen, 1, 1.6, 33, 8.4);
        ln(pen, 1, 8.6, 33, 11.8);
      },
      (pen) => {
        ln(pen, 1.5, 1.4, 1.5, 12);
        ln(pen, 1.5, 1.4, 9, 1.4);
      },
    ),
  'space/angle': () =>
    posed(
      'farandaway',
      'serif',
      6,
      (i) =>
        i < 3
          ? { x: 10 + i * 6.4, y: 1.4, wide: 1.4, high: 0.9 }
          : i < 6
            ? { x: 12.4 + (i - 3) * 4.4, y: 6.8, high: 0.55 }
            : { x: 13.4 + (i - 6) * 2.6, y: 10.4, wide: 0.6, high: 0.3 },
      (pen) => {
        ln(pen, 2, 0.4, 15.4, 13);
        ln(pen, 32, 0.4, 18.6, 13);
      },
      (pen) => ln(pen, 1, 13.4, 33, 13.4),
    ),
  'space/labels': () =>
    posed(
      'abcde',
      'serif',
      4.6,
      (i) => ({ x: 4.4 + i * 6.2, y: [8.4, 11.4, 6.4, 10, 7.6][i]! }),
      (pen) => {
        for (const [i, y] of [8.4, 11.4, 6.4, 10, 7.6].entries()) ln(pen, 4.4 + i * 6.2, 1.8, 4.4 + i * 6.2, y - 0.9);
      },
      (pen) => {
        for (let i = 0; i < 5; i += 1) ring(pen, 4.4 + i * 6.2, 1.2, 0.6);
      },
    ),
  'space/billboard': () => spec('look', 'serif', { arrow: 'left', boxes: true }),
  'space/depth': () => spec('OOO', 'black', { shadow: [1.4, 1] }),
  'space/culling': () => spec('out', 'black', { select: [0, 2] }),

  shapes: () => spec('&', 'serif', { nodes: true }),

  ...(LIVE
    ? {
        micro: () => caliper('g', 'serif'),
        'micro/size': () => caliper('4831', 'black'),
        'micro/text': () => spec('ça!', 'serif', { boxes: true }),
        'micro/change': () => spec('09:41', 'mono', { select: [4, 5] }),
        'micro/letters': () =>
          posed(
            'Nocturne',
            'black',
            5.6,
            (i) => ({ x: 4.6 + i * 3.6, y: 5 + Math.sin(i * 0.9) * 3.2 }),
            (pen) => curve(pen, (x) => 4.4 + Math.sin(((x - 4.6) / 3.6) * 0.9) * 3.2),
            (pen) => {
              for (let i = 0; i < 8; i += 1) ring(pen, 4.6 + i * 3.6, 4.4 + Math.sin(i * 0.9) * 3.2, 0.35);
            },
          ),
        'micro/one-draw': () => repeat('m', 'black', 9, 4),
        'micro/camera': () =>
          posed(
            'aaaa',
            'serif',
            13,
            (i) => ({ x: 7 + i * 7.4, y: 1.6 + i * 1.7, wide: 1 - i * 0.2, high: 1 - i * 0.2 }),
            (pen) => {
              ln(pen, 2, 1.6, 33, 8.2);
              ln(pen, 2, 10, 33, 11.4);
            },
            (pen) => ln(pen, 1, 9.4, 33, 9.4),
          ),
        'micro/zoom': () => ladder('a', 'serif'),
        'micro/pen': () => spec('S', 'serif', { nodes: true }),
        'micro/svg': () => spec('&', 'black', { nodes: true }),
        'micro/stroke': () => spec('Z', 'black', { nodes: true, shadow: [0.9, 0.7] }),
        'micro/text-mode': () => raster('@', 'mono', 0.9),
        'micro/font': () => spec('Aé', 'serif', { missing: 1 }),
        'micro/first-frame': () => raster('g', 'serif', 1.6),
        'micro/rocks': () => caliper('13305', 'mono'),
        'micro/or-glyph': () => spec('m/g', 'serif', { boxes: true }),
      }
    : {}),

  fonts: () => spec('R', 'serif', { mirror: true }),
  'fonts/load': () => spec('Aa', 'serif', { boxes: true }),
  'fonts/command': () => spec('$_', 'mono'),
  'fonts/bake': () => spec('B', 'black', { mirror: true, hatch: true }),
  'fonts/worker': () => spec('W', 'black', { mirror: true }),
  'fonts/bakers': () => spec('abc', 'black', { mirror: true }),
  'fonts/inspect': () => spec('i', 'serif', { nodes: true }),
  'fonts/icons': () => spec('<3', 'black', { nodes: true }),
  'fonts/glyph-map': () => spec('U+F5', 'mono', { boxes: true }),
  'fonts/subset': () => spec('abz', 'serif', { missing: 2 }),
  'fonts/transfer': () => spec('a>a', 'serif', { arrow: 'right' }),
  'fonts/fresh': () => raster('ok', 'mono', 1.1),

  frameworks: () => spec('</>', 'mono'),
  'frameworks/react': () => spec('<R>', 'mono'),
  'frameworks/hooks': () => spec('use', 'mono'),
  'frameworks/boundary': () => spec('[!]', 'mono', { select: [0, 3] }),
  'frameworks/vue': () => spec('<V>', 'mono'),
  'frameworks/typegpu': () => spec('gpu', 'mono', { boxes: true }),
  'frameworks/three-typegpu': () => spec('tsl', 'mono', { boxes: true }),
  'frameworks/pixi': () => spec('<P>', 'mono'),
  'frameworks/pixi-react': () => spec('<P/>', 'mono'),
  'frameworks/pixi-material': () => spec('{P}', 'mono'),

  engine: () => spec('{}', 'mono', { nodes: true }),
  'engine/lifecycle': () => spec('init', 'mono'),
  'engine/tsl': () => spec('fn', 'mono', { nodes: true }),
  'engine/typegpu-shaders': () => spec('fn', 'mono', { boxes: true }),
  'engine/config': () => spec('{}', 'mono'),
  'engine/codec': () => raster('01', 'mono', 1.1),
  'engine/format': () => raster('f', 'serif', 1.2),
  'engine/resources': () => repeat('r', 'mono', 6, 2),
  'engine/built-in': () => raster('g', 'black'),
  'engine/placements': () => spec('glyph', 'serif', { boxes: true }),
  'engine/prepare': () => spec('1,2,3', 'mono', { arrow: 'right' }),
  'engine/plan': () => repeat('p', 'mono', 7, 3),
  'engine/roots': () => repeat('R', 'mono', 3, 2),

  project: () => spec('ok', 'mono', { boxes: true }),
  'project/install': () => spec('npm', 'mono', { caret: 3 }),
  'project/typescript': () => spec('.ts', 'mono', { boxes: true }),
  'project/testing': () => spec('ok?', 'mono', { select: [0, 2] }),
  'project/speed': () => ladder('1', 'mono'),
  'project/trouble': () => spec('?!', 'black', { nodes: true }),
  'project/migrate': () => spec('0.2', 'mono', { arrow: 'right' }),

  errors: () => spec('a?c', 'serif', { missing: 1 }),
  'errors/input': () => spec('NaN', 'mono', { missing: 1 }),
  'errors/colours': () => spec('#f0', 'mono', { select: [0, 3] }),
  'errors/codes': () => spec('E01', 'mono', { boxes: true }),
  'errors/phase': () => spec('wait', 'mono', { caret: 2 }),
  'errors/engine': () => spec('bug', 'mono', { missing: 1 }),
};

/** The drawing for a place, and for one that has none of its own the old family of its island. */
export function drawingFor(id: string, family: string, member: number): Elevation {
  const draw = DRAWN[id];
  if (draw !== undefined)
    try {
      return draw();
    } catch {
      // A face without the letters asked for: the family's building stands in.
    }
  return BUILDINGS[family]!(member);
}
