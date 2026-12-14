import { d } from 'typegpu';

/** Where corner `unit` of a glyph's quad (`[0, 1]`, origin upper-left) lies in the text's plane, y up. */
export function slugCornerPosition(origin: d.v2f, size: d.v2f, unit: d.v2f): d.v2f {
  'use gpu';
  return d.vec2f(origin.x + unit.x * size.x, -(origin.y + unit.y * size.y));
}

/** The corner's offset from the quad centre: the direction `slugDilate` moves it. */
export function slugCornerNormal(size: d.v2f, unit: d.v2f): d.v2f {
  'use gpu';
  return d.vec2f((unit.x - 0.5) * size.x, -(unit.y - 0.5) * size.y);
}

/** The em-space coordinate at the corner, before dilation. */
export function slugCornerEm(emOrigin: d.v2f, emSize: d.v2f, unit: d.v2f): d.v2f {
  'use gpu';
  return d.vec2f(emOrigin.x + unit.x * emSize.x, emOrigin.y - unit.y * emSize.y);
}
