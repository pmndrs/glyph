import { path, type ShapePath } from '@pmndrs/glyph/shape';
import type { Shape } from '@pmndrs/glyph/three/shape';
import { Group, Vector3, type Object3D, type Ray } from 'three/webgpu';

import type { Elevation } from './drawings.js';
import { Easel } from './easel.js';
import { card } from './materials.js';
import { ISLANDS, STOPS } from './islands/index.js';
import { clamp, ease, faces, GOLD, handle, layer, shape, SILVER, Spring, takeDown, WHITE, Word } from './lib.js';
import { FULL, motion } from './motion.js';
import { drawingFor } from './specimens.js';
import { specimenPaper } from './sheet.js';
import { Stage } from './stage.js';
import { boardOf, Edited, focused, places, sourceOf, view, type Param } from './world.js';

/** The three trees everything hangs from: shapes, type on the page, type standing off it. */
export interface Roots {
  readonly ink: Object3D;
  readonly texts: Object3D;
  readonly raised: Object3D;
}

/** The order the parts of a place are painted in, far to near. */
export const SHADOW_STUDY = 'ink/cast-shadow';
const SPECIMEN_ACCENTS = new Map<string, string>([
  [SHADOW_STUDY, '#ffc043'],
  ['type/tracking', '#2bdcf6'],
  ['type/ligatures', '#d855f9'],
  ['paragraph/measure', '#00f7a3'],
  ['ink/msdf', '#ff4980'],
]);

const ORDER = { print: 0, clear: 0.5, back: 1, elevation: 2, title: 3, front: 4, demo: 5, code: 6 } as const;
const PITCH = 118;
const FIRST = 205 * Math.max(1, ISLANDS.length / 14);

/**
 * Where everything lies. The title is the middle of a radial plan: each island has a sector of it, its landmark at the
 * inner end and its exhibits in rows outward, as many abreast as the sector has room for.
 */
export const PLAN: ReadonlyMap<string, readonly [number, number]> = new Map(
  ISLANDS.flatMap((island, index): [string, readonly [number, number]][] => {
    const heading = Math.PI * 0.86 - (index / ISLANDS.length) * Math.PI * 2;
    const at = (r: number, turn: number): readonly [number, number] => [
      Math.cos(heading + turn) * r - 22,
      Math.sin(heading + turn) * r - 18,
    ];
    const rows: (readonly [number, number])[] = [];
    for (let r = FIRST + 128; rows.length < island.exhibits.length; r += PITCH) {
      const room = Math.max(1, Math.floor((Math.PI * 2 * r) / ISLANDS.length / PITCH));
      const count = Math.min(room, island.exhibits.length - rows.length);
      for (let k = 0; k < count; k += 1) rows.push(at(r, ((count - 1) / 2 - k) * (PITCH / r)));
    }
    return [
      [island.slug, at(FIRST, 0)],
      ...island.exhibits.map(({ slug }, k): [string, readonly [number, number]] => [
        `${island.slug}/${slug}`,
        rows[k]!,
      ]),
    ];
  }),
);
/** The radius that holds the whole plan. */
export const EDGE = Math.max(...[...PLAN.values()].map(([x, y]) => Math.hypot(x, y))) + 60;

/**
 * Where the parts of an exhibit stand, from the corner its name starts at: the demo in the middle and nearest, the code
 * to its right, the drawing behind the demo, a placard in front of each. A phone stacks them instead.
 */
const SET = {
  wide: { demo: [5, 7], scale: 1.6, code: [33, 26], room: [60, 25], building: 2, card: [5, -7], name: 0 },
  narrow: { demo: [5, 6], scale: 1.45, code: [1.5, -22], room: [51, 9], building: 5, card: [5, -10], name: 3 },
} as const;
/** The demo's own page: what its code calls 14 by 9, with room over it. */
const STAGE = { width: 14, height: 9, top: 10.2 } as const;
/** The frames a new demo is got ready in. */
const WARM = 6;
/** How far a placard leans back from lying flat. */
const LEAN = 0.72;
const HAIR = { fill: null, strokeUnits: 'pixel', strokeJoin: 'round', strokeCap: 'butt' } as const;

