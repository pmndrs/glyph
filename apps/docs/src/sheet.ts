import { path } from '@pmndrs/glyph/shape';
import type { Shape } from '@pmndrs/glyph/three/shape';
import { Group, type Object3D } from 'three/webgpu';

import { ISLANDS } from './islands/index.js';
import { clamp, ease, faces, GOLD, handle, layer, letters, route, shape, WHITE, type Letter } from './lib.js';

type Pen = Parameters<Extract<Parameters<typeof path>[0], (pen: never) => unknown>>[0];
type Text = ReturnType<typeof handle.createText>;
type Point = readonly [number, number];

/** The pens a sheet is drawn with: all hairlines, so a line is as fine from the title as from a doorstep. */
const HAIR = { fill: null, strokeUnits: 'pixel', strokeJoin: 'round', strokeCap: 'butt' } as const;
const INK = '#bfc4c9';
const LABEL = '#a9a49d';

const line = (pen: Pen, x0: number, y0: number, x1: number, y1: number): void =>
  void pen.moveTo(x0, -y0).lineTo(x1, -y1);
const cross = (pen: Pen, x: number, y: number, arm: number): void => {
  line(pen, x - arm, y, x + arm, y);
  line(pen, x, y - arm, x, y + arm);
};
/** A dimension line: its two witness ticks, struck through at 45° as a drafter does. */
const dimension = (pen: Pen, x0: number, y0: number, x1: number, y1: number, tick = 0.7): void => {
  line(pen, x0, y0, x1, y1);
  const long = Math.hypot(x1 - x0, y1 - y0);
  const [nx, ny] = [(-(y1 - y0) / long) * tick, ((x1 - x0) / long) * tick];
  const [tx, ty] = [((x1 - x0) / long) * tick, ((y1 - y0) / long) * tick];
  for (const [x, y] of [
    [x0, y0],
    [x1, y1],
  ] as const) {
    line(pen, x - nx, y - ny, x + nx, y + ny);
    line(pen, x - (nx + tx) * 0.6, y - (ny + ty) * 0.6, x + (nx + tx) * 0.6, y + (ny + ty) * 0.6);
  }
};

/** The outline of set letters as one path, moved to where they are printed. */
export const outlineOf = (pen: Pen, laid: readonly Letter[], dx: number, dy: number): void => {
  for (const letter of laid)
    for (const contour of letter.contours) {
      contour.forEach((s, at) => {
        if (at === 0) pen.moveTo(dx + letter.x + s[0]!, s[1]! - dy);
        if (s[6]) pen.lineTo(dx + letter.x + s[4]!, s[5]! - dy);
        else pen.quadTo(dx + letter.x + s[2]!, s[3]! - dy, dx + letter.x + s[4]!, s[5]! - dy);
      });
      pen.close();
    }
};
/** What a punch-cutter draws over a letter: every point on its curves, and the handle each curve is pulled by. */
export const constructionOf = (
  laid: readonly Letter[],
  dx: number,
  dy: number,
  node: number,
): { readonly handles: (pen: Pen) => void; readonly nodes: (pen: Pen) => void } => ({
  handles(pen) {
    for (const letter of laid)
      for (const contour of letter.contours)
        for (const s of contour) {
          if (s[6]) continue;
          const at = dx + letter.x;
          pen
            .moveTo(at + s[0]!, s[1]! - dy)
            .lineTo(at + s[2]!, s[3]! - dy)
            .lineTo(at + s[4]!, s[5]! - dy);
          pen.ellipse(at + s[2]!, s[3]! - dy, node * 0.62);
        }
  },
  nodes(pen) {
    for (const letter of laid)
      for (const contour of letter.contours)
        for (const s of contour) pen.rect(dx + letter.x + s[0]! - node / 2, s[1]! - dy - node / 2, node, node);
  },
});

