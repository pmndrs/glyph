import { path } from '@pmndrs/glyph/shape';
import type { Shape } from '@pmndrs/glyph/three/shape';
import type { Object3D } from 'three/webgpu';

import { phoneLink } from './agent/session.js';
import { SITE_SUMMARY } from './home.js';

import { ISLANDS } from './islands/index.js';
import { clamp, ease, faces, handle, layer, route, shape, WHITE } from './lib.js';
import { qr } from './qr.js';
import { STAGE_WHITE } from './palette.js';

type Pen = Parameters<Extract<Parameters<typeof path>[0], (pen: never) => unknown>>[0];
type Text = ReturnType<typeof handle.createText>;
type Point = readonly [number, number];

/** The pens a sheet is drawn with: all hairlines, so a line is as fine from the title as from a doorstep. */
const HAIR = { fill: null, strokeUnits: 'pixel', strokeJoin: 'round', strokeCap: 'butt' } as const;
const INK = '#bfc4c9';
const LABEL = '#a9a49d';
const PAIRING = { x: 27, y: -25, size: 26 };
const QUIET_ZONE = 4;

const line = (pen: Pen, x0: number, y0: number, x1: number, y1: number): void =>
  void pen.moveTo(x0, -y0).lineTo(x1, -y1);
const cross = (pen: Pen, x: number, y: number, arm: number): void => {
  line(pen, x - arm, y, x + arm, y);
  line(pen, x, y - arm, x, y + arm);
};
/** The survey grid and routes that link the cover to the sections across the sheet. */
export class Sheet {
  /** Where the title's letters stand, and how big. */
  static readonly SIZE = 21;
  static readonly RING = 78;

  readonly #grid: Shape;
  readonly #marks: Shape;
  readonly #drawn: { readonly shape: Shape; readonly from: number; readonly pace: number }[] = [];
  readonly #texts: Text[] = [];
  #pairing: { readonly mark: Object3D; readonly label: Text } | undefined;

  constructor(
    private readonly ink: Object3D,
    private readonly texts: Object3D,
    plan: ReadonlyMap<string, Point>,
    coverLeft: number,
  ) {
    // The survey grid goes with the reader: a line every hundred units, a cross every twenty.
    const field = layer(this.ink, -1);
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
      strokeOpacity: 0.15,
    });

    const flat = layer(this.ink, 0);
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
    ): Text => {
      const made = handle.createText({
        font: faces[font],
        text,
        layout: { wrap: 'none' },
        style: { color, fontSize: size, lineHeight: 1 },
      });
      made.position.set(x, y, 0);
      made.rotation.z = turn;
      this.texts.add(made);
      this.#texts.push(made);
      return made;
    };

    say(SITE_SUMMARY, coverLeft + 9, -15.5, 2.3, STAGE_WHITE, 0, 'inter');

    const R = Sheet.RING;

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
    pen(all(axes), INK, 1, 0.36, 1, 0.7);
    pen(all(bubbles), WHITE, 1.1, 0.53, 1.3, 1.4);
    pen(all(plots), INK, 1, 0.17, 1.6, 0.7);
    pen(all(ways), INK, 1, 0.38, 1.9, 0.35, { strokeDash: [2.4, 1.8] });
    pen(all(contours), INK, 1, 0.15, 1.5, 0.4);
  }

  showPairing(show: boolean): void {
    if (this.#pairing === undefined && show) {
      const { x, y, size } = PAIRING;
      const code = qr(phoneLink);
      const unit = size / (code.size + 2 * QUIET_ZONE);
      const mark = layer(this.ink, 1, x, y);
      mark.name = 'Phone pairing QR';
      shape(mark, {
        path: path((pen) => pen.rect(0, 0, size, size)),
        fill: '#b3ada4',
        material: undefined,
      });
      shape(mark, {
        path: path((pen) => {
          for (const [y, row] of code.rows.entries()) {
            for (const [x, dark] of row.entries()) {
              if (dark) pen.rect((x + QUIET_ZONE) * unit, (y + QUIET_ZONE) * unit, unit, unit);
            }
          }
        }),
        fill: '#151515',
        material: undefined,
      });
      const label = handle.createText({
        font: faces.inter,
        text: 'Connect from your phone',
        constraints: { anchor: { x: 'center' } },
        style: { color: STAGE_WHITE, fontSize: 1.75 },
      });
      label.position.set(x + size / 2, y - size - 1.5, 0);
      this.texts.add(label);
      this.#texts.push(label);
      this.#pairing = { mark, label };
    }
    if (this.#pairing !== undefined) this.#pairing.mark.visible = this.#pairing.label.visible = show;
  }

  pairingAt(at: { readonly x: number; readonly y: number } | undefined): boolean {
    const { x, y, size } = PAIRING;
    return (
      this.#pairing?.mark.visible === true &&
      at !== undefined &&
      at.x >= x &&
      at.x <= x + size &&
      at.y <= y &&
      at.y >= y - size
    );
  }

  /** Draws the routes on as far as time has come and keeps the grid under the reader. */
  update(time: number, x: number, y: number): void {
    this.#grid.position.set(Math.round(x / 100) * 100, Math.round(y / 100) * 100, 0);
    this.#marks.position.set(Math.round(x / 100) * 100, Math.round(y / 100) * 100, 0);
    if (time < 12)
      for (const { shape: one, from, pace } of this.#drawn)
        one.set({ strokeEnd: clamp(ease((time - from) * pace), 0.0001) });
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