const drawn = new Map<string, Elevation>();
function buildingFor(id: string): Elevation {
  let made = drawn.get(id);
  if (made === undefined) {
    const [island, exhibit] = id.split('/');
    const { drawing, exhibits } = ISLANDS.find(({ slug }) => slug === island)!;
    made = drawingFor(id, drawing, exhibit === undefined ? 0 : exhibits.findIndex(({ slug }) => slug === exhibit) + 1);
    drawn.set(id, made);
  }
  return made;
}

/** The seconds a building takes to go from a flat drawing to a standing volume, and back. */
const RISE = 2.1;
const FALL = 1.2;
/** How far a part of the change has come, when it runs from one point of the whole to another. */
const part = (whole: number, from: number, to: number): number => clamp((whole - from) / (to - from));
const smooth = (t: number): number => t * t * (3 - 2 * t);
/** Goes a little past where it stops, as something hinged and heavy does. */
const swing = (t: number): number => 1 + 2.2 * (t - 1) ** 3 + 1.2 * (t - 1) ** 2;

/** The heights at which a drawing has corners, each with where they are: what an edge going back is drawn from. */
function cornersOf(given: ShapePath): Map<number, number[]> {
  const levels = new Map<number, Set<number>>();
  const put = (x: number, y: number): void => {
    const level = Math.round(-y * 4) / 4;
    levels.set(level, (levels.get(level) ?? new Set()).add(Math.round(x * 4) / 4));
  };
  const { segments } = given;
  for (let at = 0; at < segments.length; at += 6) {
    const [x0, y0, cx, cy, x, y] = segments.subarray(at, at + 6);
    // Only straight runs end in corners; a curve is drawn round without one.
    if (Math.abs((x! - x0!) * (cy! - y0!) - (y! - y0!) * (cx! - x0!)) > 0.01) continue;
    put(x0!, y0!);
    put(x!, y!);
  }
  const most = [...levels].sort((a, b) => b[1].size - a[1].size).slice(0, 7);
  return new Map(most.map(([y, xs]) => [y, [...xs].sort((a, b) => a - b)]));
}

/** Films that are not whole at the usual moment. */
const WHOLE: Readonly<Record<string, number>> = { 'motion/flap': 1.4, 'errors/phase': 1.5, 'project/install': 3.6 };

/**
 * One place on the page: an island's landmark, or an exhibit. Its elevation is drawn flat and folds up in three leaves,
 * its name stands at a right angle to that, and an exhibit's demo and code stand between them once someone is there.
 * Its origin is the corner where the two walls meet the page nearest the viewer.
 */
export class Place {
  title!: Word;
  width = 0;
  depth = 0;
  readonly open = new Spring(0, 22, 9.4);
  readonly at: readonly [number, number];
  readonly #roots: Group[];
  /** What is still to be made of it: a step at a time, so no frame waits for a whole place. */
  readonly #making: Generator<void>;
  /** Whether all that is seen from afar has been made. */
  ready = false;
  #furnishing: Generator<void> | undefined;
  #furnished = false;
  /**
   * Frames left in which a new demo is got ready where nobody sees it: set and shaped in the first, then its shapes and
   * after them its type drawn in view but too small to see. Each is dear once, and together they would hold a frame up.
   */
  #warm = 0;
  /** The groups that hold the demo and the code, and whether they are out of the scene until somebody comes. */
  #parts: { readonly part: Object3D; readonly parent: Object3D; readonly type: boolean }[] = [];
  #away = false;
  #idle = 0;
  /** Everything that folds up off the page together, and what then moves back through it to give it depth. */
  #hinge!: Group;
  #front!: Shape;
  #inner!: Shape;
  #back!: Shape;
  readonly #edges: Shape[] = [];
  #gold!: Shape;
  readonly #prints: Shape[] = [];
  #deep = 0;
  readonly #texts: ReturnType<typeof handle.createText>[] = [];
  readonly #plot: Shape[] = [];
  readonly #set: (typeof SET)[keyof typeof SET];
  #dim = -1;
  /** The moment its demo is held at, while the page holds still. */
  #held: number | undefined;
  /** Seconds since the reader set out for here: what stands up, in turn, is timed from it. */
  #since = 0;
  readonly #cards: Group[] = [];
  readonly #lean = new Spring(0, 60, 11);
  #clear0: Shape | undefined;
  readonly #tilt = new Spring(0, 40, 8.6);
  #easel: Easel | undefined;
  #stage: { readonly stage: Stage; readonly hinges: readonly Group[] } | undefined;
  #rev = -1;
  #seen = -1;
  /** 0 is a drawing on the page, 1 a volume standing on it. */
  #risen = 0;
  #lit = false;
  #age = 0;
  hover = false;

