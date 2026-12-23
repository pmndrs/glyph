import { d, type TgpuRoot, type TgpuBindGroup, type TgpuRenderPass } from 'typegpu';
import type { GlyphConfig, GlyphHandle, GlyphRoot, RasterFormatMetadata } from '../index.js';
import { defineGlyphConfig } from '../config/glyph.js';
import { validatingInput } from '../glyph-error.js';
import { bitmap, normalizeBitmapFilter } from '../raster/bitmap.js';
import { msdf } from '../raster/msdf.js';
import { slug } from '../raster/slug.js';
import { codecDescriptor } from './internal/codec.js';
import { TypeGpuHost, TypeGpuTransform, type TypeGpuBuffer, type TypeGpuDrawRange } from './internal/host.js';
import { createResource, type TypeGpuResource } from './internal/resources.js';
import { RenderFailures } from '../render-failures.js';
import {
  createText,
  type TypeGpuFontSelection,
  type TypeGpuRasterFormat,
  type TypeGpuText,
  type TypeGpuTextOptions,
  type TypeGpuTextPublication,
} from './text.js';

/** Vertex-stage callback: top-left, y-down logical pixels (including text.position) to homogeneous clip coordinates.
 * May capture TypeGPU resources. Slug estimates its antialiasing footprint from nearby positions, and MSDF sizes the
 * one-pixel margin of its ink-trimmed quads from the corners of each glyph cell; matrix projections are exact for both,
 * while nonlinear deformations use a local approximation.
 *
 * In a config created with `glyphInfo: true` the callback is also told which glyph the vertex belongs to.
 * `glyphIndex` is the glyph's index in its text's layout order: the index `TypeGpuText.glyphs()` reports it at,
 * counting every glyph of the text across lines, fonts and formats, blank ones included; glyphs of a right-to-left
 * run count in the order they are drawn and a ligature is one glyph. It is a position, not an identity: an edit before
 * a glyph shifts it. `glyphOrigin` is the glyph's pen origin on its baseline in the pixels of `position`:
 * `glyphs().x[glyphIndex]`, `glyphs().y[glyphIndex]` moved by the anchor and `text.position`, so `position.xy -
 * glyphOrigin` is the vertex's offset from its own glyph. Without `glyphInfo` neither is passed.
 *
 * Decoration lines are placed by the same callback. A line is one rectangle per run of glyphs it decorates: the
 * vertices of its inline start are passed the first of those glyphs' index and those of its inline end the last one's,
 * all with the first glyph's origin, so it follows its two end glyphs and stays straight between them.
 */
export type TypeGpuPositionTransform = (
  position: d.v3f,
  viewport: d.v2f,
  glyphIndex: number,
  glyphOrigin: d.v2f,
) => d.v4f;
/** Fragment-stage callback: straight RGBA after raster coverage, plus WebGPU fragment position (physical pixels).
 * Preserve color.a to retain glyph edges. May capture TypeGPU resources; runs for fill, outline, and shadow together.
 * MSDF runs it only within a glyph's reach (ink box, one screen pixel, outline and shadow), not over its whole atlas
 * cell, so it cannot paint where the glyph has no coverage.
 *
 * In a config created with `glyphInfo: true` it receives the `glyphIndex` and `glyphOrigin` of
 * {@link TypeGpuPositionTransform} for the glyph the fragment belongs to; the origin stays in logical pixels. A
 * decoration line's fragments receive the index interpolated between its two ends and rounded to a whole one.
 */
export type TypeGpuColorTransform = (
  color: d.v4f,
  fragmentPosition: d.v4f,
  glyphIndex: number,
  glyphOrigin: d.v2f,
) => d.v4f;

