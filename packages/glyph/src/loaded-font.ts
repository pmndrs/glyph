import { DEV } from './internal/dev.js';

import type { Font, FontMetrics, RegisteredFont } from './font.js';
import {
  assertFontFaceLive,
  isFontFaceSelection,
  type FontFaceFormat,
  type FontFaceRasterOf,
  type FontFaceSelection,
} from './font-face.js';
import type { RegisteredRaster, RasterKindOf } from './raster.js';
import type { RasterDataOf, RasterFormatMetadata } from './config/raster-format.js';
import type { CompiledRasterFont } from './config/raster.js';
import {
  bindRasterFormatCompiler,
  type BoundRasterFontCompiler,
  type RasterFontCompileInput,
  type RasterFormatCompilerWitness,
} from './internal/raster-format-compiler.js';
import { rasterCodecFontCompilerInstalled } from './internal/raster-codec-registry.js';
import { CodecIdScope } from './internal/render-id.js';

/** Portable application selection accepted by renderer-neutral text APIs. */
export type FontSelection<Format extends RasterFormatMetadata> = Font<Format> | FontStack<Format, Font<Format>>;

/** A FontFace selection in a position whose raster format is `Format`. */
type FontFaceMember<Format extends RasterFormatMetadata> = FontFaceSelection<FontFaceFormat<Format> | undefined>;

/**
 * @internal A {@link FontSelection}, or a stack mixing Fonts and FontFace selections. Each FontFace resolves to a Font
 * leased from the handle the text naming it binds to.
 */
export type FontSelectionInput<Format extends RasterFormatMetadata> =
  | FontSelection<Format>
  | FontStack<Format, Font<Format> | FontFaceMember<Format>>;

/** @internal {@link FontSelectionInput} or one FontFace selection: what a span and a text update accept. */
export type FontFaceSelectionInput<Format extends RasterFormatMetadata> =
  | FontSelectionInput<Format>
  | FontFaceMember<Format>;

/** @internal The raster format a Font, FontFace selection, or stack of either draws with. */
export type FontSelectionInputRaster<Selection> =
  Selection extends FontStack<infer Format, Font<RasterFormatMetadata> | FontFaceSelection>
    ? Format
    : Selection extends Font<infer Format>
      ? Format
      : FontFaceRasterOf<Selection>;

/**
 * Ordered immutable fonts used for shaping fallback within one text instance. A member may be a FontFace selection,
 * which resolves to a Font leased from the handle a text binds to.
 */
export interface FontStack<
  Format extends RasterFormatMetadata,
  Member extends Font<RasterFormatMetadata> | FontFaceSelection = Font<Format>,
> {
  readonly fonts: readonly [Member, ...Member[]];
}

interface ImmutableFontBacking {
  readonly font: RegisteredFont;
  leases: number;
  released: boolean;
}

export interface ImmutableFontVariant<Format extends RasterFormatMetadata> {
  readonly backing: ImmutableFontBacking;
  readonly format: Format;
  readonly raster: RegisteredRaster<RasterKindOf<Format>>;
  readonly data: RasterDataOf<Format>;
  readonly compileRaster: BoundRasterFontCompiler;
  readonly releaseData: () => void;
  readonly releaseListeners: Set<() => void>;
  leases: number;
  released: boolean;
}

interface ImmutableFontState {
  readonly release: () => void;
  readonly disposeListeners: Set<() => void>;
  disposed: boolean;
}

const immutableFontStacks = new WeakSet<object>();
/** Stacks naming at least one FontFace selection: authentic, but not bindable until a handle resolves them. */
const fontFaceStacks = new WeakSet<object>();
const immutableFontFinalizer = new FinalizationRegistry<ImmutableFontState>((state) => {
  disposeImmutableFontState(state);
});

/**
 * Creates and authenticates an ordered, duplicate-free font stack. A member may be a FontFace selection: a text that
 * names the stack leases that face's Font from its own handle when it binds, so the face must be loaded by then.
 */
export function createFontStack<Primary extends Font<RasterFormatMetadata>>(
  primary: Primary,
): FontStack<Primary['raster'], Primary>;

export function createFontStack<
  Primary extends Font<RasterFormatMetadata>,
  const Fallback extends readonly Font<RasterFormatMetadata>[],
>(
  primary: Primary,
  ...fallback: Fallback
): FontStack<Primary['raster'] | Fallback[number]['raster'], Font<Primary['raster'] | Fallback[number]['raster']>>;

