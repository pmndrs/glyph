import { path, type ShapePath } from '@pmndrs/glyph/shape';
import type { Shape } from '@pmndrs/glyph/three/shape';
import { Group, type Object3D } from 'three/webgpu';

import { ISLANDS } from './islands/index.js';
import { faces, handle, layer, route, shape } from './lib.js';
import { card, matte } from './materials.js';

type Pen = Parameters<Extract<Parameters<typeof path>[0], (pen: never) => unknown>>[0];
type Point = readonly [number, number];

export const COVER_WORD = 'Glyph';
export const COVER_SIZE = 36;
const PAPER = '#fff6de';
const INK = '#1d1b19';
const STUDY = { left: -42, right: 8, bottom: -30, top: -19 } as const;

export function specimenPaper(parent: Object3D, outline: ShapePath): Shape {
  const paper = shape(layer(parent, -1.7), { path: outline, fill: PAPER, material: card });
  paper.receiveShadow = true;
  return paper;
}

/** The foundry cover and the paths that become visible when the reader looks out across the reference. */
export class Sheet {
  readonly #map = new Group();
  readonly #names = new Group();

  constructor(ink: Object3D, texts: Object3D, plan: ReadonlyMap<string, Point>, narrow: boolean) {
    specimenPaper(
      ink,
      path((pen) => (narrow ? pen.rect(-52, -38, 108, 91) : pen.rect(-59, -37, 118, 78))),
    );
    const set = (text: string, x: number, y: number, size: number, color: string, parent = texts, turn = 0): void => {
      const made = handle.createText({
        font: faces.inter,
        text,
        layout: { wrap: 'none' },
        style: { color, fontSize: size, lineHeight: 1, letterSpacing: 0.015 },
      });
      made.position.set(x, y, 0);
      made.rotation.z = turn;
      parent.add(made);
    };

    set('A typography engine for web graphics', STUDY.left, -13, narrow ? 3 : 2.6, INK);
    set('Study light and shadow →', STUDY.left + 2, STUDY.bottom + 3, narrow ? 3.1 : 2.65, '#161e00');
    set('Source Serif 4', narrow ? STUDY.left : 22, narrow ? -39 : -28, 2.4, INK);
    shape(layer(ink, 0), {
      path: path((pen) => pen.rect(STUDY.left, -(STUDY.bottom + 8), narrow ? 43 : 39, 8)),
      fill: '#caf543',
      material: matte,
    });
    shape(layer(ink, 0), {
      path: path((pen) => pen.moveTo(STUDY.left, 16.2).lineTo(43, 16.2)),
      fill: null,
      stroke: '#76786b',
      strokeUnits: 'pixel',
      strokeWidth: 1,
      strokeOpacity: 0.55,
    });

    ink.add(this.#map);
    texts.add(this.#names);
    const map = layer(this.#map, 0);
    const ways = path((pen) => {
      for (const island of ISLANDS) {
        const [x, y] = plan.get(island.slug)!;
        const through: Point[] = [
          [x + 22, y - 14],
          ...island.exhibits.map(({ slug }) => {
            const [px, py] = plan.get(`${island.slug}/${slug}`)!;
            return [px + 38, py - 22] as const;
          }),
        ];
        if (through.length > 2) appendRoute(pen, through);
      }
    });
    shape(map, {
      path: ways,
      fill: null,
      stroke: '#c6c8b8',
      strokeUnits: 'pixel',
      strokeWidth: 1,
      strokeOpacity: 0.22,
      strokeDash: [2.4, 1.8],
    });
    for (const island of ISLANDS) {
      const [x, y] = plan.get(island.slug)!;
      const atX = x + 22;
      const atY = y + 18;
      const r = Math.hypot(atX, atY);
      const turn = Math.atan2(atY, atX);
      const c = atX / r;
      const s = atY / r;
      set(island.title, c * 102, s * 102, 2.3, '#c6c8b8', this.#names, c < 0 ? turn + Math.PI : turn);
    }
  }

  isStudyLink({ x, y }: { readonly x: number; readonly y: number }): boolean {
    return x >= STUDY.left - 2 && x <= STUDY.right && y >= STUDY.bottom - 3 && y <= STUDY.top;
  }

  showMap(show: boolean): void {
    this.#map.visible = this.#names.visible = show;
  }
}

/** A line through the places in reading order, with its corners rounded. */
function appendRoute(pen: Pen, points: readonly Point[]): void {
  const { segments } = route(points, 14);
  for (let at = 0; at < segments.length; at += 6) {
    if (at === 0) pen.moveTo(segments[0]!, segments[1]!);
    pen.quadTo(segments[at + 2]!, segments[at + 3]!, segments[at + 4]!, segments[at + 5]!);
  }
}