export interface TypeGpuConfigOptions {
  /** Caller-owned TypeGPU root. Disposing Glyph leaves this root and its device alive. */
  readonly root: TgpuRoot;
  /**
   * Color attachment format of the passes used with draw(). Text is written as linear color, so give an sRGB format,
   * such as `bgra8unorm-srgb`, for the colors a style names; a plain format shows them darker. A canvas takes one
   * through its context's `viewFormats` and a view of its current texture in that format.
   */
  readonly format: GPUTextureFormat;
  readonly sampleCount?: 1 | 4;
  /** Optional depth state. The caller must supply a matching depth attachment in draw(). */
  readonly depthStencil?: GPUDepthStencilState;
  /** Optional 'use gpu' function replacing the default 2D pixel projection. Fixed for this config's lifetime. */
  readonly transformPosition?: TypeGpuPositionTransform;
  /** Optional 'use gpu' function transforming the final fragment color. Fixed for this config's lifetime. */
  readonly transformColor?: TypeGpuColorTransform;
  /**
   * Publishes each glyph's layout index and pen origin and passes them to `transformPosition` and `transformColor`
   * as their third and fourth arguments. Off by default: the two values are 16 more bytes per glyph that the engine
   * gathers and this renderer uploads for every text of the config, and its programs gain one vertex input and two
   * flat varyings. A config without it compiles the programs it would without glyph info, and a callback that
   * declares the glyph parameters there throws.
   */
  readonly glyphInfo?: boolean;
  readonly defaultFontFormat?: 'bitmap' | 'msdf' | 'slug';
  /**
   * What the GPU atlas keeps of an MSDF font. `'msdf'` (default) keeps all four channels. `'sdf'` keeps only the
   * true distance: a quarter of the atlas memory, with corners rounded where the multi-channel field keeps them
   * sharp (visible at large sizes). Either way only glyphs that have been drawn are resident.
   */
  readonly msdfAtlas?: 'msdf' | 'sdf';
  /**
   * How every Bitmap text of the config samples its strike pages. `'linear'` (default) interpolates neighbouring
   * texels, so a strike drawn at another size or between pixels stays smooth. `'nearest'` reads the nearest texel,
   * with no interpolation and no mipmaps, for pixel-art fonts drawn scaled or off the pixel grid. The strike chosen
   * for a size is the same under both. Only the pages' sampler differs; the WGSL does not.
   */
  readonly bitmapFilter?: 'linear' | 'nearest';
}
export interface TypeGpuFontFormats {
  readonly bitmap: typeof bitmap;
  readonly msdf: typeof msdf;
  readonly slug: typeof slug;
}
/** Reusable draw bindings for a TypeGPU text root. The originating handle owns the text and its lifetime. */
export interface TypeGpuDraw {
  /** Returns a new draw view; the last group for a layout wins. Does not mutate this view or own caller resources. */
  with(bindGroup: TgpuBindGroup): TypeGpuDraw;
  /**
   * Records current accepted text with these bindings. Never submits or ends the caller-owned pass. After
   * recording, throws once what the root's texts failed with since its last draw: a refused paragraph or an
   * exception from a layout callback (an `AggregateError` when there are several). A failed text records nothing
   * until its input changes.
   */
  draw(
    pass: TgpuRenderPass | GPURenderPassEncoder,
    viewport: { readonly width: number; readonly height: number },
  ): void;
}
export interface TypeGpuRoot<Format extends RasterFormatMetadata = TypeGpuRasterFormat> extends GlyphRoot, TypeGpuDraw {
  createText<Selection extends TypeGpuFontSelection<Format>>(
    options: TypeGpuTextOptions<Selection>,
  ): TypeGpuText<Selection>;
}
export type TypeGpuHandle<Format extends RasterFormatMetadata = TypeGpuRasterFormat> = GlyphHandle<TypeGpuRoot<Format>>;
export type TypeGpuGlyphConfig<Format extends RasterFormatMetadata = TypeGpuRasterFormat> = GlyphConfig<
  TypeGpuRoot<Format>,
  TypeGpuHost,
  TypeGpuResource,
  TypeGpuBuffer,
  TypeGpuDrawRange,
  object,
  TypeGpuTransform,
  TypeGpuFontFormats
>;

function createDraw(host: TypeGpuHost, failures: RenderFailures, bindGroups: readonly TgpuBindGroup[]): TypeGpuDraw {
  return {
    with(bindGroup) {
      return createDraw(host, failures, [
        ...bindGroups.filter((group) => group.layout !== bindGroup.layout),
        bindGroup,
      ]);
    },
    draw(pass, viewport) {
      host.draw(pass, viewport.width, viewport.height, bindGroups);
      failures.throwFound();
    },
  };
}