/** How high a face's capitals and lower case stand, measured on its own outlines at a size. */
export function metricsOf(font: Parameters<typeof letters>[0], size: number) {
  const top = (text: string): number => -letters(font, text, size)[0]!.path.bounds.y;
  const foot = letters(font, 'p', size)[0]!.path.bounds;
  return { cap: top('H'), x: top('x'), ascender: top('l'), descender: foot.y + foot.height, round: top('O') };
}

const fixed = (value: number): string => value.toFixed(2);

/**
 * What is drawn on the endless sheet itself, flat: the survey grid, the specimen the title stands up from, the ring
 * and its degrees, an axis to every island with the island's ground around it. All of it is linework in a handful of
 * shapes; every figure printed is measured from what it stands beside.
 */
export class Sheet {
  /** Where the title's letters stand, and how big. */
  static readonly SIZE = 21;
  static readonly RING = 78;
  /** How far in front of the standing word its flat drawing lies. */
  static readonly FRONT = 27;

  readonly #grid: Shape;
  readonly #marks: Shape;
  readonly #drawn: { readonly shape: Shape; readonly from: number; readonly pace: number }[] = [];
  readonly #texts: Text[] = [];
  readonly #needle: Group;
  readonly #lit: Shape;

  constructor(
    ink: Object3D,
    readonly texts: Object3D,
    raised: Object3D,
    plan: ReadonlyMap<string, Point>,
    narrow: boolean,
  ) {
    // The survey grid goes with the reader: a line every hundred units, a cross every twenty.
    const field = layer(ink, -1);
    this.#grid = shape(field, {
      ...HAIR,
      path: path((pen) => {
        for (let at = -1500; at <= 1500; at += 100) {
          line(pen, at, -1500, at, 1500);
          line(pen, -1500, at, 1500, at);
        }
      }),
      stroke: INK,
      strokeWidth: 1,
      strokeOpacity: 0.13,
    });
    this.#marks = shape(field, {
      ...HAIR,
      path: path((pen) => {
        for (let x = -360; x <= 360; x += 20)
          for (let y = -360; y <= 360; y += 20) if (x % 100 !== 0 || y % 100 !== 0) cross(pen, x, y, 0.55);
      }),
      stroke: INK,
      strokeWidth: 1,
      strokeOpacity: 0.34,
    });

    const flat = layer(ink, 0);
    const pen = (
      draw: (pen: Pen) => void,
      stroke: string,
      strokeWidth: number,
      strokeOpacity: number,
      from: number,
      pace = 0.5,
      more: Partial<Parameters<typeof shape>[1]> = {},
    ): Shape => {
      const made = shape(flat, { ...HAIR, path: path(draw), stroke, strokeWidth, strokeOpacity, ...more });
      this.#drawn.push({ shape: made, from, pace });
      return made;
    };
    const say = (
      text: string,
      x: number,
      y: number,
      size: number,
      color = LABEL,
      turn = 0,
      font: 'mono' | 'inter' = 'mono',
      parent: Object3D = texts,
    ): Text => {
      const made = handle.createText({
        font: faces[font],
        text,
        layout: { wrap: 'none' },
        style: { color, fontSize: size, lineHeight: 1 },
      });
      made.position.set(x, y, 0);
      made.rotation.z = turn;
      parent.add(made);
      this.#texts.push(made);
      return made;
    };

    // ── The specimen: the title's own letters as the foundry drew them, in front of where they stand.
    const size = Sheet.SIZE;
    const laid = letters('black', 'GLYPH', size);
    const last = laid.at(-1)!;
    const wide = last.x + last.advance;
    const left = -wide / 2;
    const base = -Sheet.FRONT;
    const metrics = metricsOf('black', size);
    const build = constructionOf(laid, left, base, 0.5);
    pen((p) => outlineOf(p, laid, left, base), WHITE, 1.5, 0.95, 0.1, 0.45);
    pen(build.handles, INK, 1, 0.5, 0.5, 0.6);
    pen(build.nodes, WHITE, 1.2, 0.9, 0.7, 0.8);
    const [west, east] = [left - (narrow ? 4 : 17), wide / 2 + 9];
    const levels = [
      ['baseline', 0],
      ['x-height', metrics.x],
      ['cap height', metrics.cap],
    ] as const;
    pen(
      (p) => {
        for (const [, up] of levels) line(p, west, base + up, east, base + up);
        // Every letter's width, marked off under the line it sits on.
        for (const letter of laid)
          dimension(p, left + letter.x, base - 3.4, left + letter.x + letter.advance, base - 3.4);
      },
      INK,
      1,
      0.62,
      0.25,
      0.5,
    );
    // From the drawing to the foot of each letter standing behind it.
    pen(
      (p) => {
        for (const x of [...laid.map((letter) => letter.x), wide]) line(p, left + x, base - 4.6, left + x, -1);
      },
      INK,
      1,
      0.3,
      0.6,
      0.5,
      { strokeDash: [0.7, 0.7] },
    );
    // Round letters reach past flat ones so as to look the same height: the overshoot, in gold because it is the trick.
    pen(
      (p) => line(p, left + laid[0]!.x, base + metrics.round, left + laid[1]!.x, base + metrics.round),
      GOLD,
      1.4,
      1,
      1,
      1,
    );
    for (const [name, up] of levels) say(`${name}  ${fixed(up)}`, west, base + up + 1.7, 1.25);
    say(`overshoot  ${fixed(metrics.round - metrics.cap)}`, left + laid[0]!.x, base + metrics.round + 1.6, 1.05, GOLD);
    for (const letter of laid) say(fixed(letter.advance), left + letter.x + letter.advance / 2 - 1.6, base - 4.1, 1.15);
    say('Type, shaped and drawn on the GPU.', left, base - 8.5, 2.3, '#e9e4dd', 0, 'inter');
    say(`Inter Black, set at ${size} units. Every point above is a point of the font.`, left, base - 12, 1.15);

    // How tall the word stands, on a rule standing beside it.
    const rule = layer(ink, 3, wide / 2 + 5, 0);
    rule.rotation.x = Math.PI / 2;
    this.#drawn.push({
      shape: shape(rule, {
        ...HAIR,
        path: path((p) => {
          dimension(p, 0, 0, 0, metrics.cap, 0.6);
          line(p, -5, metrics.cap, 0.8, metrics.cap);
        }),
        stroke: INK,
        strokeWidth: 1,
        strokeOpacity: 0.8,
      }),
      from: 1.4,
      pace: 0.8,
    });
    const tall = new Group();
    tall.position.set(wide / 2 + 6, 0, metrics.cap / 2 + 0.5);
    tall.rotation.x = Math.PI / 2;
    raised.add(tall);
    say(fixed(metrics.cap), 0, 0, 1.2, '#d8d3cc', 0, 'mono', tall);

    // ── The ring, marked in degrees like a protractor. The gold circle itself is the page's.
    const R = Sheet.RING;
    pen(
      (p) => {
        for (let degree = 0; degree < 360; degree += 2) {
          const [c, s] = [Math.cos((degree * Math.PI) / 180), Math.sin((degree * Math.PI) / 180)];
          const long = degree % 30 === 0 ? 3.4 : degree % 10 === 0 ? 2.2 : 1;
          line(p, c * (R + 1), s * (R + 1), c * (R + 1 + long), s * (R + 1 + long));
        }
      },
      INK,
      1,
      0.55,
      0.8,
      1.2,
    );
    for (let degree = 0; degree < 360; degree += 30) {
      const turn = (degree * Math.PI) / 180;
      say(`${degree}°`, Math.cos(turn) * (R + 7.4), Math.sin(turn) * (R + 7.4), 1.3, LABEL, turn - Math.PI / 2);
    }

    // ── An axis to every island, a numbered bubble on it, and the island's ground: contours round its plots and the
    // way through them in reading order.
    const axes: ((p: Pen) => void)[] = [];
    const bubbles: ((p: Pen) => void)[] = [];
    const plots: ((p: Pen) => void)[] = [];
    const ways: ((p: Pen) => void)[] = [];
    const contours: ((p: Pen) => void)[] = [];
    for (const [index, island] of ISLANDS.entries()) {
      const [x, y] = plan.get(island.slug)!;
      const [toX, toY] = [x + 22, y + 18];
      const r = Math.hypot(toX, toY);
      const [c, s] = [toX / r, toY / r];
      axes.push((p) => {
        line(p, c * (R + 22), s * (R + 22), c * (r - 44), s * (r - 44));
        for (let at = 110; at < r - 46; at += 10) {
          const long = at % 50 === 0 ? 1.6 : 0.7;
          line(p, c * at + s * long, s * at - c * long, c * at - s * long, s * at + c * long);
        }
      });
      bubbles.push((p) => void p.ellipse(c * (R + 17), -s * (R + 17), 3.6));
      const mark = String(index + 1);
      say(mark, c * (R + 17) - mark.length * 0.75, s * (R + 17) + 1.25, 2.5, '#e9e4dd', 0, 'mono');
      const flip = c < 0;
      const turn = Math.atan2(s, c) + (flip ? Math.PI : 0);
      const start = flip ? R + 26 + island.title.length * 1.5 : R + 26;
      say(
        island.title,
        c * start - s * (flip ? -1.4 : 1.4) * 1,
        s * start + c * (flip ? -1.4 : 1.4),
        2.4,
        '#d8d3cc',
        turn,
        'inter',
      );

      const stops = island.exhibits.map(({ slug }) => plan.get(`${island.slug}/${slug}`)!);
      for (const [px, py] of stops)
        plots.push((p) => {
          for (const [cx, cy] of [
            [px - 8, py - 18],
            [px + 84, py - 18],
            [px - 8, py + 52],
            [px + 84, py + 52],
          ] as const)
            cross(p, cx, cy, 2.2);
        });
      const through: Point[] = [[x + 22, y - 14], ...stops.map(([px, py]): Point => [px + 38, py - 22])];
      if (through.length > 2) ways.push((p) => appendRoute(p, through, 14));
      const hull = hullOf([[x, y] as Point, ...stops].flatMap(([px, py]) => boxOf(px - 8, py - 18, 92, 70)));
      for (const out of [16, 24, 30])
        contours.push((p) => appendRoute(p, [...grow(hull, out), grow(hull, out)[0]!], 22));
    }
    const all = (parts: readonly ((p: Pen) => void)[]) => (p: Pen) => parts.forEach((part) => part(p));
    pen(all(axes), INK, 1, 0.5, 1, 0.7);
    pen(all(bubbles), WHITE, 1.3, 0.9, 1.3, 1.4);
    pen(all(plots), INK, 1, 0.3, 1.6, 0.7);
    pen(all(ways), INK, 1, 0.38, 1.9, 0.35, { strokeDash: [2.4, 1.8] });
    pen(all(contours), INK, 1, 0.26, 1.5, 0.4);

    // ── Which way the light falls, on a dial: the shadows on this page are cast along its needle.
    const dial = layer(ink, 0, narrow ? 26 : wide / 2 + 26, narrow ? base - 26 : base - 2);
    this.#drawn.push({
      shape: shape(dial, {
        ...HAIR,
        path: path((p) => {
          p.ellipse(0, 0, 6);
          p.ellipse(0, 0, 0.5);
          for (let degree = 0; degree < 360; degree += 15) {
            const [c, s] = [Math.cos((degree * Math.PI) / 180), Math.sin((degree * Math.PI) / 180)];
            line(p, c * 6, s * 6, c * (degree % 90 === 0 ? 7.6 : 6.7), s * (degree % 90 === 0 ? 7.6 : 6.7));
          }
        }),
        stroke: INK,
        strokeWidth: 1,
        strokeOpacity: 0.7,
      }),
      from: 1.2,
      pace: 1,
    });
    this.#needle = new Group();
    dial.add(this.#needle);
    this.#lit = shape(this.#needle, {
      ...HAIR,
      path: path((p) => {
        line(p, -5.2, 0, 5.2, 0);
        p.moveTo(3.6, -0.9).lineTo(5.2, 0).lineTo(3.6, 0.9);
      }),
      stroke: GOLD,
      strokeWidth: 1.4,
    });
    this.#lit.renderOrder = 0;
    this.#light = say('light 65°', dial.position.x - 3.4, dial.position.y - 8.6, 1.15);

    // A bar to judge distances by: the page's own units.
    const bar = narrow ? ([-30, base - 30] as const) : ([left, base - 17] as const);
    pen(
      (p) => {
        line(p, bar[0], bar[1], bar[0] + 20, bar[1]);
        line(p, bar[0], bar[1] + 0.8, bar[0] + 20, bar[1] + 0.8);
        for (const at of [0, 5, 10, 20]) line(p, bar[0] + at, bar[1] - 0.6, bar[0] + at, bar[1] + 1.6);
        line(p, bar[0], bar[1] + 0.4, bar[0] + 5, bar[1] + 0.4);
        line(p, bar[0] + 10, bar[1] + 0.4, bar[0] + 20, bar[1] + 0.4);
      },
      INK,
      1,
      0.8,
      1.3,
      1,
    );
    for (const at of [0, 5, 10, 20]) say(String(at), bar[0] + at - 0.3, bar[1] - 1.2, 1.15);
    say('units', bar[0] + 22, bar[1] + 1, 1.15);
  }
  readonly #light: Text;
  #heading = -1;

  /** Draws the sheet on as far as `time` has come, keeps the grid under the reader, turns the dial to the light. */
  update(time: number, x: number, y: number, heading: number): void {
    this.#grid.position.set(Math.round(x / 100) * 100, Math.round(y / 100) * 100, 0);
    this.#marks.position.set(Math.round(x / 100) * 100, Math.round(y / 100) * 100, 0);
    if (time < 12)
      for (const { shape: one, from, pace } of this.#drawn)
        one.set({ strokeEnd: clamp(ease((time - from) * pace), 0.0001) });
    this.#needle.rotation.z = (heading * Math.PI) / 180;
    const whole = Math.round(heading);
    if (whole !== this.#heading) {
      this.#heading = whole;
      this.#light.text = `light ${whole}°`;
    }
  }

  dispose(): void {
    for (const text of this.#texts) text.dispose();
  }
}

/** A line through points with its corners rounded, added to a path being drawn. */
function appendRoute(pen: Pen, points: readonly Point[], radius: number): void {
  const { segments } = route(points, radius);
  for (let at = 0; at < segments.length; at += 6) {
    if (at === 0) pen.moveTo(segments[0]!, segments[1]!);
    pen.quadTo(segments[at + 2]!, segments[at + 3]!, segments[at + 4]!, segments[at + 5]!);
  }
}

const boxOf = (x: number, y: number, w: number, h: number): Point[] => [
  [x, y],
  [x + w, y],
  [x + w, y + h],
  [x, y + h],
];
/** The convex outline of some points, counter-clockwise. */
function hullOf(points: readonly Point[]): Point[] {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const turn = (o: Point, a: Point, b: Point): number => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (from: readonly Point[]): Point[] => {
    const kept: Point[] = [];
    for (const point of from) {
      while (kept.length >= 2 && turn(kept.at(-2)!, kept.at(-1)!, point) <= 0) kept.pop();
      kept.push(point);
    }
    kept.pop();
    return kept;
  };
  return [...half(sorted), ...half(sorted.toReversed())];
}
/** A convex outline moved outward from its middle. */
function grow(hull: readonly Point[], by: number): Point[] {
  const cx = hull.reduce((sum, [x]) => sum + x, 0) / hull.length;
  const cy = hull.reduce((sum, [, y]) => sum + y, 0) / hull.length;
  return hull.map(([x, y]) => {
    const away = Math.hypot(x - cx, y - cy) || 1;
    return [x + ((x - cx) / away) * by, y + ((y - cy) / away) * by];
  });
}
