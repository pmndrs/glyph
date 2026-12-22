/**
 * Renderer-neutral TypeGPU entry point for the analytic Slug fill.
 *
 * This module only wires TypeGPU values into the host-agnostic core: the fragment scale,
 * the thickening factor, and the final weighted blend are all portable core calls.
 */
import { d, std } from 'typegpu';
import { slugPixelsPerEm, slugThickenFactor } from './core/band.js';
import { calcCoverage } from './core/coverage.js';
import { evaluateBand, type SlugShaderGlyph } from './slug-band.js';

/** Pixels the coverage sample sits off the fragment centre, on both axes; mirrored by the TSL graph. */
const SLUG_TIE_OFFSET = -0.0001;
export type { SlugShaderPage } from './slug-texture.js';
export { SlugShaderGlyph } from './slug-band.js';

/**
 * Evaluate analytic Slug fill coverage for one fragment.
 * @note Uses the resource slots and accessors exported by `slug-texture`.
 */
export function slugRender(glyph: SlugShaderGlyph, renderCoordinate: d.v2f): /* f32 */ number {
  'use gpu';
  return slugRenderWithOptions(glyph, renderCoordinate, false, false, d.f32(0), d.f32(0));
}

/** Evaluate analytic Slug fill coverage with renderer-supplied fill controls. */
export function slugRenderWithOptions(
  glyph: SlugShaderGlyph,
  renderCoordinate: d.v2f,
  evenOdd: boolean,
  weightBoost: boolean,
  stemDarken: /* f32 */ number,
  thicken: /* f32 */ number,
): /* f32 */ number {
  'use gpu';

  // The screen-space scale and the thickening it feeds are loop-invariant, and every
  // core boundary already materializes into its own variable, so neither is re-emitted
  // per candidate curve.
  const pixelsPerEm = slugPixelsPerEm(renderCoordinate);
  // Absent thickening and stem darkening are exactly their identity values, so the
  // core keeps one shader signature instead of an optional parameter per effect.
  const thickenFactor /* f32 */ = slugThickenFactor(thicken, pixelsPerEm.z);

  // Coverage is evaluated a ten-thousandth of a pixel off the fragment centre, towards lower x and y, as the TSL graph
  // does: a centre exactly on an outline edge is a tie the last bit of the interpolated coordinate would decide.
  const sample = renderCoordinate.add(std.fwidth(renderCoordinate).mul(SLUG_TIE_OFFSET));
  const horizontal = evaluateBand('horizontal')(glyph, sample, pixelsPerEm.x, thickenFactor);
  const vertical = evaluateBand('vertical')(glyph, sample, pixelsPerEm.y, thickenFactor);

  return calcCoverage(
    horizontal.coverage,
    horizontal.weight,
    vertical.coverage,
    vertical.weight,
    evenOdd,
    weightBoost,
    stemDarken,
    pixelsPerEm.z,
  );
}

/**
 * Evaluate analytic Slug fill coverage in control flow, where `fwidth` may not run: the caller took the coordinate's
 * derivatives before and states the em units one pixel spans on each axis.
 */
export function slugRenderAtFootprint(
  glyph: SlugShaderGlyph,
  renderCoordinate: d.v2f,
  emsPerPixel: d.v2f,
  evenOdd: boolean,
): /* f32 */ number {
  'use gpu';
  const pixelsPerEm = d.vec2f(1).div(std.max(emsPerPixel, d.vec2f(1 / 65_536)));
  const sample = renderCoordinate.add(emsPerPixel.mul(SLUG_TIE_OFFSET));
  const horizontal = evaluateBand('horizontal')(glyph, sample, pixelsPerEm.x, d.f32(1));
  const vertical = evaluateBand('vertical')(glyph, sample, pixelsPerEm.y, d.f32(1));
  return calcCoverage(
    horizontal.coverage,
    horizontal.weight,
    vertical.coverage,
    vertical.weight,
    evenOdd,
    false,
    d.f32(0),
    d.f32(0),
  );
}
