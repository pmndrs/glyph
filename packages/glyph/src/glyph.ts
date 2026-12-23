import {
  createGlyphEngine,
  prepareGlyphEngine,
  recoverGlyphEngine,
  shapeGlyphEngine,
  type GlyphEngine,
  type GlyphEngineOptions,
} from './glyph-engine.js';
import type { Codec, GlyphConfig, GlyphHandle, GlyphOwned, GlyphRoot } from './config/glyph.js';
import type { GlyphBindingSet, GlyphConfig as LegacyGlyphConfig } from './config/legacy-glyph.js';
import { createConfiguredGlyphHandle } from './internal/configured-handle.js';

/** @internal Canonical inspection access for the built-in integration, absent from published entry points. */
export { configuredTextInspection } from './internal/configured-handle.js';
import {
  createFontFace,
  FontFaceHandleStore,
  type FontFace,
  type FontFaceConfig,
  type FontFaceDeclaredFormat,
  type FontFaceSource,
} from './font-face.js';
import { glyphFontLibrary as processFontLibrary, type FontLibrary } from './loader.js';

export interface Glyph {
  /** Whether an `init()` has succeeded. It stays true while an engine that stopped is restarted. */
  readonly initialized: boolean;
  /**
   * Starts the engine once. Callers during an attempt share its promise. An attempt that rejects (a failed Wasm
   * request, compilation or ABI check) is forgotten, so the next call starts a new attempt with that call's options;
   * the rejected promise stays rejected. Once an attempt succeeds every call returns its fulfilled promise.
   *
   * An engine that stops later (a `GlyphError` with `code: 'engine-failed'`) restarts itself. While it does, `init()` returns the restart
   * in flight; if that fails, the next `init()` tries it again, with the module the engine started from. Handles, fonts
   * and texts stay valid, and a dirty text is drawn by the next render.
   */
  init(options?: GlyphEngineOptions): Promise<void>;
  /**
   * Prepares every text a setter left dirty, across all handles, in one engine call, without publishing, and
   * keeps each one's measurement so a following `measure()` does not enter the engine again. Call it before
   * reading many texts between frames; `shape()` and every read prepare on their own otherwise.
   */
  prepare(): void;
  /** Prepares whatever is still dirty, then publishes every dirty root to its renderer. */
  shape(): void;
  handle<
    Root extends GlyphRoot,
    Boundary,
    Resource extends GlyphOwned,
    Buffer extends GlyphOwned,
    Draw extends GlyphOwned,
    Material,
    Transform,
    FontFormats extends object,
    CodecValue extends Codec,
  >(
    name: string,
    config: GlyphConfig<Root, Boundary, Resource, Buffer, Draw, Material, Transform, FontFormats, CodecValue>,
  ): GlyphHandle<Root>;
  /** Three and PixiJS 3D, until they have device parts. */
  handle<
    Root extends GlyphRoot,
    Bindings extends GlyphBindingSet,
    RendererResult,
    FontFormats extends object,
    Boundary,
    CodecValue extends Codec,
  >(
    name: string,
    config: LegacyGlyphConfig<Root, Bindings, RendererResult, FontFormats, Boundary, CodecValue>,
  ): GlyphHandle<Root>;
  fontFace(source: FontFaceSource): FontFace<never>;
  fontFace(source: FontFaceSource, config: FontFaceConfig<never>): FontFace<never>;
  fontFace<const Declaration>(
    source: FontFaceSource,
    config: FontFaceConfig<Declaration> & { readonly format: Declaration },
  ): FontFace<FontFaceDeclaredFormat<Declaration>>;
}

/** The parts a device must have, and those it may leave out. */
const DEVICE_PARTS = {
  resource: true,
  buffer: true,
  write: true,
  draw: true,
  order: true,
  transform: false,
  finish: false,
};

function assertDevice(device: Partial<Record<keyof typeof DEVICE_PARTS, unknown>> | null | undefined): void {
  if (typeof device !== 'object' || device === null) throw new TypeError('GlyphConfig.device must be an object');
  for (const [part, required] of Object.entries(DEVICE_PARTS)) {
    const value = device[part as keyof typeof DEVICE_PARTS];
    if (typeof value !== 'function' && (required || value !== undefined)) {
      throw new TypeError(`GlyphConfig.device.${part} must be a function`);
    }
  }
}

