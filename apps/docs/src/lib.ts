import { bitmap, glyph, msdf, slug, type FontFace } from '@pmndrs/glyph';
import { path, type ShapePath } from '@pmndrs/glyph/shape';
import { defineThreeConfig } from '@pmndrs/glyph/three';
import { Shape, ShapeGroup, type ShapeProperties } from '@pmndrs/glyph/three/shape';
import { Group, type Object3D } from 'three/webgpu';

import arabicUrl from '../assets/arabic.font.glb?url';
import blackUrl from '../assets/black.font.glb?url';
import chineseUrl from '../assets/chinese.font.glb?url';
import codeUrl from '../assets/code.font.glb?url';
import devanagariUrl from '../assets/devanagari.font.glb?url';
import hebrewUrl from '../assets/hebrew.font.glb?url';
import iconsUrl from '../assets/icons.font.glb?url';
import interUrl from '../assets/inter.font.glb?url';
import japaneseUrl from '../assets/japanese.font.glb?url';
import koreanUrl from '../assets/korean.font.glb?url';
import monoUrl from '../assets/mono.font.glb?url';
import pixelsUrl from '../assets/pixels.font.glb?url';
import serifUrl from '../assets/serif.font.glb?url';
import thaiUrl from '../assets/thai.font.glb?url';
import { foil } from './materials.js';
import { motion } from './motion.js';

export type FontName = 'arabic' | 'black' | 'inter' | 'mono' | 'serif';
const urls: Record<FontName, string> = {
  arabic: arabicUrl,
  black: blackUrl,
  inter: interUrl,
  mono: monoUrl,
  serif: serifUrl,
};

// Materials written on the board may ask which letter they are drawing.
const open = () => glyph.handle('site', defineThreeConfig({ glyphInfo: true }));
export let handle: ReturnType<typeof open>;
export const faces = {} as Record<FontName, FontFace<typeof slug>>;

export async function loadFonts(): Promise<void> {
  await glyph.init();
  handle = open();
  await Promise.all(
    (Object.keys(urls) as FontName[]).map(async (name) => {
      const face = glyph.fontFace(urls[name], { format: slug });
      faces[name] = face as never;
      await face.load();
    }),
  );
}

/** Fonts only a few exhibits use, sent for in this order once the page is up: the most used first, then the lightest. */
const RARE = {
  icons: () => glyph.fontFace(iconsUrl, { format: slug }),
  pixels: () => glyph.fontFace(pixelsUrl, { format: bitmap({ strikes: [16, 24, 32] }) }),
  code: () => glyph.fontFace(codeUrl, { format: msdf({ emSize: 48 }) }),
  hebrew: () => glyph.fontFace(hebrewUrl, { format: slug }),
  thai: () => glyph.fontFace(thaiUrl, { format: slug }),
  korean: () => glyph.fontFace(koreanUrl, { format: slug }),
  japanese: () => glyph.fontFace(japaneseUrl, { format: slug }),
  devanagari: () => glyph.fontFace(devanagariUrl, { format: slug }),
  chinese: () => glyph.fontFace(chineseUrl, { format: slug }),
} as const;
export const RARE_FONTS = Object.keys(RARE) as (keyof typeof RARE)[];
export const rare: Partial<Record<keyof typeof RARE, object>> = {};
const coming = new Map<string, Promise<void>>();
export function fetchFont(name: keyof typeof RARE): Promise<void> {
  let wait = coming.get(name);
  if (wait === undefined) {
    const face = RARE[name]();
    wait = Promise.resolve(face.load()).then(() => void (rare[name] = face));
    coming.set(name, wait);
  }
  return wait;
}

/** Sends for every font there is, one after another, so that no demo waits for one: those of `first` before the rest. */
export function fetchFonts(first: readonly (keyof typeof RARE)[]): void {
  void [...new Set([...first, ...RARE_FONTS])].reduce(
    (before, name) => before.then(() => fetchFont(name)).catch(() => {}),
    Promise.resolve(),
  );
}

export type Contours = readonly (readonly (readonly number[])[])[];
export interface Letter {
  readonly key: string;
  readonly path: ShapePath;
  readonly contours: Contours;
  /** The pen position on the baseline, in the word's units. */
  readonly x: number;
  readonly advance: number;
}

const outlines = new Map<string, { path: ShapePath; contours: Contours }>();