  constructor(
    readonly id: string,
    roots: Roots,
    readonly narrow: boolean,
  ) {
    this.at = PLAN.get(id)!;
    this.#set = SET[narrow ? 'narrow' : 'wide'];
    this.#roots = [roots.ink, roots.texts, roots.raised].map((parent) => {
      const group = new Group();
      group.position.set(this.at[0], this.at[1], 0);
      parent.add(group);
      return group;
    });
    this.#making = this.#make();
  }

  /** Makes the next piece of it. Says whether there was one. */
  build(): boolean {
    if (this.ready) return false;
    this.ready = this.#making.next().done === true;
    return true;
  }

  *#make(): Generator<void> {
    const { id, narrow } = this;
    const stop = STOPS.get(id);
    const island = ISLANDS.find(({ slug }) => slug === id.split('/')[0])!;
    const [ink, texts, raised] = this.#roots as [Group, Group, Group];

    const landmark = stop === undefined;
    const tall = landmark ? 11 : id === SHADOW_STUDY ? 5.1 : 7.6;
    this.title = new Word(stop?.exhibit.title ?? island.title, {
      font: 'black',
      size: tall,
      face: SPECIMEN_ACCENTS.get(id) ?? (landmark ? GOLD : SILVER),
      lift: 'turn',
      ...(id !== SHADOW_STUDY && { depth: landmark ? 1.6 : 1 }),
      delay: 0.045,
      // An exhibit is looked down on, so its name leans back to be read from there.
      ...(landmark ? {} : { angle: 0.9 }),
    });
    const fit = Math.min(1, 36 / this.title.width) * (narrow && !landmark ? 0.6 : 1);
    this.title.scale.setScalar(fit);
    this.title.rotation.z = Math.PI / 2;
    this.title.position.x = landmark ? 0 : this.#set.name;
    layer(ink, ORDER.title).add(this.title);
    this.title.traverse((object) => void (object.renderOrder = ORDER.title));
    this.depth = narrow && !landmark ? 66 : Math.max(this.title.width * fit, 28) + 9;
    yield;

    const drawing = buildingFor(id);
    const scale = landmark ? 1.5 : narrow ? 1.02 : 0.78;
    const from = landmark ? 5 : this.#set.building;
    this.width = landmark || narrow ? from + drawing.width * scale : 80;
    const hinged = (order: number, y: number): Group => {
      const group = layer(ink, order, from, y);
      group.scale.setScalar(scale);
      return group;
    };
    const back = landmark || narrow ? this.depth : 24;
    const print = hinged(ORDER.print, back);
    const line = { fill: null, strokeJoin: 'round', strokeCap: 'butt', strokeEnd: 0.0001 } as const;
    // What it folds up from stays on the page.
    for (const given of [drawing.bold, drawing.fine])
      this.#prints.push(
        shape(print, {
          ...line,
          path: given,
          stroke: SILVER,
          strokeUnits: 'pixel',
          strokeWidth: 1,
          strokeOpacity: 0.32,
        }),
      );
    yield;
    // The leaf is one plane while it folds. Then its far side travels back, drawing the edges behind it as it goes.
    this.#deep = landmark ? 11 : 8;
    this.#hinge = hinged(ORDER.elevation, back);
    const on = (order: number): Group => layer(this.#hinge, order);
    const cast = (made: Shape): Shape => {
      made.castShadow = true;
      return made;
    };
    this.#back = cast(shape(on(ORDER.back), { ...line, path: drawing.bold, stroke: SILVER, strokeWidth: 0.09 }));
    this.#inner = cast(shape(on(ORDER.back), { ...line, path: drawing.fine, stroke: SILVER, strokeWidth: 0.06 }));
    const edges = on(ORDER.elevation);
    yield;
    for (const [y, xs] of cornersOf(drawing.bold)) {
      const level = layer(edges, ORDER.elevation, 0, y);
      level.rotation.x = -Math.PI / 2;
      this.#edges.push(
        cast(
          shape(level, {
            ...line,
            path: path((pen) => xs.forEach((x) => pen.moveTo(x, 0).lineTo(x, -this.#deep))),
            stroke: SILVER,
            strokeWidth: 0.07,
          }),
        ),
      );
    }
    this.#front = cast(shape(on(ORDER.elevation), { ...line, path: drawing.bold, stroke: WHITE, strokeWidth: 0.17 }));
    this.#gold = cast(shape(on(ORDER.front), { ...line, path: drawing.gold, stroke: GOLD, strokeWidth: 0.1 }));
    yield;

    const set = (
      parent: Object3D,
      text: string,
      x: number,
      y: number,
      size: number,
      color: string,
      wide?: number,
      font: 'inter' | 'mono' = 'inter',
    ): ReturnType<typeof handle.createText> => {
      const made = handle.createText({
        font: faces[font],
        text,
        ...(wide === undefined
          ? { layout: { wrap: 'none' as const } }
          : { constraints: { width: { mode: 'exact' as const, size: wide } } }),
        style: { color, fontSize: size, lineHeight: 1.36 },
      });
      made.position.set(x, y, 0);
      parent.add(made);
      this.#texts.push(made);
      return made;
    };
    const flat = layer(ink, ORDER.print);
    const draw = (given: (pen: Pen) => void, stroke: string, opacity: number, more = {}): void =>
      void this.#plot.push(
        shape(flat, {
          ...HAIR,
          path: path(given),
          stroke,
          strokeWidth: 1,
          strokeOpacity: opacity,
          strokeEnd: 0.0001,
          ...more,
        }),
      );
    // A placard leans in front of each standing part, to be read from where the reader is.
    const card = (
      at: readonly [number, number],
      lines: readonly (readonly [string, number, string])[],
      wide = narrow ? 23 : 24,
    ): number => {
      const leaning = new Group();
      leaning.position.set(at[0], at[1], 0);
      leaning.rotation.x = LEAN;
      raised.add(leaning);
      this.#cards.push(leaning);
      let tall = 0;
      const made = lines.map(([text, size, color]) => {
        const one = set(leaning, text, 0, 0, size, color, wide);
        const high = one.measure().height;
        tall += high + size * 0.5;
        return [one, high + size * 0.5] as const;
      });
      let y = tall;
      for (const [one, high] of made) {
        one.position.y = y;
        y -= high;
      }
      return tall;
    };
    if (landmark) {
      card([5, -9], [[island.about, narrow ? 1.4 : 1.55, '#e9e4dd']], narrow ? 30 : 40);
      draw((pen) => ruled(pen, 5, -9, narrow ? 35 : 45, -9), SILVER, 0.62);
      return;
    }
    const { exhibit, number } = stop;
    const layout = this.#set;
    if (id === SHADOW_STUDY) {
      specimenPaper(
        ink,
        path((pen) => pen.rect(4, -32, 25.5, 27)),
      );
      shape(layer(ink, 0), {
        path: path((pen) => pen.moveTo(4, -5).lineTo(29.5, -5)),
        fill: null,
        stroke: '#ffc043',
        strokeUnits: 'pixel',
        strokeWidth: 2,
      });
      card(layout.card, [
        ['Cast shadow', narrow ? 1.75 : 1.95, '#ffc043'],
        ['Drag the height in the code to move the shadow.', narrow ? 1.25 : 1.4, '#fef8f4'],
      ]);
      draw(
        (pen) => ruled(pen, layout.card[0], layout.card[1], layout.card[0] + (narrow ? 23 : 24), layout.card[1]),
        SILVER,
        0.4,
      );
      return;
    }
    card(layout.card, [
      [exhibit.summary, narrow ? 1.25 : 1.4, '#fef8f4'],
      [exhibit.use, narrow ? 0.95 : 1.05, '#bdb7af'],
      [exhibit.note, narrow ? 0.95 : 1, '#f0c96f'],
    ]);
    yield;

    // The plot as a plan: what stands here, where it meets the page and how much room it takes, each figure measured.
    const [dx, dy] = layout.demo;
    const demoWide = STAGE.width * layout.scale;
    const long = this.title.width * fit;
    const front = layout.card[1] - 5;
    const spans: (readonly [number, number])[] = narrow
      ? [[dx, dx + demoWide]]
      : [
          [0, dx],
          [dx, dx + demoWide],
        ];
    draw(
      (pen) => {
        // Where each plane stands on the page.
        ruled(pen, dx - 1.8, dy, dx + demoWide + 1.8, dy);
        ruled(pen, layout.card[0], layout.card[1], layout.card[0] + (narrow ? 23 : 24), layout.card[1]);
        for (const [x0, x1] of spans) measured(pen, x0, front, x1, front);
        if (!narrow) measured(pen, -5, 0, -5, long);
        // The name is a wall: cut through, a wall is drawn hatched.
        const wall = layout.name;
        pen.rect(wall - 1.1, -long, 1.1, long);
        for (let at = 0; at < long - 1; at += 1.1) ruled(pen, wall - 1.1, at, wall, at + 1.1);
      },
      SILVER,
      0.62,
    );
    draw(
      (pen) => {
        for (const x of new Set(spans.flat())) ruled(pen, x, front - 1.5, x, x === 0 ? 0 : dy);
      },
      SILVER,
      0.3,
      { strokeDash: [0.6, 0.6] },
    );
    yield;
    const figure = (value: number, x: number, y: number, turn = 0): void =>
      void (set(texts, value.toFixed(1), x, y, 0.9, '#a9a49d', undefined, 'mono').rotation.z = turn);
    for (const [x0, x1] of spans) figure(x1 - x0, (x0 + x1) / 2 - 1.1, front - 0.6);
    if (!narrow) figure(long, -6.2, long / 2 - 1.2, Math.PI / 2);
    set(texts, `${number}  /${id}`, narrow ? dx : 0, front - 3, 1.15, '#d8d3cc', undefined, 'mono');
  }

  /** Makes the next part that someone standing here needs. Says whether there was one. */
  furnish(): boolean {
    if (this.build()) return true;
    if (this.#furnished || !STOPS.has(this.id)) return false;
    this.#furnishing ??= this.#furnish();
    this.#furnished = this.#furnishing.next().done === true;
    return true;
  }
  /** Whether its demo and code are made, or it has none. */
  get furnished(): boolean {
    return this.#furnished || !STOPS.has(this.id);
  }

  *#furnish(): Generator<void> {
    const [ink, , raised] = this.#roots as [Group, Group, Group];
    {
      const easel = (this.#easel = new Easel(this.#set.room[0], this.#set.room[1]));
      // The page under the code is kept clear: a piece of the same card lies over every line that would run through it.
      this.#clear0 = shape(layer(ink, ORDER.clear), {
        path: path((pen) => pen.rect(0, 0, 1, 1)),
        fill: '#454443',
        material: card,
      });
      this.#clear0.receiveShadow = true;
      layer(ink, ORDER.code).add(easel.board);
      raised.add(easel.text);
      yield;
      this.#print();
      yield;
      while (easel.make(2)) yield;
    }
    const hinges: Group[] = [];
    const tree = (parent: Object3D): Group => {
      const hinge = layer(parent, ORDER.demo, ...this.#set.demo);
      hinge.scale.setScalar(this.#set.scale);
      const inner = new Group();
      inner.position.y = STAGE.top;
      hinge.add(inner);
      hinges.push(hinge);
      return inner;
    };
    const within = tree(ink);
    // Crop marks at the corners of the demo's page, as on a sheet that is to be trimmed.
    shape(within.parent as Group, {
      ...HAIR,
      path: path((pen) => {
        const [l, r, b, t] = [-1, STAGE.width + 1, STAGE.top - STAGE.height - 0.6, STAGE.top + 0.6];
        for (const [x, y, sx, sy] of [
          [l, b, 1, 1],
          [r, b, -1, 1],
          [l, t, 1, -1],
          [r, t, -1, -1],
        ] as const) {
          ruled(pen, x - sx * 0.9, y, x - sx * 0.2, y);
          ruled(pen, x, y - sy * 0.9, x, y - sy * 0.2);
        }
      }),
      stroke: WHITE,
      strokeWidth: 1,
      strokeOpacity: 0.6,
    });
    const stage = new Stage(within, tree(raised), {});
    this.#stage = { stage, hinges };
    yield;
    stage.load(sourceOf(this.id, 'demo'));
    this.#warm = WARM;
    const easel = this.#easel!;
    this.#parts = [hinges[0]!, easel.board, this.#clear0!, hinges[1]!, easel.text].map((part, index) => ({
      part,
      parent: part.parent!,
      type: index > 2,
    }));
  }
  /** Prints the code as it now is. */
  #print(): void {
    const easel = this.#easel!;
    const { values, rev } = places.get(this.id)!.get(Edited)!;
    const board = boardOf(this.id);
    easel.write(board.code, board.params, values);
    // The column hangs from its first line, so code of any length starts at the same place.
    const [x, top] = this.#set.code;
    for (const part of [easel.board, easel.text]) part.position.set(x, top - easel.height, 0);
    const [wide, tall] = [Math.max(easel.width, 30) + 5, easel.height + 8];
    this.#clear0?.set({ path: path((pen) => pen.rect(x - 2.5, -(top + 5.5), wide, tall)) });
    this.#rev = rev;
    this.#seen = view.rev;
  }

  /** Whether it is getting a demo ready, which leaves a frame no time for other work. */
  get busy(): boolean {
    return this.#warm > 0;
  }
  /** Whether its demo and code can be put away without a reader seeing it. */
  get folded(): boolean {
    return focused() !== this.id && this.open.value < 0.004;
  }
  /**
   * Takes what is folded away out of what is gone through every frame, and puts it back. Shapes leave the scene; type
   * stays in it, since leaving would make Glyph set it again, but is passed over.
   */
  #stow(away: boolean): void {
    if (away === this.#away) return;
    this.#away = away;
    for (const { part, parent, type } of this.#parts)
      if (!type) {
        if (away) part.removeFromParent();
        else parent.add(part);
      } else if (away) part.updateMatrixWorld = () => {};
      else delete (part as Partial<Object3D>).updateMatrixWorld;
  }

  /** Puts the demo and the code away. */
  clear(): void {
    this.#stow(false);
    this.#parts = [];
    this.#clear0?.dispose();
    this.#clear0?.parent?.removeFromParent();
    this.#clear0 = undefined;
    this.#easel?.dispose();
    this.#easel = undefined;
    this.#stage?.stage.dispose();
    this.#stage?.hinges.forEach((hinge) => hinge.removeFromParent());
    this.#stage = undefined;
    this.#furnishing = undefined;
    this.#furnished = false;
  }

  get error(): Stage['error'] {
    return this.#stage?.stage.error;
  }
  select(range: { readonly start: number; readonly end: number } | undefined): void {
    this.#easel?.select(range);
  }

  /** Where the top right corner of the code is in the world, once there is code to see. */
  corner(out: Vector3): boolean {
    if (this.#easel === undefined || this.open.value < 0.5) return false;
    this.#easel.board.localToWorld(out.set(Math.max(this.#easel.width, 12) - 0.6, this.#easel.height + 1.4, 0));
    return true;
  }

  /** The row of the code under a ray, where there is more code than shows; nothing anywhere else. */
  codeRow(ray: Ray): number | undefined {
    if (this.#easel === undefined || !this.#easel.scrollable || this.open.value < 0.5) return undefined;
    const at = meet(ray, this.#easel.text);
    return at !== undefined && this.#easel.over(at.x, at.y) ? this.#easel.rowAt(at.y) : undefined;
  }
  /** Moves the code in its window by some rows. */
  scroll(rows: number, atOnce = false): void {
    this.#easel?.scrollBy(rows, atOnce);
  }
  get rows(): number {
    return this.#set.room[1];
  }

  /** Where a ray meets the code standing here: a value to drag, or an offset to put a caret at. */
  pick(ray: Ray): { readonly param?: Param; readonly offset?: number } | undefined {
    if (this.#easel === undefined || this.open.value < 0.5) return undefined;
    const at = meet(ray, this.#easel.text);
    if (at === undefined) return undefined;
    const param = this.#easel.paramAt(at.x, at.y);
    if (param !== undefined) return { param };
    const offset = this.#easel.offsetAt(at.x, at.y);
    return offset === undefined ? undefined : { offset };
  }
  point(ray: Ray): void {
    const at = this.#stage === undefined ? undefined : meet(ray, this.#stage.hinges[0]!.children[0]!);
    if (at !== undefined && at.x > -3 && at.x < 17 && at.y < 3 && at.y > -13) this.#stage!.stage.pointer.copy(at);
  }

  /** Puts everything where it will come to rest, so a reader who arrives by address finds it in place. */
  settle(): void {
    while (this.furnish());
    this.#age = 60;
    this.#risen = 1;
    this.#since = 60;
    const here = focused() === this.id;
    this.#held = motion.still && here ? (WHOLE[this.id] ?? FULL) : undefined;
    this.#lean.settle(1);
    this.open.settle(here ? 1 : 0);
    this.#tilt.settle(here ? 1 : 0);
    this.title.settle();
    this.#easel?.settle();
    this.update(0, 60);
    this.#easel?.settle();
    this.update(0, 60);
  }

  /** `x` and `y` are the point of the page the reader looks at. */
  update(passed: number, clock: number, x = 0, y = 0): void {
    if (!this.ready) return;
    const here = focused() === this.id;
    // A page that holds still goes straight to how things end up, and a film is met at a frame that shows it whole.
    const delta = motion.still && passed > 0 ? 10 : passed;
    if (!motion.still || !here) this.#held = undefined;
    else this.#held ??= this.#since > 0 ? clock : (WHOLE[this.id] ?? FULL);
    const time = this.#held ?? clock;
    // An arrival is told in order: the drawing folds up as the reader comes in, then the name, the demo and the code.
    this.#since = here ? this.#since + delta : 0;
    const since = this.#since;
    this.open.target = here && since > 0.8 && this.furnished ? 1 : 0;
    const open = this.open.step(delta);
    // A placard lies on the page until somebody comes to read it.
    this.#lean.target = !here || since > 0.8 ? 1 : 0;
    const lean = LEAN * clamp(this.#lean.step(delta), 0, 1.15);
    for (const card of this.#cards) if (card.rotation.x !== lean) card.rotation.x = lean;
    this.#age += delta;
    if (this.#furnished && STOPS.has(this.id)) this.#show(delta, time, clamp(open), x, y);

    // Seen in passing, buildings stand up and lie down in turn.
    const up = here ? since > 0.4 : this.hover || Math.sin(time * 0.32 - this.at[0] * 0.05) > -0.35;
    const line = Math.max(ease(this.#age * 0.8), 0.0001);
    for (const print of this.#prints) print.set({ strokeEnd: line });
    if (this.#age < 3 || delta === 0) for (const one of this.#plot) one.set({ strokeEnd: line });
    // Once the demo and the code are up, the drawing behind them steps back.
    const dim = Math.round((1 - 0.6 * clamp(open)) * 50) / 50;
    if (this.id === SHADOW_STUDY) {
      this.title.visible = this.#hinge.visible = open < 0.65;
      for (const print of this.#prints) print.visible = this.#hinge.visible;
    }
    if (dim !== this.#dim && STOPS.has(this.id)) {
      this.#dim = dim;
      this.#front.set({ strokeOpacity: dim, strokeWidth: 0.07 + 0.1 * dim });
      this.#back.set({ strokeOpacity: dim * 0.9 });
      this.#inner.set({ strokeOpacity: dim * 0.9 });
      for (const edge of this.#edges) edge.set({ strokeOpacity: dim * 0.9 });
    }
    const before = this.#risen;
    this.#risen = clamp(before + (up ? delta / RISE : -delta / FALL));
    if (before !== this.#risen || delta === 0) this.#stand();
    // A spark goes round the gold while someone is here.
    const spark = here ? 5 : 0;
    if (spark > 0 || this.#lit) this.#gold.set({ data: [0.12, (time * 14) % 70, spark, 0] });
    this.#lit = here;
    this.title.lifted = here ? since > 0.7 : up && this.#risen > 0.2;
    this.title.update(delta);
  }

  /** One change in three parts that overlap: the lines are drawn flat, they fold up, and the plane becomes a volume. */
  #stand(): void {
    const drawn = smooth(part(this.#risen, 0, 0.42));
    const folded = swing(part(this.#risen, 0.2, 0.62));
    const back = smooth(part(this.#risen, 0.52, 0.94)) * this.#deep;
    const end = Math.max(drawn, 0.0001);
    this.#hinge.rotation.x = Math.max(0, folded) * (Math.PI / 2);
    this.#front.set({ strokeEnd: end });
    this.#back.set({ strokeEnd: end });
    this.#inner.set({ strokeEnd: end });
    this.#back.position.z = -back;
    this.#back.visible = back > 0.01;
    this.#inner.position.z = -0.02;
    for (const edge of this.#edges) edge.set({ strokeEnd: Math.max(back / this.#deep, 0.0001) });
    this.#gold.position.z = smooth(part(this.#risen, 0.6, 1)) * 2.4;
    this.#gold.set({ strokeEnd: Math.max(smooth(part(this.#risen, 0.45, 1)), 0.0001) });
  }

  #show(delta: number, time: number, open: number, x: number, y: number): void {
    // Two frames after it was last seen, so that it has been told it is hidden.
    const { stage, hinges } = this.#stage!;
    this.#idle = open > 0.001 || this.#warm > 0 || stage.due || focused() === this.id ? 0 : this.#idle + 1;
    this.#stow(this.#idle > 2);
    if (this.#away) return;
    const easel = this.#easel!;
    const { rev } = places.get(this.id)!.get(Edited)!;
    if (rev !== this.#rev || view.rev !== this.#seen || easel.stale) {
      // Another library's code is another way to say the same thing, so what is drawn stays.
      const changed = rev !== this.#rev;
      this.#print();
      if (changed) stage.load(sourceOf(this.id, 'demo'));
    }
    if (stage.due) {
      stage.draw(time);
      this.#warm = WARM;
    } else if (stage.moves && open > 0) stage.draw(time);
    easel.fault(stage.error);
    easel.update(delta, time, open);
    this.#tilt.target = open > 0.4 ? 1 : 0;
    const turned = Math.max(0, this.#tilt.step(delta));
    const warm = this.#warm;
    this.#warm = Math.max(0, warm - 1);
    for (const [index, hinge] of hinges.entries()) {
      hinge.rotation.x = turned * (this.id === SHADOW_STUDY ? 0.53 : 1.3);
      const warming = open <= 0.02 && warm > 0;
      hinge.visible = open > 0.02 || (warming && warm < (index === 0 ? WARM : WARM - 2));
      hinge.position.x = warming ? x - this.at[0] : this.#set.demo[0];
      hinge.position.y = warming ? y - this.at[1] : this.#set.demo[1];
      hinge.scale.setScalar(this.#set.scale * Math.max(0.001, clamp(open * 1.6)));
    }
  }

  dispose(): void {
    this.clear();
    this.title?.dispose();
    for (const text of this.#texts) text.dispose();
    for (const root of this.#roots) {
      takeDown(root);
      root.removeFromParent();
    }
  }
}

type Pen = Parameters<Extract<Parameters<typeof path>[0], (pen: never) => unknown>>[0];
const ruled = (pen: Pen, x0: number, y0: number, x1: number, y1: number): void =>
  void pen.moveTo(x0, -y0).lineTo(x1, -y1);
/** A dimension line with a tick struck through each end. */
function measured(pen: Pen, x0: number, y0: number, x1: number, y1: number): void {
  ruled(pen, x0, y0, x1, y1);
  for (const [x, y] of [
    [x0, y0],
    [x1, y1],
  ] as const) {
    ruled(pen, x - 0.45, y - 0.45, x + 0.45, y + 0.45);
    if (y0 === y1) ruled(pen, x, y - 0.7, x, y + 0.7);
    else ruled(pen, x - 0.7, y, x + 0.7, y);
  }
}

function meet(ray: Ray, plane: Object3D): Vector3 | undefined {
  const local = ray.clone().applyMatrix4(plane.matrixWorld.clone().invert());
  const distance = -local.origin.z / local.direction.z;
  return distance > 0 ? local.at(distance, new Vector3()) : undefined;
}