export function createFontStack<
  Primary extends Font<RasterFormatMetadata> | FontFaceSelection,
  const Fallback extends readonly (Font<RasterFormatMetadata> | FontFaceSelection)[],
>(
  primary: Primary,
  ...fallback: Fallback
): FontStack<FontSelectionInputRaster<Primary | Fallback[number]>, Primary | Fallback[number]>;

export function createFontStack(
  primary: Font<RasterFormatMetadata> | FontFaceSelection,
  ...fallback: readonly (Font<RasterFormatMetadata> | FontFaceSelection)[]
): FontStack<RasterFormatMetadata, Font<RasterFormatMetadata> | FontFaceSelection> {
  const fonts: [Font<RasterFormatMetadata> | FontFaceSelection, ...(Font<RasterFormatMetadata> | FontFaceSelection)[]] =
    [primary, ...fallback];
  const unique = new Set<object>();
  let faces = false;
  for (const font of fonts) {
    if (isFontFaceSelection(font)) faces = true;
    else {
      assertFontFaceLive(font);
      assertImmutableFont(font);
    }
    if (unique.has(font)) throw new TypeError('font stack cannot contain the same font more than once');
    unique.add(font);
  }
  const stack = Object.freeze({ fonts: Object.freeze(fonts) });
  (faces ? fontFaceStacks : immutableFontStacks).add(stack);
  return stack;
}

/** @internal Whether a value is an authentic stack that names a FontFace selection, which a handle must resolve. */
export function isFontFaceStack(
  value: unknown,
): value is FontStack<RasterFormatMetadata, Font<RasterFormatMetadata> | FontFaceSelection> {
  return typeof value === 'object' && value !== null && fontFaceStacks.has(value);
}

/** @internal Whether a value is a package-created Font lease, live or disposed. */
export function isImmutableFont(value: unknown): value is Font<RasterFormatMetadata> {
  return value instanceof FontImpl;
}

/** @internal Authenticate one immutable stack and prove every member is live at this call. */
export function immutableFontStackFonts<Format extends RasterFormatMetadata>(
  stack: FontStack<Format, Font<Format>>,
): readonly [Font<Format>, ...Font<Format>[]] {
  if (typeof stack !== 'object' || stack === null || !immutableFontStacks.has(stack)) {
    throw new TypeError('font stack was not created by this package');
  }
  for (const font of stack.fonts) assertImmutableFont(font);
  return stack.fonts;
}

/** @internal Authenticate a portable font selection and preserve its fallback order. */
export function immutableFontSelectionFonts<Format extends RasterFormatMetadata>(
  selection: FontSelection<Format>,
): readonly [Font<Format>, ...Font<Format>[]] {
  if (typeof selection !== 'object' || selection === null) throw new TypeError('font selection must be an object');
  if (isImmutableFontStack(selection)) return immutableFontStackFonts(selection);
  assertImmutableFont(selection);
  return [selection];
}

/** @internal Narrow a live package-owned Font or FontStack without accepting structural lookalikes. */
export function isImmutableFontSelection(value: unknown): value is FontSelection<RasterFormatMetadata> {
  if (typeof value !== 'object' || value === null) return false;
  if (immutableFontStacks.has(value)) return true;
  return value instanceof FontImpl && !value.disposed;
}

class FontImpl<Format extends RasterFormatMetadata> implements Font<Format> {
  readonly #variant: ImmutableFontVariant<Format>;
  readonly #state: ImmutableFontState;
  readonly metrics: FontMetrics;
  readonly glyphCount: number;
  readonly raster: Format;

  constructor(variant: ImmutableFontVariant<Format>) {
    retainImmutableFontVariant(variant);
    this.#variant = variant;
    this.metrics = variant.backing.font.metrics;
    this.glyphCount = variant.backing.font.glyphCount;
    this.raster = variant.format;
    this.#state = {
      release: () => releaseImmutableFontVariant(variant),
      disposeListeners: new Set(),
      disposed: false,
    };
    immutableFontFinalizer.register(this, this.#state, this);
  }

  get disposed(): boolean {
    return this.#state.disposed;
  }

