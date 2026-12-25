import * as THREE from 'three/webgpu';

import {
  defineGlyphSchema,
  type GlyphBindingSet,
  type GlyphBatchBindingInput,
  type GlyphBufferBindingInput,
  type GlyphConfigFor,
  type GlyphHandle,
  type GlyphInstanceSpanBindingInput,
  type GlyphRootInstanceBindingInput,
  type GlyphSchema,
  type Codec,
} from '../config/glyph.js';
import type { CodecProgram } from '../config/codec.js';
import type { PortableResource } from '../config/resources.js';
import { bitmap } from '../raster/bitmap.js';
import { msdf } from '../raster/msdf.js';
import { slug } from '../raster/slug.js';
import type { ThreeTransformMode } from './codec.js';
import type { ThreeRootContext, ThreeTextMaterial } from './material.js';
import type { ThreePublicationBoundary } from './internal/publication-boundary.js';
import { inheritThreeBatchScope } from './internal/batch-scope.js';
import type { ThreeRoot, ThreeRootOptions } from './text.js';

export interface ThreeProgramBinding {
  readonly kind: 'three-program';
  readonly program: CodecProgram;
}

export interface ThreeBufferBinding {
  readonly kind: 'three-buffer';
  readonly input: GlyphBufferBindingInput<ThreeProgramBinding>;
}

export interface ThreeInstanceSpanBinding {
  readonly kind: 'three-instance-span';
  readonly input: GlyphInstanceSpanBindingInput<ThreeResolvedResourceBinding, ThreeBufferBinding, ThreeProgramBinding>;
}

export interface ThreeBatchBinding {
  readonly kind: 'three-batch';
  readonly input: GlyphBatchBindingInput<
    ThreeResolvedResourceBinding,
    ThreeBufferBinding,
    ThreeProgramBinding,
    ThreeResolvedMaterialBinding,
    ThreeInstanceSpanBinding
  >;
}

export interface ThreeInstanceBinding {
  readonly kind: 'three-instance';
  readonly input: GlyphRootInstanceBindingInput<
    ThreeResolvedResourceBinding,
    ThreeBufferBinding,
    ThreeProgramBinding,
    ThreeResolvedMaterialBinding,
    THREE.Object3D,
    ThreeInstanceSpanBinding
  >;
}

export interface ThreePortableResource {
  readonly format: string;
  readonly resourceName: string;
  readonly resources: ReadonlyMap<string, PortableResource>;
}

export type ThreeResolvedResourceBinding = ThreePortableResource;

/** Renderer-facing material selection after Text/TextGroup scene properties have been resolved. */
export interface ThreeMaterialBinding {
  readonly material: ThreeTextMaterial | undefined;
  readonly pixelSnapping: boolean;
  readonly renderOrder: number;
}

export interface ThreeResolvedMaterialBinding extends ThreeMaterialBinding {
  readonly root: ThreeRootContext;
}

export interface ThreeBindings extends GlyphBindingSet {
  readonly resource: ThreeResolvedResourceBinding;
  readonly buffer: ThreeBufferBinding;
  readonly program: ThreeProgramBinding;
  readonly material: ThreeResolvedMaterialBinding;
  readonly transform: THREE.Object3D;
  readonly batch: ThreeBatchBinding;
  readonly instance: ThreeInstanceBinding;
  readonly instanceSpan: ThreeInstanceSpanBinding;
  readonly materialInput: ThreeMaterialBinding;
  readonly transformInput: THREE.Object3D;
}

/** Callable Three handle. Its direct factories delegate to the one anonymous root. */
export type ThreeHandle = GlyphHandle<ThreeRoot>;

