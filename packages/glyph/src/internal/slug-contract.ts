import type { RasterKey } from '../identity.js';
import type { JsonValue } from '../raster.js';
import { deriveRasterKey } from './raster-identity.js';

export const SLUG_KIND = 'slug' as const;
export const SLUG_EXTENSION = 'PMNDRS_font_slug' as const;
export const SLUG_FORMAT_VERSION = 0 as const;
/**
 * The raster version of a Slug whose payloads are compressed. It versions the written bytes only: the raster key is
 * derived from `SLUG_FORMAT_VERSION` for both, so one request finds either artifact.
 */
export const SLUG_COMPRESSED_FORMAT_VERSION = 1 as const;
/** Curve container of the compressed version: each u16 minus the one two before it, byte-transposed, then zlib. */
export const SLUG_COMPRESSED_CURVE_CONTAINER = 'xy-delta-split-deflate' as const;
/** Header encoding of the compressed version: each u32 minus the one before it, byte-transposed, then zlib. */
export const SLUG_COMPRESSED_HEADER_ENCODING = 'delta-split-deflate' as const;
/** Reference encoding of the compressed version: u16 deltas, zigzag-mapped, byte-transposed, then zlib. */
export const SLUG_COMPRESSED_REFERENCE_ENCODING = 'zigzag-delta-split-deflate' as const;
export const SLUG_GENERATOR_VERSION = '0.0.0' as const;
export const SLUG_PLANE_UNITS_PER_EM = 2048 as const;
export const SLUG_GLYPH_RECORD_STRIDE = 40 as const;

/** Quadratics fitted per CFF cubic. TrueType outlines are already quadratic. */
const SLUG_CUBIC_SUBDIVISIONS = 4 as const;
/** Most quadratics one cubic may become. */
export const SLUG_MAX_CUBIC_SUBDIVISIONS = 16 as const;

export interface SlugOptions {
  /** Quadratics per CFF cubic; defaults to 4 and scales payload and shader work. */
  readonly cubicSubdivisions?: number;
}

export interface SlugDescriptor {
  readonly [key: string]: JsonValue;
  readonly generatorVersion: typeof SLUG_GENERATOR_VERSION;
}

const descriptor = Object.freeze({
  generatorVersion: SLUG_GENERATOR_VERSION,
}) satisfies SlugDescriptor;

/** Returns a Slug V0 descriptor, omitting the default rate to preserve existing raster keys. */
export function slugDescriptor(options?: SlugOptions): SlugDescriptor {
  const cubicSubdivisions = normalizeSlugOptions(options)?.cubicSubdivisions;
  if (cubicSubdivisions === undefined || cubicSubdivisions === SLUG_CUBIC_SUBDIVISIONS) {
    return descriptor;
  }
  return Object.freeze({ cubicSubdivisions, generatorVersion: SLUG_GENERATOR_VERSION });
}

/** Derive the key shared by the baker and runtime module. */
export function slugDescriptorRasterKey(options?: SlugOptions): RasterKey {
  return deriveRasterKey({
    descriptor: slugDescriptor(options),
    extension: SLUG_EXTENSION,
    kind: SLUG_KIND,
    version: SLUG_FORMAT_VERSION,
  });
}

/** Reject a rate the format cannot carry, naming the axis that is wrong. */
export function normalizeSlugOptions(value: unknown): SlugOptions | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object') {
    throw new TypeError('Slug options must be an object');
  }
  const { cubicSubdivisions } = value as SlugOptions;
  if (cubicSubdivisions === undefined) return undefined;
  if (
    !Number.isSafeInteger(cubicSubdivisions) ||
    cubicSubdivisions < 1 ||
    cubicSubdivisions > SLUG_MAX_CUBIC_SUBDIVISIONS
  ) {
    throw new TypeError(
      `Slug cubicSubdivisions must be an integer from 1 to ${SLUG_MAX_CUBIC_SUBDIVISIONS}: ${String(cubicSubdivisions)}`,
    );
  }
  return { cubicSubdivisions };
}
