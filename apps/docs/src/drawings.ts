import { path, type ShapePath } from '@pmndrs/glyph/shape';

type Pen = Parameters<Extract<Parameters<typeof path>[0], (pen: never) => unknown>>[0];

/** An elevation in three weights, standing on y = 0 with its left end at x = 0. */
export interface Elevation {
  readonly width: number;
  readonly bold: ShapePath;
  readonly fine: ShapePath;
  readonly gold: ShapePath;
}

const line = (pen: Pen, x0: number, y0: number, x1: number, y1: number): void =>
  void pen.moveTo(x0, -y0).lineTo(x1, -y1);
const box = (pen: Pen, x: number, y: number, w: number, h: number): void => void pen.rect(x, -y - h, w, h);
const poly = (pen: Pen, ...points: readonly (readonly [number, number])[]): void =>
  points.forEach(([x, y], index) => void (index === 0 ? pen.moveTo(x, -y) : pen.lineTo(x, -y)));
const arch = (pen: Pen, x: number, span: number, spring: number, foot = 0): void =>
  void pen
    .moveTo(x, -foot)
    .lineTo(x, -spring)
    .arcTo(span / 2, span / 2, 0, false, true, x + span, -spring)
    .lineTo(x + span, -foot);
const bow = (pen: Pen, x: number, y: number, rx: number, ry = rx): void =>
  void pen.moveTo(x - rx, -y).arcTo(rx, ry, 0, false, true, x + rx, -y);
const ring = (pen: Pen, x: number, y: number, r: number): void => void pen.ellipse(x, -y, r);
/** A dimension line with its two ticks. */
const span = (pen: Pen, x0: number, x1: number, y: number): void => {
  line(pen, x0, y, x1, y);
  line(pen, x0, y - 0.6, x0, y + 0.6);
  line(pen, x1, y - 0.6, x1, y + 0.6);
};
const range = (count: number): number[] => Array.from({ length: count }, (_, index) => index);
const draw = (
  width: number,
  bold: (pen: Pen) => void,
  fine: (pen: Pen) => void,
  gold: (pen: Pen) => void,
): Elevation => ({
  width,
  bold: path((pen) => {
    line(pen, 0, 0, width, 0);
    bold(pen);
  }),
  fine: path((pen) => void fine(pen)),
  gold: path((pen) => void gold(pen)),
});

/**
 * One family of building for each island. The number picks a member of it, so neighbours are related and never the same:
 * 0 is the landmark, the rest are its exhibits.
 */
