import { d, std } from 'typegpu';

/** Screen pixels a trimmed quad keeps around the ink for antialiasing; the coverage ramp never reaches further. */
const TRIM_ANTIALIAS_PIXELS = 1;
/**
 * Atlas texels kept besides. The median of three filtered channels is not exactly the distance to the ink box, so a
 * faint edge (under 2% coverage) can sit slightly past the antialiasing margin.
 */
const TRIM_FIELD_TEXELS = 0.5;

/**
 * The quad corner `unit` moved inward from the cell edge, in cell-normalized coordinates; the rule of the TSL
 * library's `trimmedCell`.
 *
 * The baker pads every ink box by half the distance range (rounded up) on each side. Coverage can be nonzero outside
 * the ink box only as far as the antialiasing ramp (one screen pixel plus half a texel), the outline width, and the
 * shadow displacement on the side the shadow falls toward. Each side keeps exactly that much padding and never grows
 * past the cell, so a trimmed quad discards only fragments whose coverage was already zero. Minified text, whose ramp
 * spans the whole range, keeps the full cell.
 *
 * `topLeft`, `topRight` and `bottomLeft` are three corners of the full cell in clip space. The screen pixel comes from
 * them: exact for any matrix (projective) transform, a local estimate for a nonlinear one. `outlineTexels` and
 * `shadowTexels` are what the program's effects can draw outside the ink; an effect it does not compose passes zero.
 */
export function msdfTrimmedCell(
  topLeft: d.v4f,
  topRight: d.v4f,
  bottomLeft: d.v4f,
  unit: d.v2f,
  viewport: d.v2f,
  cellTexels: d.v2f,
  fieldRange: number,
  outlineTexels: number,
  shadowTexels: d.v2f,
): d.v2f {
  'use gpu';
  const padding = std.ceil(fieldRange * 0.5);
  // The projection is linear in the cell coordinate before the perspective divide: clip(u, v) = topLeft + u b + v c.
  const b = topRight.sub(topLeft);
  const c = bottomLeft.sub(topLeft);
  const clip = topLeft.add(b.mul(unit.x)).add(c.mul(unit.y));
  // Screen-pixel Jacobian of the cell coordinate at this corner, scaled by w squared to avoid the divide.
  const halfViewport = viewport.mul(0.5);
  const alongU = b.xy.mul(clip.w).sub(clip.xy.mul(b.w)).mul(halfViewport);
  const alongV = c.xy.mul(clip.w).sub(clip.xy.mul(c.w)).mul(halfViewport);
  const area = std.abs(alongU.x * alongV.y - alongU.y * alongV.x);
  // Cell-coordinate distance that moves an edge one screen pixel along its normal.
  const pixel = d.vec2f(std.length(alongV), std.length(alongU)).mul((clip.w * clip.w) / std.max(area, 1e-30));
  const antialias = pixel.mul(cellTexels).mul(TRIM_ANTIALIAS_PIXELS).add(TRIM_FIELD_TEXELS);
  const low = antialias.add(std.max(d.vec2f(outlineTexels), shadowTexels.mul(-1)));
  const high = antialias.add(std.max(d.vec2f(outlineTexels), shadowTexels));
  const insetLow = std.clamp(d.vec2f(padding).sub(low), d.vec2f(0), d.vec2f(padding)).div(cellTexels);
  const insetHigh = std.clamp(d.vec2f(padding).sub(high), d.vec2f(0), d.vec2f(padding)).div(cellTexels);
  return insetLow.add(d.vec2f(1).sub(insetHigh).sub(insetLow).mul(unit));
}