/** Lays a line out with Glyph and hands back every letter as a path a Shape can draw. */
export function letters(font: FontName, text: string, size: number, letterSpacing = 0): Letter[] {
  const line = handle.createText({
    font: faces[font],
    layout: { wrap: 'none' },
    style: { fontSize: size, letterSpacing, ligatures: 'normal', lineHeight: 1 },
    text,
  });
  const placed = line.glyphs();
  const result: Letter[] = [];
  for (let index = 0; index < placed.glyphIds.length; index += 1) {
    const key = `${font}/${placed.glyphIds[index]}/${size}`;
    let outline = outlines.get(key);
    if (outline === undefined) {
      const contours = placed
        .outlineAt(index)
        .map((contour) =>
          contour.map((s) => s.map((value, part) => (part < 6 ? Number(value) * size : Number(value)))),
        );
      outline = {
        contours,
        path: path((pen) => {
          for (const contour of contours) {
            contour.forEach((s, at) => {
              if (at === 0) pen.moveTo(s[0]!, s[1]!);
              if (s[6]) pen.lineTo(s[4]!, s[5]!);
              else pen.quadTo(s[2]!, s[3]!, s[4]!, s[5]!);
            });
            pen.close();
          }
        }),
      };
      outlines.set(key, outline);
    }
    if (outline.contours.length > 0) {
      result.push({ key, ...outline, x: placed.x[index]!, advance: placed.glyphAdvances[index]! });
    }
  }
  line.dispose();
  return result;
}

/** A group whose shapes are painted at a stated place in the order. */
export function layer(parent: Object3D, order: number, x = 0, y = 0): Group {
  const group = new Group();
  group.userData.order = order;
  group.position.set(x, y, 0);
  parent.add(group);
  return group;
}

export function shape(parent: Group | ShapeGroup, properties: ShapeProperties, x = 0, y = 0, z = 0): Shape {
  const made = new Shape({ material: foil, ...properties });
  made.position.set(x, y, z);
  parent.add(made);
  // The page is painted back to front, so each part of it states where it comes.
  for (let above: Object3D | null = parent; above !== null; above = above.parent)
    if (above.userData.order !== undefined) {
      made.renderOrder = above.userData.order;
      break;
    }
  return made;
}

/** A line through points with its corners rounded, in the plane's y-up units. */
export function route(points: readonly (readonly [number, number])[], radius: number): ShapePath {
  return path((pen) => {
    pen.moveTo(points[0]![0], -points[0]![1]);
    for (let index = 1; index < points.length - 1; index += 1) {
      const [px, py] = points[index - 1]!;
      const [x, y] = points[index]!;
      const [nx, ny] = points[index + 1]!;
      const before = Math.hypot(px - x, py - y);
      const after = Math.hypot(nx - x, ny - y);
      const cut = Math.min(radius, before / 2, after / 2);
      pen.lineTo(x + ((px - x) * cut) / before, -(y + ((py - y) * cut) / before));
      pen.quadTo(x, -y, x + ((nx - x) * cut) / after, -(y + ((ny - y) * cut) / after));
    }
    const last = points.at(-1)!;
    pen.lineTo(last[0], -last[1]);
  });
}

export const segment = (x0: number, y0: number, x1: number, y1: number): ShapePath =>
  path((pen) => pen.moveTo(x0, -y0).lineTo(x1, -y1));

/** Disposes every drawing under a root. A drawing leaves its parent as it goes, so they are found before any does. */
export function takeDown(root: Object3D): void {
  const found: Shape[] = [];
  root.traverse((object) => void (object instanceof Shape && found.push(object)));
  for (const one of found) one.dispose();
}
export const clamp = (value: number, low = 0, high = 1): number => Math.min(high, Math.max(low, value));
export const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
export const ease = (t: number): number => 1 - (1 - clamp(t)) ** 3;

/** An underdamped spring, stepped finely enough to be stable at any frame rate. */
export class Spring {
  value: number;
  velocity = 0;
  target: number;
  constructor(
    value = 0,
    readonly stiffness = 130,
    readonly damping = 13,
  ) {
    this.value = value;
    this.target = value;
  }
  /** Puts it where it is going, with nothing left to move. */
  settle(target = this.target): void {
    this.value = this.target = target;
    this.velocity = 0;
  }
  step(delta: number): number {
    if (motion.still) {
      this.settle();
      return this.value;
    }
    for (let left = Math.min(delta, 0.1); left > 0; left -= 1 / 240) {
      const h = Math.min(left, 1 / 240);
      this.velocity += ((this.target - this.value) * this.stiffness - this.velocity * this.damping) * h;
      this.value += this.velocity * h;
    }
    return this.value;
  }
}