/**
 * A renderer integration using the shared bitmap, MSDF, and Slug shader functions. To draw another raster format, name
 * it as `Added` and override `fonts`, `encode` and `device.resource` of the config, each calling the part it replaces.
 */
export function defineTypeGpuConfig<Added extends RasterFormatMetadata = never>(
  options: TypeGpuConfigOptions,
): TypeGpuGlyphConfig<TypeGpuRasterFormat | Added> {
  if (options.msdfAtlas !== undefined && options.msdfAtlas !== 'msdf' && options.msdfAtlas !== 'sdf') {
    throw new TypeError('TypeGPU config msdfAtlas must be "msdf" or "sdf"');
  }
  // Validated here; the Bitmap resource reads the option when it creates its page sampler.
  normalizeBitmapFilter(options.bitmapFilter, 'TypeGPU config');
  const glyphInfo = options.glyphInfo ?? false;
  if (typeof glyphInfo !== 'boolean') throw new TypeError('TypeGPU config glyphInfo must be a boolean');
  if (!glyphInfo) {
    for (const name of ['transformPosition', 'transformColor'] as const) {
      // Such a callback would be called with two arguments and compile against the missing ones.
      if ((options[name]?.length ?? 0) > 2) {
        throw new TypeError(
          `TypeGPU config ${name} declares glyph parameters, which the config does not publish; create it with glyphInfo: true`,
        );
      }
    }
  }
  return defineGlyphConfig({
    fonts: { default: options.defaultFontFormat ?? 'msdf', formats: { bitmap, msdf, slug } },
    encode: ({ ids }) => ({ descriptor: codecDescriptor(ids, glyphInfo) }),
    device: {
      resource: (host, { format, payload }) => createResource(host.options, format, payload),
      buffer: (host, input) => host.createBuffer(input),
      write: (host, buffer, byteOffset, bytes) => host.write(buffer, byteOffset, bytes),
      transform: (host, transform, index) => host.place(transform, index),
      draw: (_host, input): TypeGpuDrawRange => ({ input, dispose: () => undefined }),
      order: (host, draws) => host.order(draws),
      finish: (host) => host.finish(),
    },
    root: {
      create(context) {
        const host = new TypeGpuHost(options);
        const texts = new Map<Pick<TypeGpuText, 'dispose'>, Omit<TypeGpuTextPublication, 'text'>>();
        const failures = new RenderFailures();
        let disposed = false;
        const dispose = (): void => {
          if (disposed) return;
          disposed = true;
          for (const text of texts.keys()) text.dispose();
          texts.clear();
          failures.clear();
          host.dispose();
        };
        try {
          return context.create(
            {
              createText<Selection extends TypeGpuFontSelection<TypeGpuRasterFormat | Added>>(
                textOptions: TypeGpuTextOptions<Selection>,
              ): TypeGpuText<Selection> {
                if (disposed) throw new Error('TypeGPU root is disposed');
                // A CPU-side offset: the host uploads it when it next draws, so moving a Text needs no shape().
                const transform = new TypeGpuTransform(host.transformChanged);
                let text: TypeGpuText<Selection>;
                const publication = validatingInput([], () =>
                  createText(context.fonts!, context.services, transform, textOptions, failures, () => {
                    texts.delete(text);
                  }),
                );
                text = publication.text;
                texts.set(text, publication);
                return text;
              },
              ...createDraw(host, failures, []),
            },
            {
              boundary: host,
              dispose,
              shape: {
                prepared: () => {
                  for (const text of texts.values()) text.prepare();
                },
                layout: () => {
                  for (const text of [...texts.values()]) text.layout();
                },
                unchanged: () => {
                  for (const text of texts.values()) text.accepted();
                },
                rejected: () => {
                  for (const text of texts.values()) text.rejected();
                },
                accepted: () => {
                  let errors: Set<unknown> | undefined;
                  for (const text of texts.values()) {
                    try {
                      text.accepted();
                    } catch (error) {
                      (errors ??= new Set()).add(error);
                    }
                  }
                  if (errors?.size === 1) throw errors.values().next().value;
                  if (errors !== undefined) throw new AggregateError(errors, 'TypeGPU text acceptance failed');
                },
              },
            },
          );
        } catch (error) {
          dispose();
          throw error;
        }
      },
    },
  });
}