class GlyphRuntime implements Glyph {
  readonly #handles = new Map<string, GlyphHandle>();
  readonly fontLibrary: FontLibrary;
  #engine: GlyphEngine | undefined;
  /**
   * Whether a renderer's frame was prepared and not yet published. Only a frame's own preparation sets it: an
   * explicit `prepare()` is for reading, and must not make a later frame hold text it never saw.
   */
  #preparedSinceShape = false;
  #initializing: Promise<void> | undefined;
  readonly #firstEngine = Promise.withResolvers<void>();

  constructor(fontLibrary: FontLibrary) {
    this.fontLibrary = fontLibrary;
  }

  get initialized(): boolean {
    return this.#engine !== undefined;
  }

  init(options: GlyphEngineOptions = {}): Promise<void> {
    const recovery = this._recovery();
    if (recovery !== undefined) return recovery;
    if (this.#initializing !== undefined) return this.#initializing;
    const initializing: Promise<void> = createGlyphEngine(options).then(
      (engine) => {
        this.#engine = engine;
        this.#firstEngine.resolve();
      },
      (error: unknown) => {
        // A failed attempt is forgotten, so the next call starts a new one with its own options. The promise already
        // handed out stays rejected, and rethrowing here keeps its rejection exactly as unhandled as before.
        if (this.#initializing === initializing) this.#initializing = undefined;
        throw error;
      },
    );
    this.#initializing = initializing;
    return initializing;
  }

  handle<
    Root extends GlyphRoot,
    Boundary,
    Resource extends GlyphOwned,
    Buffer extends GlyphOwned,
    Draw extends GlyphOwned,
    Material,
    Transform,
    FontFormats extends object,
    CodecValue extends Codec,
  >(
    name: string,
    config: GlyphConfig<Root, Boundary, Resource, Buffer, Draw, Material, Transform, FontFormats, CodecValue>,
  ): GlyphHandle<Root>;
  handle<
    Root extends GlyphRoot,
    Bindings extends GlyphBindingSet,
    RendererResult,
    FontFormats extends object,
    Boundary,
    CodecValue extends Codec,
  >(
    name: string,
    config: LegacyGlyphConfig<Root, Bindings, RendererResult, FontFormats, Boundary, CodecValue>,
  ): GlyphHandle<Root>;
  handle<
    Root extends GlyphRoot,
    Boundary,
    Resource extends GlyphOwned,
    Buffer extends GlyphOwned,
    Draw extends GlyphOwned,
    Material,
    Transform,
    FontFormats extends object,
    CodecValue extends Codec,
    Bindings extends GlyphBindingSet,
    RendererResult,
  >(
    name: string,
    config:
      | GlyphConfig<Root, Boundary, Resource, Buffer, Draw, Material, Transform, FontFormats, CodecValue>
      | LegacyGlyphConfig<Root, Bindings, RendererResult, FontFormats, Boundary, CodecValue>,
  ): GlyphHandle<Root> {
    const engine = this.#engine;
    if (engine === undefined) throw new Error('await glyph.init() before creating a Glyph handle');
    if (typeof name !== 'string' || name.trim().length === 0) {
      throw new TypeError('Glyph handle name must be a nonempty string');
    }
    if (typeof config !== 'object' || config === null || Array.isArray(config)) {
      throw new TypeError('Glyph handle config must be a GlyphConfig object');
    }
    if (typeof config.encode !== 'function') throw new TypeError('GlyphConfig.encode must be a function');
    if (typeof config.root !== 'object' || config.root === null || typeof config.root.create !== 'function') {
      throw new TypeError('GlyphConfig.root must define create');
    }
    if (!('legacyHandle' in config)) assertDevice(config.device);
    if (config.fonts !== undefined) {
      if (
        typeof config.fonts !== 'object' ||
        config.fonts === null ||
        typeof config.fonts.default !== 'string' ||
        typeof config.fonts.formats !== 'object' ||
        config.fonts.formats === null
      ) {
        throw new TypeError('GlyphConfig.fonts needs a default key and format map');
      }
    }
    if (this.#handles.has(name)) throw new Error(`Glyph handle ${JSON.stringify(name)} already exists`);

    const fonts =
      config.fonts === undefined ? undefined : new FontFaceHandleStore(config.fonts.formats, config.fonts.default);
    const context = Object.freeze({
      name,
      engine,
      fonts,
      released: (released: GlyphHandle): void => {
        if (this.#handles.get(name) === released) this.#handles.delete(name);
        fonts?.dispose();
      },
    });

    const handle = (() => {
      try {
        return 'legacyHandle' in config
          ? config.legacyHandle(context, config)
          : createConfiguredGlyphHandle(context, config);
      } catch (error) {
        fonts?.dispose();
        throw error;
      }
    })();
    this.#handles.set(name, handle);
    return handle;
  }

  prepare(): void {
    const engine = this.#engine;
    if (engine === undefined) throw new Error('await glyph.init() before calling glyph.prepare()');
    prepareGlyphEngine(engine);
  }

  /** @internal */
  get _starting(): boolean {
    return this.#engine === undefined && this.#initializing !== undefined;
  }

  /** @internal */
  get _started(): Promise<void> {
    return this.#firstEngine.promise;
  }

  /** @internal */
  _recovery(): Promise<void> | undefined {
    return this.#engine === undefined ? undefined : recoverGlyphEngine(this.#engine);
  }

  /** @internal */
  _prepareFrame(): void {
    const engine = this.#engine;
    if (engine === undefined) return;
    this.#preparedSinceShape = true;
    prepareGlyphEngine(engine, false);
  }

  /** @internal */
  _publishFrame(): void {
    const engine = this.#engine;
    if (engine === undefined) return;
    const prepared = this.#preparedSinceShape;
    this.#preparedSinceShape = false;
    shapeGlyphEngine(engine, prepared);
  }

  shape(): void {
    const engine = this.#engine;
    if (engine === undefined) throw new Error('await glyph.init() before calling glyph.shape()');
    this.#preparedSinceShape = false;
    shapeGlyphEngine(engine);
  }

  fontFace(source: FontFaceSource): FontFace<never>;
  fontFace(source: FontFaceSource, config: FontFaceConfig<never>): FontFace<never>;
  fontFace<const Declaration>(
    source: FontFaceSource,
    config: FontFaceConfig<Declaration> & { readonly format: Declaration },
  ): FontFace<FontFaceDeclaredFormat<Declaration>>;
  fontFace(source: FontFaceSource, config: FontFaceConfig = {}): FontFace {
    return createFontFace(this.fontLibrary, source, config);
  }
}

interface GlyphHotData {
  glyphRuntime?: GlyphRuntime;
}

interface GlyphHotContext {
  readonly data: GlyphHotData;
  dispose(callback: (data: GlyphHotData) => void): void;
}

/** The process-local Glyph runtime. */
const hot = (import.meta as ImportMeta & { readonly hot?: GlyphHotContext }).hot;
const glyphRuntime = hot?.data.glyphRuntime ?? new GlyphRuntime(processFontLibrary());
hot?.dispose((data) => {
  data.glyphRuntime = glyphRuntime;
});
export const glyph: Glyph = glyphRuntime;

/**
 * @internal Publishes for a renderer's frame. If {@link prepareGlyphFrame} already ran for this frame, its
 * layout phase is over: what became dirty since is prepared and published, except a text with a layout callback
 * whose layout changed, which is drawn by the next frame, after its callback. Otherwise this is `glyph.shape()`.
 */
export function publishGlyphFrame(): void {
  glyphRuntime._publishFrame();
}

/**
 * @internal Prepares for a renderer's frame: what `glyph.prepare()` does, except that only the texts someone
 * will read have their summary returned. An explicit `glyph.prepare()` is for a caller about to read them all.
 */
export function prepareGlyphFrame(): void {
  glyphRuntime._prepareFrame();
}

/** @internal Whether an attempt to start the engine is in flight, which `glyph.init()` would join. */
export function isGlyphStarting(): boolean {
  return glyphRuntime._starting;
}

/** @internal Fulfills once any `glyph.init()` succeeds, however many failed before it. It never rejects. */
export function glyphStarted(): Promise<void> {
  return glyphRuntime._started;
}

/** @internal The restart that makes a stopped engine answer again, or `undefined` while it answers or never started. */
export function recoverGlyph(): Promise<void> | undefined {
  return glyphRuntime._recovery();
}
