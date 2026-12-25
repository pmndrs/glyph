import { d, std } from 'typegpu';
import { MSDF_BASE_LEVEL_SPREAD, MSDF_GRID_FAR, MSDF_GRID_NEAR } from '../../shared/msdf-minification.js';
import type { MsdfCoverageInput } from '../msdf-shader.js';

/** Packed only for the Three node bridge: RGB-median distance, alpha distance, screen pixels per distance unit. */
export function msdfDistances(baseSample: d.v4f, atlasCoordinate: d.v2f, atlasSize: d.v2f, range: number): d.v3f {
  'use gpu';
  const rgb = baseSample.rgb;
  const fillDistance = std.max(std.min(rgb.r, rgb.g), std.min(std.max(rgb.r, rgb.g), rgb.b)) - 0.5;
  const trueDistance = baseSample.a - 0.5;
  // Euclidean derivative lengths keep the AA footprint unchanged under screen rotation.
  const dx = std.dpdx(atlasCoordinate);
  const dy = std.dpdy(atlasCoordinate);
  const screenTexels = std.inverseSqrt(std.max(dx.mul(dx).add(dy.mul(dy)), d.vec2f(1e-12)));
  const pixelRange = std.max(0.5 * std.dot(d.vec2f(range).div(atlasSize), screenTexels), 1);
  return d.vec3f(fillDistance, trueDistance, pixelRange);
}

/** Coverage and custom materials consume the same reconstructed distances. */
export function msdfCoverageFromDistances(input: MsdfCoverageInput, distances: d.v3f): d.v3f {
  'use gpu';
  const baseInside = insideRectangle(input.atlasCoordinate, input.uvBounds);
  const fillCoverage = distanceCoverage(distances.x, distances.z) * baseInside;
  const outlineCoverage = outlineOuterCoverage(distances.y, input.outlineWidth, distances.z) * baseInside;
  const outlineOnly = std.max(outlineCoverage - fillCoverage, 0);
  const shadowCoverage =
    distanceCoverage(input.shadowSample.a - 0.5, distances.z) * insideRectangle(input.shadowCoordinate, input.uvBounds);
  return d.vec3f(fillCoverage, outlineOnly, shadowCoverage);
}

/**
 * The coverage of one effect, for a program that composes only the effects its glyphs have. The quad must stay inside
 * its atlas cell, as a glyph's own quad does, so the fill and the outline take no inside test.
 */
export function msdfFillCoverage(distances: d.v3f): number {
  'use gpu';
  return distanceCoverage(distances.x, distances.z);
}

/** The outline ring with the fill subtracted, so the two never double-count a fragment. */
export function msdfOutlineCoverage(distances: d.v3f, outlineWidth: number): number {
  'use gpu';
  return std.max(
    outlineOuterCoverage(distances.y, outlineWidth, distances.z) - distanceCoverage(distances.x, distances.z),
    0,
  );
}

/** The fill displaced by the shadow offset, which may leave the glyph's own atlas cell. */
export function msdfShadowCoverage(
  shadowSample: d.v4f,
  shadowCoordinate: d.v2f,
  uvBounds: d.v4f,
  pixelRange: number,
): number {
  'use gpu';
  return distanceCoverage(shadowSample.a - 0.5, pixelRange) * insideRectangle(shadowCoordinate, uvBounds);
}

/**
 * How much of the small-text filter applies, from none at one atlas texel per screen pixel to all of it at two.
 * `dx` and `dy` are the screen derivatives of the atlas coordinate.
 */
export function msdfMinificationWeight(dx: d.v2f, dy: d.v2f, atlasSize: d.v2f): number {
  'use gpu';
  const footprint = std.max(std.length(dx.mul(atlasSize)), std.length(dy.mul(atlasSize)));
  return std.clamp(footprint - 1, 0, 1);
}

/**
 * The filter's four rotated-grid taps as atlas offsets: `±xy` and `±zw`, with `dy` running up the screen. They suit an
 * atlas without mipmaps, read at its base level, which is the only atlas Glyph bakes.
 */
export function msdfMinificationOffsets(dx: d.v2f, dy: d.v2f): d.v4f {
  'use gpu';
  const near = MSDF_GRID_NEAR * MSDF_BASE_LEVEL_SPREAD;
  const far = MSDF_GRID_FAR * MSDF_BASE_LEVEL_SPREAD;
  return d.vec4f(dx.mul(near).add(dy.mul(far)), dx.mul(far).sub(dy.mul(near)));
}

/**
 * Fill coverage and coverage out to the outline's edge at one filter tap. The fill fades from the RGB median to the
 * true distance by `weight`.
 */
export function msdfSampleCoverage(sample: d.v4f, weight: number, pixelRange: number, outlineWidth: number): d.v2f {
  'use gpu';
  const rgb = sample.rgb;
  const median = std.max(std.min(rgb.r, rgb.g), std.min(std.max(rgb.r, rgb.g), rgb.b));
  return d.vec2f(
    distanceCoverage(std.mix(median, sample.a, weight) - 0.5, pixelRange),
    outlineOuterCoverage(sample.a - 0.5, outlineWidth, pixelRange),
  );
}

/** Fill and outline-ring coverage from the center tap blended by `weight` into the mean of the grid's four. */
export function msdfFilteredCoverage(center: d.v2f, grid: d.v2f, weight: number): d.v2f {
  'use gpu';
  const coverage = std.mix(center, grid, weight);
  return d.vec2f(coverage.x, std.max(coverage.y - coverage.x, 0));
}

/**
 * Coverage out to the outline's outer edge. The stored distance saturates half a unit outside the glyph, so an edge
 * reaching past that cannot be placed: coverage fades out over the last half pixel and a saturated texel stays bare.
 */
function outlineOuterCoverage(trueDistance: number, outlineWidth: number, pixelRange: number): number {
  'use gpu';
  return std.min(
    distanceCoverage(trueDistance + outlineWidth, pixelRange),
    std.clamp(2 * (trueDistance + 0.5) * pixelRange, 0, 1),
  );
}

function distanceCoverage(distance: number, pixelsPerDistanceUnit: number): number {
  'use gpu';
  return std.clamp(distance * pixelsPerDistanceUnit + 0.5, 0, 1);
}

export function insideRectangle(point: d.v2f, bounds: d.v4f): number {
  'use gpu';
  const inside = std.step(bounds.xy, point).mul(std.step(point, bounds.zw));
  return inside.x * inside.y;
}