export const SILVER = '#d5dadf';
export const GOLD = '#e8b64c';
export const WHITE = '#ffffff';

export interface WordStyle {
  readonly font: FontName;
  readonly size: number;
  readonly face: string;
  readonly impression?: string;
  /** Turns letters up on their baseline, or floats them level above the page. */
  readonly lift: 'turn' | 'float';
  readonly height?: number;
  /** Draws a second outline this far behind the first, joined to it corner by corner, as a drafter shows thickness. */
  readonly depth?: number;
  readonly delay?: number;
  /** How far letters turn up off the page, in radians; upright when not given. */
  readonly angle?: number;
}

interface Raised {
  readonly pivot: Group;
  readonly face: Shape;
  readonly print: Shape;
  readonly frame: readonly Shape[];
  readonly spring: Spring;
}

/** A word printed on the page whose letters come up off it one after another, leaving their outline behind. */
export class Word extends Group {
  readonly width: number;
  height: number;
  #lifted = false;
  #since = 0;
  readonly #letters: Raised[] = [];

  constructor(
    text: string,
    readonly look: WordStyle,
  ) {
    super();
    const { font, size, face, depth } = look;
    this.height = look.height ?? size * 0.5;
    const laid = letters(font, text, size);
    const last = laid.at(-1)!;
    this.width = last.x + last.advance;
    const hair = { fill: null, stroke: look.impression ?? SILVER, strokeUnits: 'pixel', strokeWidth: 1.2 } as const;
    const prints = laid.map((letter) =>
      shape(this, { ...hair, path: letter.path, strokeOpacity: look.impression === undefined ? 0.55 : 0.32 }, letter.x),
    );
    for (const [index, letter] of laid.entries()) {
      const pivot = new Group();
      pivot.position.x = letter.x;
      this.add(pivot);
      const frame: Shape[] = [];
      if (depth !== undefined) {
        frame.push(shape(pivot, { ...hair, path: letter.path, strokeOpacity: 0.8 }, 0, 0, -depth));
        // Corners and the ends of straight runs are where an edge is drawn. Those at one height share a drawing.
        const levels = new Map<number, number[]>();
        for (const contour of letter.contours)
          for (const [at, s] of contour.entries()) {
            if (!s[6] && !contour[(at + contour.length - 1) % contour.length]![6]) continue;
            const level = Math.round(-s[1]! * 50) / 50;
            levels.set(level, [...(levels.get(level) ?? []), s[0]!]);
          }
        for (const [level, xs] of levels) {
          const edge = new Group();
          edge.position.set(0, level, 0);
          edge.rotation.x = -Math.PI / 2;
          pivot.add(edge);
          frame.push(
            shape(edge, {
              ...hair,
              path: path((pen) => xs.forEach((x) => pen.moveTo(x, 0).lineTo(x, -depth))),
              strokeOpacity: 0.8,
            }),
          );
        }
      }
      const made = shape(pivot, { path: letter.path, fill: face });
      made.castShadow = true;
      this.#letters.push({ pivot, face: made, print: prints[index]!, frame, spring: new Spring(0, 88, 10.5) });
    }
  }

  get lifted(): boolean {
    return this.#lifted;
  }
  set lifted(value: boolean) {
    if (value === this.#lifted) return;
    this.#lifted = value;
    this.#since = 0;
  }

  /** Stands the word up at once, for a reader who arrives at it. */
  settle(): void {
    this.#lifted = true;
    this.#since = 9;
    for (const { spring } of this.#letters) spring.settle(1);
    this.update(0);
  }
  dispose(): void {
    this.removeFromParent();
    takeDown(this);
  }

  update(delta: number): void {
    if (this.#since > 4 && delta > 0) return;
    this.#since += delta;
    for (const [index, { pivot, frame, spring }] of this.#letters.entries()) {
      if (this.#since >= index * (this.look.delay ?? 0.035)) spring.target = this.#lifted ? 1 : 0;
      const up = Math.max(0, spring.step(delta));
      if (this.look.lift === 'turn') pivot.rotation.x = up * (this.look.angle ?? Math.PI / 2);
      else {
        pivot.position.z = up * this.height;
        pivot.rotation.x = up * 0.22;
      }
      const drawn = clamp(up * 1.5 - 0.5, 0.0001);
      for (const line of frame) {
        line.visible = up > 0.02;
        line.set({ strokeEnd: drawn });
      }
    }
  }
}