export interface ThreeConfigOptions extends ThreeRootOptions {
  readonly transformMode?: ThreeTransformMode;
  readonly defaultFontFormat?: keyof ThreeFontFormats;
  /** Renderer-wide fallback after span, Text, TextGroup, and root material selection. */
  readonly material?: ThreeTextMaterial;
  /**
   * What the GPU atlas keeps of an MSDF font. `'msdf'` (default) keeps all four channels. `'sdf'` keeps only the
   * true distance: a quarter of the atlas memory, with corners rounded where the multi-channel field keeps them
   * sharp (visible at large sizes).
   */
  readonly msdfAtlas?: 'msdf' | 'sdf';
  /**
   * Steadies small MSDF text that moves, as in a 3D scene or VR, with less shimmer. Still text gets softer, and a pixel
   * takes up to four more samples. Off by default: still text is sharper without it, and an app that supersamples its
   * scene does not need it. Between one and two atlas texels per screen pixel the fill fades from the RGB median to true
   * distance, and the samples fade into fill and outline coverage. Text facing the viewer at or above the atlas size
   * keeps the single center sample; larger text seen at a steep angle can still be filtered. A shadow keeps one sample.
   */
  readonly msdfMinification?: boolean;
  /**
   * How every Bitmap text of the handle samples its strike pages. `'linear'` (default) interpolates neighbouring
   * texels, so a strike drawn at another size or between pixels stays smooth. `'nearest'` reads the nearest texel,
   * with no interpolation and no mipmaps, for pixel-art fonts drawn scaled or off the pixel grid. The strike chosen
   * for a size is the same under both, and the filter is independent of `pixelSnapping`: a strike drawn at its own
   * size on the pixel grid reads the same texels either way. The pages carry the filter, so `'linear'` compiles the
   * programs it always has; for `'nearest'` pages Three's WebGPU backend reads the texel with `textureLoad` instead
   * of a sampler, and WebGL2 samples them through a nearest sampler.
   */
  readonly bitmapFilter?: 'linear' | 'nearest';
  /**
   * Publishes each glyph's layout index and pen origin, which a text material reads as `glyphIndex` and `glyphOrigin`.
   * Off by default, and a material of a handle without it throws when it reads either: the two values are one record of 16
   * bytes per glyph that the engine gathers and this renderer keeps for every text of the handle, whatever its
   * material. Only a material that reads them uploads the record to the GPU, as one more vertex-stage storage buffer
   * (8 at most, for MSDF in indexed transform mode: WebGPU's default limit). The index travels as a float, exact up
   * to 16,777,216 glyphs in one text. A decoration rectangle carries the same record for the glyphs it runs under
   * (16 bytes per underline, overline or line-through of a run on a line), and a material's decoration context then
   * has `glyphIndex` and `glyphOrigin` too.
   */
  readonly glyphInfo?: boolean;
  /**
   * The most UTF-16 units one Text may hold; assigning more throws from the setter. Defaults to 65,536, which
   * keeps one paragraph under roughly a hundred megabytes of engine memory.
   */
  readonly maxTextUnits?: number;
}

export interface ThreeFontFormats {
  readonly bitmap: typeof bitmap;
  readonly msdf: typeof msdf;
  readonly slug: typeof slug;
}

/** Exact public Codec value created once for one Three handle. */
export type ThreeCodec = Codec;

export const ThreeFontFormats: ThreeFontFormats = Object.freeze({ bitmap, msdf, slug });

export const ThreeSchema: GlyphSchema<ThreeBindings, ThreePublicationBoundary> = defineGlyphSchema({
  preservesHostTopology: true,
  program: (_root, program) => Object.freeze({ kind: 'three-program', program }),
  buffer: (_root, input) => Object.freeze({ kind: 'three-buffer', input }),
  material: (root, binding) => {
    const resolved = Object.freeze({ ...binding, material: binding.material ?? root.material, root: root.root });
    inheritThreeBatchScope(binding, resolved);
    return resolved;
  },
  transform: (root, object, recordIndex) => root.objectForTransform?.(recordIndex, object) ?? object,
  batch: (_root, input) => Object.freeze({ kind: 'three-batch', input }),
  instance: (_root, input) => Object.freeze({ kind: 'three-instance', input }),
  instanceSpan: (_root, input) => Object.freeze({ kind: 'three-instance-span', input }),
});

export type ThreeGlyphConfig = GlyphConfigFor<typeof ThreeSchema, ThreeRoot, void, ThreeCodec, ThreeFontFormats>;
