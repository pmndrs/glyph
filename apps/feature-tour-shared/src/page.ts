// Page space for an integration that draws the tour as a 3D scene: one world unit per layout pixel, X to the right
// and Y up, so the layout's top-left corner is the origin and its rows run down the negative Y axis. A text placed at
// `(x, -y, 0)` has its paragraph box's top-left corner at layout `(x, y)`.
import type { Rect, TourLayout } from './content';

type Triple = [x: number, y: number, z: number];

/** Depths of the flat fills behind the text, which is drawn at 0: nearer fills cover farther ones. */
export const DEPTH = { panel: -3, selection: -2, caret: -1 } as const;

/** An orthographic frustum that shows exactly the layout, for a camera on the +Z axis looking at the origin. */
export function pageFrustum(layout: TourLayout): {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  readonly near: number;
  readonly far: number;
  readonly position: Triple;
} {
  return { left: 0, right: layout.width, top: 0, bottom: -layout.height, near: 1, far: 2000, position: [0, 0, 1000] };
}

/** The transform that lays a unit plane, centred on its own origin, over a layout rectangle at a depth. */
export function planeOver(rect: Rect, z: number): { readonly position: Triple; readonly scale: Triple } {
  return {
    position: [rect.x + rect.width / 2, -(rect.y + rect.height / 2), z],
    scale: [rect.width, rect.height, 1],
  };
}

/** Where a text whose paragraph box starts at a layout position is placed. */
export function pagePosition(origin: { readonly x: number; readonly y: number }): Triple {
  return [origin.x, -origin.y, 0];
}

/** The Euler turn of a moving label: out of the page about Y, and half as far back in it about Z. */
export function labelRotation(angle: number): Triple {
  return [0, angle, -angle * 0.5];
}
