import type { RasterFormatMetadata } from '../config/raster-format.js';
import type {
  Codec,
  GlyphBindingSet,
  GlyphConfig,
  GlyphCopy,
  GlyphCopyDestination,
  GlyphCopyRequest,
  GlyphHandle,
  GlyphRoot,
  GlyphRootCreateOptions,
  GlyphRootServices,
  GlyphTextController,
  SelectedGlyphConfig,
  TransformUpdate,
} from '../config/legacy-glyph.js';
import {
  ConfiguredRootServices,
  ConfiguredTextController,
  createGlyphHandle,
  type ConfiguredGlyphHandleInput,
  type RootServicesInput,
} from './configured-handle.js';
import { createGlyphPlanTarget, type GlyphPlanTarget } from './glyph-plan-target.js';

/** Makes a handle whose renderer replaces its display list: Three and PixiJS 3D, until they have device parts. */
export function createLegacyGlyphHandle<
  Root extends GlyphRoot,
  Bindings extends GlyphBindingSet,
  RendererResult,
  FontFormats extends object,
  Boundary,
  CodecValue extends Codec,
>(
  input: ConfiguredGlyphHandleInput,
  config: GlyphConfig<Root, Bindings, RendererResult, FontFormats, Boundary, CodecValue>,
): GlyphHandle<Root> {
  return createGlyphHandle(input, config, {
    services: (root) => new LegacyRootServices<Bindings, RendererResult, Boundary, CodecValue>(root, config),
    activate: (services, options: GlyphRootCreateOptions<Bindings, RendererResult, Boundary>, codec) =>
      services.activate(options, codec),
    createRoot: (context) => config.root.create(Object.freeze({ ...context, config })),
  });
}

class LegacyRootServices<Bindings extends GlyphBindingSet, RendererResult, Boundary, CodecValue extends Codec>
  extends ConfiguredRootServices<
    Bindings['materialInput'],
    Bindings['transformInput'],
    GlyphPlanTarget<Bindings, RendererResult>
  >
  implements GlyphRootServices<Bindings, RendererResult, Boundary>
{
  readonly #config: SelectedGlyphConfig<Bindings, RendererResult, Boundary, CodecValue>;
  #codec: CodecValue | undefined;

  constructor(input: RootServicesInput, config: SelectedGlyphConfig<Bindings, RendererResult, Boundary, CodecValue>) {
    super(input);
    this.#config = config;
  }

  activate(options: GlyphRootCreateOptions<Bindings, RendererResult, Boundary>, codec: CodecValue): void {
    this.#codec = codec;
    const target = createGlyphPlanTarget({
      config: this.#config,
      codec,
      boundary: options.boundary,
      ...(options.defaultRenderer === undefined ? {} : { defaultRenderer: options.defaultRenderer }),
      materialInput: (binding) => this.materialInput(binding),
      transformInput: (binding) => this.transformInput(binding),
    });
    this.activateTarget(target, options.shape, () => options.shape?.accepted?.(target.lastResult));
  }

  syncTransforms(updates?: readonly TransformUpdate<Bindings['transform']>[]): void {
    this.target.syncTransforms(updates);
  }

  copy<Format extends RasterFormatMetadata>(
    text: GlyphTextController<Format, Bindings['materialInput'], Bindings['transformInput']>,
    request: GlyphCopyRequest,
    destination: GlyphCopyDestination<Bindings, RendererResult, Boundary>,
  ): GlyphCopy<RendererResult> {
    this.assertTextCall();
    if (!(text instanceof ConfiguredTextController) || !text.belongsTo(this)) {
      throw new TypeError('Glyph copy source must be a live Text controller from this root');
    }
    const releaseCopy = this.retainCopy();
    let target: GlyphPlanTarget<Bindings, RendererResult>;
    try {
      target = createGlyphPlanTarget({
        config: this.#config,
        codec: this.#codec!,
        boundary: destination.boundary,
        defaultRenderer: destination.renderer,
        materialInput: (binding) => this.materialInput(binding),
        transformInput: (binding) => this.transformInput(binding),
      });
    } catch (error) {
      releaseCopy();
      throw error;
    }
    let accepted;
    try {
      accepted = request.kind === 'glyphs' ? text.copyGlyphs(request.stableIds, target) : text.copyDecorations(target);
    } catch (error) {
      try {
        target.dispose();
      } finally {
        releaseCopy();
      }
      throw error;
    }
    if (!accepted.accepted) {
      try {
        target.dispose();
      } finally {
        releaseCopy();
      }
      throw accepted.error;
    }
    let disposed = false;
    return Object.freeze({
      result: target.lastResult,
      syncTransforms: () => target.syncTransforms(),
      dispose: () => {
        if (disposed) return;
        disposed = true;
        try {
          target.dispose();
        } finally {
          releaseCopy();
        }
      },
    });
  }
}