  dispose(): void {
    immutableFontFinalizer.unregister(this);
    disposeImmutableFontState(this.#state);
  }

  variant(): ImmutableFontVariant<Format> {
    if (this.#state.disposed) throw new TypeError('font has been disposed');
    return this.#variant;
  }

  observeDispose(listener: () => void): () => void {
    if (this.#state.disposed) {
      listener();
      return () => undefined;
    }
    this.#state.disposeListeners.add(listener);
    return () => this.#state.disposeListeners.delete(listener);
  }
}

function disposeImmutableFontState(state: ImmutableFontState): void {
  if (state.disposed) return;
  state.disposed = true;
  for (const listener of state.disposeListeners) {
    try {
      listener();
    } catch (error) {
      reportDisposalFailure('notifying an immutable-font disposal observer', error);
    }
  }
  state.disposeListeners.clear();
  state.release();
}

/** @internal Observe explicit application disposal without wrapping the Font identity. */
export function observeImmutableFontDispose<Format extends RasterFormatMetadata>(
  font: Font<Format>,
  listener: () => void,
): () => void {
  return immutableFontImplementation(font).observeDispose(listener);
}

/** @internal Create the one backing state retained by all raster-format variants and leases. */
export function createImmutableFontBacking(font: RegisteredFont): ImmutableFontBacking {
  return { font, leases: 0, released: false };
}

/** @internal Create one raster-format-specific immutable value over a shared backing. */
export function createImmutableFontVariant<Format extends RasterFormatMetadata>(init: {
  readonly backing: ImmutableFontBacking;
  readonly format: Format &
    Pick<RasterFormatCompilerWitness<RasterDataOf<Format>>, typeof bindRasterFormatCompiler> & {
      dispose(data: RasterDataOf<Format>): void;
    };
  readonly raster: RegisteredRaster<RasterKindOf<Format>>;
  readonly data: RasterDataOf<Format>;
}): ImmutableFontVariant<Format> {
  if (init.backing.released) throw new TypeError('font backing has been released');
  init.backing.leases += 1;
  return {
    ...init,
    compileRaster: init.format[bindRasterFormatCompiler](init.data),
    releaseData: () => init.format.dispose(init.data),
    releaseListeners: new Set(),
    leases: 0,
    released: false,
  };
}

/**
 * @internal Compile a new variant's font binding once, at load, into the per-variant cache the first bind reads, so
 * the first text that draws the font does not pay for it. Wire ids are content hashes, so the bytes equal what a
 * handle's own id scope would compile. Without a registered codec, or before the generic compiler module has loaded,
 * the variant stays lazy. A failure is not reported here: nothing is cached, and the first bind compiles again and
 * throws to the caller that drew with the font, as it did before.
 */
export function precompileImmutableFontVariant<Format extends RasterFormatMetadata>(
  variant: ImmutableFontVariant<Format>,
): void {
  if (!rasterCodecFontCompilerInstalled()) return;
  try {
    variant.compileRaster({
      cacheKey: variant,
      glyphCount: variant.backing.font.glyphCount,
      identities: new CodecIdScope(),
    });
  } catch {
    // Deferred to the first bind; see above.
  }
}

/** @internal Return an independent application lease. */
export function createImmutableFontLease<Format extends RasterFormatMetadata>(
  variant: ImmutableFontVariant<Format>,
): Font<Format> {
  return new FontImpl(variant);
}

/** @internal Return an independent application lease over the same immutable variant. */
export function cloneImmutableFont<Format extends RasterFormatMetadata>(font: Font<Format>): Font<Format> {
  return createImmutableFontLease(immutableFontImplementation(font).variant());
}

/** @internal Retain a library, pending-load, engine, or renderer lease. */
export function retainImmutableFontVariant<Format extends RasterFormatMetadata>(
  variant: ImmutableFontVariant<Format>,
): void {
  if (variant.released) throw new TypeError('font variant has been released');
  variant.leases += 1;
}

/** @internal Release a library, pending-load, engine, or renderer lease. */
export function releaseImmutableFontVariant<Format extends RasterFormatMetadata>(
  variant: ImmutableFontVariant<Format>,
): void {
  if (variant.leases <= 0) throw new Error('immutable font lease underflow');
  variant.leases -= 1;
  if (variant.leases !== 0 || variant.released) return;
  variant.released = true;
  for (const listener of variant.releaseListeners) {
    try {
      listener();
    } catch (error) {
      reportDisposalFailure('notifying an immutable-variant release observer', error);
    }
  }
  variant.releaseListeners.clear();
  try {
    variant.releaseData();
  } catch (error) {
    reportDisposalFailure('releasing immutable raster-format data', error);
  }
  try {
    variant.raster.dispose();
  } catch (error) {
    reportDisposalFailure('releasing immutable raster data', error);
  }
  releaseImmutableFontBacking(variant.backing);
}

/** @internal Observe the final lease release of the immutable variant behind a live Font. */
export function observeImmutableFontVariantRelease<Format extends RasterFormatMetadata>(
  font: Font<Format>,
  listener: () => void,
): () => void {
  const variant = immutableFontImplementation(font).variant();
  variant.releaseListeners.add(listener);
  return () => variant.releaseListeners.delete(listener);
}

/** @internal Read package-private resources while proving the user lease is live. */
export function immutableFontResources<Format extends RasterFormatMetadata>(
  font: Font<Format>,
): {
  readonly font: RegisteredFont;
  readonly raster: RegisteredRaster<RasterKindOf<Format>>;
  readonly data: RasterDataOf<Format>;
} {
  const variant = immutableFontImplementation(font).variant();
  return { font: variant.backing.font, raster: variant.raster, data: variant.data };
}

/** @internal A retained package-private view used while an engine binding is live. */
export interface ImmutableFontResourceLease<Format extends RasterFormatMetadata> {
  readonly font: RegisteredFont;
  readonly raster: RegisteredRaster<RasterKindOf<Format>>;
  readonly data: RasterDataOf<Format>;
  readonly disposed: boolean;
  dispose(): void;
}

/** @internal Return the stable identity of a live immutable raster-format variant. */
export function immutableFontVariantIdentity<Format extends RasterFormatMetadata>(font: Font<Format>): object {
  return immutableFontImplementation(font).variant();
}

/** @internal Compile a live immutable Font through the operation closed over its exact decoded raster data. */
export function compileImmutableFontRaster(
  font: Font<RasterFormatMetadata>,
  input: RasterFontCompileInput,
): CompiledRasterFont | undefined {
  return immutableFontImplementation(font).variant().compileRaster(input);
}

/** @internal Retain one immutable raster-format variant independently of its user Font wrapper. */
export function acquireImmutableFontResources<Format extends RasterFormatMetadata>(
  font: Font<Format>,
): ImmutableFontResourceLease<Format> {
  return new ImmutableFontResourceLeaseImpl(immutableFontImplementation(font).variant());
}

class ImmutableFontResourceLeaseImpl<
  Format extends RasterFormatMetadata,
> implements ImmutableFontResourceLease<Format> {
  readonly #variant: ImmutableFontVariant<Format>;
  #disposed = false;

  constructor(variant: ImmutableFontVariant<Format>) {
    retainImmutableFontVariant(variant);
    this.#variant = variant;
  }

  get font(): RegisteredFont {
    this.#assertActive();
    return this.#variant.backing.font;
  }

  get raster(): RegisteredRaster<RasterKindOf<Format>> {
    this.#assertActive();
    return this.#variant.raster;
  }

  get data(): RasterDataOf<Format> {
    this.#assertActive();
    return this.#variant.data;
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    releaseImmutableFontVariant(this.#variant);
  }

  #assertActive(): void {
    if (this.#disposed) throw new Error('immutable font resource lease has been disposed');
  }
}

function releaseImmutableFontBacking(backing: ImmutableFontBacking): void {
  if (backing.leases <= 0) throw new Error('immutable font backing lease underflow');
  backing.leases -= 1;
  if (backing.leases !== 0 || backing.released) return;
  backing.released = true;
  try {
    backing.font.dispose();
  } catch (error) {
    reportDisposalFailure('releasing immutable font backing', error);
  }
}

function isImmutableFontStack<Format extends RasterFormatMetadata>(
  selection: FontSelection<Format>,
): selection is FontStack<Format, Font<Format>> {
  return immutableFontStacks.has(selection);
}

function assertImmutableFont<Format extends RasterFormatMetadata>(
  font: Font<Format>,
): asserts font is FontImpl<Format> {
  if (!(font instanceof FontImpl)) throw new TypeError('font was not created by this package');
  if (font.disposed) throw new TypeError('font has been disposed');
}

function immutableFontImplementation<Format extends RasterFormatMetadata>(font: Font<Format>): FontImpl<Format> {
  assertImmutableFont(font);
  return font;
}

function reportDisposalFailure(stage: string, error: unknown): void {
  if (DEV && process.env.NODE_ENV !== 'production')
    console.warn(`font teardown continued after ${stage} failed: ${String(error)}`);
}