export const BUILDINGS: Readonly<Record<string, (n: number) => Elevation>> = {
  arcade(n) {
    const bays = 3 + ((n * 2) % 5);
    const floors = 1 + (n % 3);
    const bay = 32 / bays;
    const rise = floors === 1 ? 8 : 4.4;
    const top = floors * (rise + bay / 2 + 1.4);
    return draw(
      34,
      (pen) => {
        for (const f of range(floors)) {
          const y = f * (rise + bay / 2 + 1.4);
          for (const i of range(bays)) arch(pen, 1 + i * bay + bay * 0.1, bay * 0.8, y + rise, y);
          line(pen, 0, y + rise + bay / 2 + 0.7, 34, y + rise + bay / 2 + 0.7);
        }
        line(pen, 0, top, 34, top);
      },
      (pen) => {
        for (const f of range(floors))
          for (const i of range(bays)) bow(pen, 1 + (i + 0.5) * bay, f * (rise + bay / 2 + 1.4) + rise, bay * 0.3);
      },
      (pen) => {
        span(pen, 1 + bay / 2, 1 + bay * (bays - 0.5), top + 2);
        for (const i of range(bays)) line(pen, 1 + (i + 0.5) * bay, top + 1.5, 1 + (i + 0.5) * bay, top + 2.5);
      },
    );
  },
  tower(n) {
    const wide = 9 + ((n * 5) % 4) * 3;
    const x = 17 - wide / 2;
    const floors = 5 + ((n * 3) % 5);
    return draw(
      34,
      (pen) => {
        box(pen, x, 0, wide, floors * 2.6 + 1.4);
        if (n % 2 === 1) box(pen, x + wide * 0.3, floors * 2.6 + 1.4, wide * 0.4, 2.6);
      },
      (pen) => {
        // Windows set as lines of words, ragged right.
        for (const f of range(floors)) {
          let at = x + 1;
          for (let word = 0; ; word += 1) {
            const long = 1.2 + (((f * 7 + word * 5 + n * 3) % 6) * wide) / 32;
            if (at + long > x + wide - 0.8) break;
            box(pen, at, 1.1 + (floors - 1 - f) * 2.6, long, 1.3);
            at += long + 0.6;
          }
        }
      },
      (pen) => {
        span(pen, x, x + wide, floors * 2.6 + 5.6);
        line(pen, x + wide + 2, 0, x + wide + 2, floors * 2.6 + 1.4);
        for (const f of range(floors + 1)) line(pen, x + wide + 1.6, f * 2.6, x + wide + 2.4, f * 2.6);
      },
    );
  },
  bridge(n) {
    const masts = n % 2 === 0 ? [9, 25] : [17];
    const high = 13 + (n % 3) * 2;
    return draw(
      34,
      (pen) => {
        line(pen, 0, 4, 34, 4);
        line(pen, 0, 4.9, 34, 4.9);
        for (const x of masts) box(pen, x - 0.6, 0, 1.2, high);
      },
      (pen) => {
        for (const x of masts)
          for (const i of range(6))
            for (const side of [-1, 1])
              line(pen, x, high - 0.6 - i * 0.9, x + side * (8.6 - i * 1.4) * (masts.length === 1 ? 1.9 : 0.93), 4.9);
        for (const i of range(4))
          pen
            .moveTo(1 + i * 2.6, -(0.7 + (i % 2) * 0.9))
            .quadTo(9 + i * 2.6, -(2 + (i % 2) * 0.7), 17 + i * 2.6, -(0.7 + (i % 2) * 0.9))
            .quadTo(23 + i * 2, 0.3, 29 + i * 1.6, -1);
      },
      (pen) => {
        if (masts.length === 2)
          pen
            .moveTo(0, -6)
            .quadTo(5, -7, 9, -high)
            .quadTo(17, 4 - high * 0.4, 25, -high)
            .quadTo(29, -7, 34, -6);
        else pen.moveTo(0, -5.4).quadTo(12, -7, 17, -high).quadTo(22, -7, 34, -5.4);
        for (const x of masts) ring(pen, x, high + 1.5, 0.8);
      },
    );
  },
  pointed(n) {
    const bays = 2 + (n % 4);
    const bay = 32 / bays;
    const spring = 5 + ((n * 2) % 3);
    const peak = spring + bay * 0.72;
    return draw(
      34,
      (pen) => {
        for (const i of range(bays)) {
          const [a, b] = [1 + i * bay + bay * 0.08, 1 + (i + 1) * bay - bay * 0.08];
          pen
            .moveTo(a, 0)
            .lineTo(a, -spring)
            .quadTo(a, -(spring + bay * 0.5), (a + b) / 2, -peak)
            .quadTo(b, -(spring + bay * 0.5), b, -spring)
            .lineTo(b, 0);
        }
      },
      (pen) => {
        line(pen, 0, peak + 1.2, 34, peak + 1.2);
        line(pen, 0, peak + 5.2, 34, peak + 5.2);
        for (const i of range(bays)) line(pen, 1 + (i + 0.5) * bay, 0, 1 + (i + 0.5) * bay, peak);
      },
      (pen) => {
        for (const i of range(8)) {
          const [x, y, r] = [3 + i * 4, peak + 3.2, 1.05];
          const d = r * Math.SQRT2;
          box(pen, x - r, y - r, r * 2, r * 2);
          pen
            .moveTo(x, -y - d)
            .lineTo(x + d, -y)
            .lineTo(x, -y + d)
            .lineTo(x - d, -y)
            .close();
        }
      },
    );
  },
  stair(n) {
    const steps = 6 + ((n * 3) % 6);
    const [run, rise] = [22 / steps, 13 / steps];
    const flip = (x: number): number => (n % 2 === 0 ? x : 34 - x);
    return draw(
      34,
      (pen) => {
        poly(
          pen,
          [flip(3), 0],
          ...range(steps).flatMap((i): [number, number][] => [
            [flip(3 + i * run), (i + 1) * rise],
            [flip(3 + (i + 1) * run), (i + 1) * rise],
          ]),
          [flip(25), 0],
        );
      },
      (pen) => {
        for (const i of range(steps))
          line(pen, flip(3 + (i + 0.5) * run), (i + 1) * rise, flip(3 + (i + 0.5) * run), (i + 1) * rise + 4);
        line(pen, flip(3 + run / 2), rise + 4, flip(25 - run / 2), 17);
      },
      (pen) => {
        // The caret, as tall as the climb.
        line(pen, flip(29), 1, flip(29), 16);
        line(pen, flip(27.8), 16.6, flip(29), 16);
        line(pen, flip(30.2), 16.6, flip(29), 16);
        line(pen, flip(27.8), 0.4, flip(29), 1);
        line(pen, flip(30.2), 0.4, flip(29), 1);
      },
    );
  },
  dome(n) {
    const r = 7.5 + (n % 3) * 1.4;
    const drum = 3 + ((n * 2) % 4);
    return draw(
      34,
      (pen) => {
        bow(pen, 17, drum, r);
        box(pen, 17 - r - 1, 0, r * 2 + 2, drum);
        box(pen, 15.8, drum + r, 2.4, 1.8);
        bow(pen, 17, drum + r + 1.8, 1.2);
      },
      (pen) => {
        for (const k of [0.32, 0.64, 0.87]) bow(pen, 17, drum, r * k, r);
        for (const i of range(9)) line(pen, 17 - r + (i * r) / 4, 0, 17 - r + (i * r) / 4, drum);
      },
      (pen) => {
        // The circle and tangents it is struck from.
        ring(pen, 17, drum, r);
        line(pen, 1, drum + r, 33, drum + r);
        for (const x of [17 - r, 17, 17 + r]) box(pen, x - 0.3, drum + r - 0.3, 0.6, 0.6);
        for (const x of [17 - r, 17 + r]) line(pen, x, drum, x, drum + r);
      },
    );
  },
  lighthouse(n) {
    const high = 13 + (n % 3) * 2;
    const x = n % 2 === 0 ? 9 : 25;
    const way = n % 2 === 0 ? 1 : -1;
    return draw(
      34,
      (pen) => {
        poly(pen, [x - 3, 0], [x - 1.8, high], [x + 1.8, high], [x + 3, 0]);
        box(pen, x - 2.6, high, 5.2, 0.6);
        box(pen, x - 1.3, high + 0.6, 2.6, 2.4);
        bow(pen, x, high + 3, 1.6);
      },
      (pen) => {
        for (const i of range(4)) {
          const y = ((i + 1) * high) / 5;
          line(pen, x - 3 + (y / high) * 1.2, y, x + 3 - (y / high) * 1.2, y);
        }
        for (const i of range(4)) line(pen, x + way * (6 + i * 3), 0.8 + i * 0.7, x + way * (20 - i), 0.8 + i * 0.7);
      },
      (pen) => {
        for (const i of range(5))
          line(pen, x + way * 2.4, high + 1.8 + (i - 2) * 0.16, x + way * 23, high + 1.8 + (i - 2) * 2.4);
      },
    );
  },
  scaffold(n) {
    const [bays, floors] = [4 + (n % 3), 3 + ((n * 2) % 3)];
    const [w, h] = [30 / bays, 16 / floors];
    return draw(
      34,
      (pen) => {
        for (const i of range(bays + 1)) line(pen, 2 + i * w, 0, 2 + i * w, floors * h + (i % 2));
        for (const f of range(floors)) line(pen, 1, (f + 1) * h, 33, (f + 1) * h);
      },
      (pen) => {
        for (const f of range(floors))
          for (const i of range(bays))
            if ((f + i + n) % 2 === 0) poly(pen, [2 + i * w, f * h], [2 + (i + 1) * w, (f + 1) * h]);
        for (const f of range(floors)) line(pen, 1, (f + 1) * h + 1, 33, (f + 1) * h + 1);
      },
      (pen) => {
        // One crate for every text that shares the draw.
        for (const f of range(floors))
          for (const i of range(bays))
            if ((f * 3 + i * 2 + n) % 3 !== 0)
              box(pen, 2 + (i + 0.3) * w, (f + 0) * h + (f === 0 ? 0 : 0.1), w * 0.4, h * 0.36);
      },
    );
  },
  truss(n) {
    const panels = 5 + (n % 4);
    const w = 32 / panels;
    const deep = 5 + ((n * 2) % 3);
    return draw(
      34,
      (pen) => {
        line(pen, 0, 4, 34, 4);
        line(pen, 1 + w / 2, 4 + deep, 33 - w / 2, 4 + deep);
        poly(pen, ...range(panels * 2 + 1).map((i): [number, number] => [1 + (i * w) / 2, i % 2 === 0 ? 4 : 4 + deep]));
        for (const x of [1, 33]) poly(pen, [x - 0.9, 0], [x, 4], [x + 0.9, 0]);
      },
      (pen) => {
        line(pen, 0, 3.4, 34, 3.4);
        for (const i of range(panels)) line(pen, 1 + (i + 0.5) * w, 4, 1 + (i + 0.5) * w, 4 + deep);
      },
      (pen) => {
        pen.moveTo(0, -4.6).quadTo(17, -(9 + deep * 2.2), 34, -4.6);
        for (const i of range(panels * 2 + 1)) ring(pen, 1 + (i * w) / 2, i % 2 === 0 ? 4 : 4 + deep, 0.34);
      },
    );
  },
  factory(n) {
    const bays = 3 + (n % 3);
    const w = 24 / bays;
    return draw(
      34,
      (pen) => {
        poly(
          pen,
          [1, 0],
          [1, 7],
          ...range(bays).flatMap((i): [number, number][] => [
            [1 + i * w, 11],
            [1 + (i + 1) * w, 7],
          ]),
          [25, 0],
        );
        poly(pen, [27.4, 0], [28, 17], [30, 17], [30.6, 0]);
      },
      (pen) => {
        for (const i of range(bays))
          for (const k of [0.3, 0.6]) line(pen, 1 + (i + k) * w, 7, 1 + (i + k) * w, 11 - k * 4);
        for (const i of range(bays * 2)) box(pen, 1.6 + (i * w) / 2, 2, w / 2 - 1, 2.8);
      },
      (pen) => {
        // Smoke, drawn as the curves a letter is made of.
        let [x, y] = [29, 17.6];
        for (const i of range(3 + (n % 2))) {
          pen.moveTo(x, -y).cubicTo(x + 3, -y - 1, x + 1, -y - 3, x - 2 - i, -y - 2.4);
          [x, y] = [x - 2 - i, y + 1.6];
        }
      },
    );
  },
  gate(n) {
    const wide = 12 + (n % 3) * 4;
    const [a, b] = [17 - wide / 2, 17 + wide / 2];
    const high = 11 + (n % 2) * 3;
    return draw(
      34,
      (pen) => {
        for (const x of [a - 2.4, b]) box(pen, x, 0, 2.4, high);
        poly(pen, [a - 5, high + 2.4], [a - 4.4, high], [b + 4.4, high], [b + 5, high + 2.4]);
        pen.close();
        line(pen, a - 2.4, high - 3, b + 2.4, high - 3);
      },
      (pen) => {
        for (const i of range(4)) {
          const inset = (i + 1) * (wide / 11);
          poly(
            pen,
            [a + inset, 0],
            [a + inset, high - 3 - inset * 0.8],
            [b - inset, high - 3 - inset * 0.8],
            [b - inset, 0],
          );
        }
      },
      (pen) => {
        // Every road leads through it.
        for (const i of range(7)) line(pen, 17, (high - 3) * 0.4, 5 + i * 4, 0);
        ring(pen, 17, (high - 3) * 0.4, 1);
      },
    );
  },
  observatory(n) {
    const tilt = 0.5 + (n % 5) * 0.16;
    const [cx, cy, r] = [15, 7, 6.6];
    const [dx, dy] = [Math.cos(tilt), Math.sin(tilt)];
    return draw(
      34,
      (pen) => {
        box(pen, cx - r - 0.8, 0, r * 2 + 1.6, cy);
        bow(pen, cx, cy, r);
        for (const side of [-0.8, 0.8])
          line(
            pen,
            cx + dx * 2 - dy * side,
            cy + 1 + dy * 2 + dx * side,
            cx + dx * 13 - dy * side,
            cy + 1 + dy * 13 + dx * side,
          );
        line(
          pen,
          cx + dx * 13 + dy * 1.1,
          cy + 1 + dy * 13 - dx * 1.1,
          cx + dx * 13 - dy * 1.1,
          cy + 1 + dy * 13 + dx * 1.1,
        );
      },
      (pen) => {
        for (const i of range(6)) line(pen, cx - r + i * 2.6, 0, cx - r + i * 2.6, cy);
        for (const k of [0.4, 0.75]) bow(pen, cx, cy, r * k, r);
      },
      (pen) => {
        // What it looks at.
        for (const i of range(9)) {
          const [x, y, d] = [4 + ((i * 11 + n * 7) % 28), 15.5 + ((i * 5 + n * 3) % 7), 0.35 + (i % 3) * 0.2];
          line(pen, x - d, y, x + d, y);
          line(pen, x, y - d, x, y + d);
        }
      },
    );
  },
  ruin(n) {
    const stop = 0.3 + (n % 4) * 0.12;
    return draw(
      34,
      (pen) => {
        for (const [i, x] of [2, 10, 24].entries()) {
          const top = 12 - ((i * 5 + n * 3) % 6);
          poly(pen, [x, 0], [x, top], [x + 0.9, top - 1.1], [x + 1.7, top + 0.4], [x + 2.6, top - 0.7], [x + 2.6, 0]);
        }
        const end = Math.PI * (1 - stop);
        pen.moveTo(12.6, -9).arcTo(5.7, 5.7, 0, false, true, 18.3 + Math.cos(end) * 5.7, -(9 + Math.sin(end) * 5.7));
      },
      (pen) => {
        for (const i of range(5))
          poly(
            pen,
            [14 + i * 1.9, 0],
            [14.4 + i * 1.9, 0.8 + ((i * 3 + n) % 3) * 0.4],
            [15.5 + i * 1.9, 0.5],
            [15.6 + i * 1.9, 0],
          );
      },
      (pen) => {
        // What was meant to stand here.
        for (const i of range(9)) {
          const [from, to] = [Math.PI * (1 - i / 9), Math.PI * (1 - (i + 0.5) / 9)];
          pen
            .moveTo(18.3 + Math.cos(from) * 5.7, -(9 + Math.sin(from) * 5.7))
            .lineTo(18.3 + Math.cos(to) * 5.7, -(9 + Math.sin(to) * 5.7));
        }
        for (const i of range(6)) line(pen, 24, 9 - i * 1.5, 24, 8.2 - i * 1.5);
      },
    );
  },
};
