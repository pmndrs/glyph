/**
 * The font hooks of `@pmndrs/glyph/pixi3d/react`, copied from `/react`'s: one Suspense-loaded FontFace declaration per
 * handle, source and format, and one immutable `Font` lease per mounted component.
 */
import { useMemo, useSyncExternalStore } from 'react';
import { clear as clearSuspense, preload as preloadSuspense, suspend } from 'suspend-react';

import type { RasterFormatMetadata } from '../../config/raster-format.js';
import type { GlyphHandleFonts } from '../../config/glyph.js';
import type { Font } from '../../font.js';
import type { FontFace, FontFaceFormat, FontFaceFormatInput, FontFaceSource } from '../../font-face.js';
import { glyph } from '../../glyph.js';
import { fontResourceKey } from '../../internal/font-resource-key.js';
import { AttemptFailure } from '../../internal/retry.js';
import { bitmap, type BitmapFormatOptions } from '../../raster/bitmap.js';
import { msdf, type MsdfOptions } from '../../raster/msdf.js';
import { slug, type SlugOptions } from '../../raster/slug.js';

import { pixi3dRootFonts } from '../config.js';
import { defaultHandle, useSelectedRoot } from './context.js';

type SelectedHookFontConfig<Format> = Readonly<{ format: FontFaceFormatInput<Format> }>;
type DefaultHookFontConfig = Readonly<{ format?: FontFaceFormat }>;

type TechniqueOfHookFormat<Format> = Format extends RasterFormatMetadata
  ? Format
  : Format extends { readonly raster: infer Technique extends RasterFormatMetadata }
    ? Technique
    : RasterFormatMetadata;

/** Generic PixiJS 3D hook for one source and optional raster-format declaration. */
export interface UseFont {
  /** Load and retain one immutable mounted Font lease through the selected PixiJS 3D handle. */
  (input: FontFaceSource): Font<RasterFormatMetadata>;
  <const Format>(input: FontFaceSource, config: SelectedHookFontConfig<Format>): Font<TechniqueOfHookFormat<Format>>;
  /** Start the same stable default-handle Suspense load before a component requests it. */
  preload(input: FontFaceSource): Promise<void>;
  preload<const Format>(input: FontFaceSource, config: SelectedHookFontConfig<Format>): Promise<void>;
  /** Release a preloaded default-handle resource without invalidating mounted Font leases. */
  clear(input: FontFaceSource): void;
  clear<const Format>(input: FontFaceSource, config: SelectedHookFontConfig<Format>): void;
}

/** MSDF convenience hook over the shared `useFont` Suspense resource. */
export interface UseMsdf {
  (input: FontFaceSource, options?: MsdfOptions): Font<typeof msdf>;
  /** Start the same cached MSDF load before a component requests it. */
  preload(input: FontFaceSource, options?: MsdfOptions): Promise<void>;
  /** Release the cached MSDF lease without invalidating mounted consumers. */
  clear(input: FontFaceSource, options?: MsdfOptions): void;
}

/** Bitmap convenience hook over the shared `useFont` Suspense resource. */
export interface UseBitmap {
  (input: FontFaceSource, options: BitmapFormatOptions): Font<typeof bitmap>;
  /** Start the same cached Bitmap load before a component requests it. */
  preload(input: FontFaceSource, options: BitmapFormatOptions): Promise<void>;
  /** Release the cached Bitmap lease without invalidating mounted consumers. */
  clear(input: FontFaceSource, options: BitmapFormatOptions): void;
}

/** Slug convenience hook over the shared `useFont` Suspense resource. */
export interface UseSlug {
  (input: FontFaceSource, options?: SlugOptions): Font<typeof slug>;
  /** Start the same cached Slug load before a component requests it. */
  preload(input: FontFaceSource, options?: SlugOptions): Promise<void>;
  /** Release the cached Slug lease without invalidating mounted consumers. */
  clear(input: FontFaceSource, options?: SlugOptions): void;
}

interface FontFaceResource {
  readonly fonts: GlyphHandleFonts;
  readonly face: FontFace;
  readonly ready: Promise<void>;
  readonly suspenseKey: FontSuspenseKey;
  readonly status: 'pending' | 'fulfilled' | 'rejected';
  readonly failure: AttemptFailure;
  markPendingMount(): void;
  pinPreload(): void;
  retain(): () => void;
  clear(): void;
}

interface DefaultFontPreload {
  promise: Promise<void>;
  resource: FontFaceResource | undefined;
}

const fontSuspenseNamespace = '@pmndrs/glyph/pixi3d/react:use-font';
type FontSuspenseKey = [typeof fontSuspenseNamespace, GlyphHandleFonts, Promise<void>];

/** `suspend-react`'s loader: the key carries the load, so the cache holds one entry per resource. */
function loadFontResource(
  _namespace: typeof fontSuspenseNamespace,
  _fonts: GlyphHandleFonts,
  ready: Promise<void>,
): Promise<void> {
  return ready;
}

/** One cache per handle font store, as `/react` keeps one per Three handle: every root of a handle shares it. */
const fontFaceResources = new WeakMap<GlyphHandleFonts, Map<string, FontFaceResource>>();
const defaultFontPreloads = new Map<string, DefaultFontPreload>();
let defaultPreloadFonts: GlyphHandleFonts | undefined;

/** Load through the selected handle while React owns the declaration and the mounted immutable Font lease. */
function useFontHook(input: FontFaceSource): Font<RasterFormatMetadata>;
function useFontHook<const Format>(
  input: FontFaceSource,
  config: SelectedHookFontConfig<Format>,
): Font<TechniqueOfHookFormat<Format>>;
function useFontHook(input: FontFaceSource, config: DefaultHookFontConfig = {}): Font<RasterFormatMetadata> {
  const fonts = pixi3dRootFonts(useSelectedRoot());
  const resource = fontFaceResource(fonts, input, config);
  resource.markPendingMount();
  if (resource.status !== 'fulfilled') suspend(loadFontResource, resource.suspenseKey);
  const store = useMemo(() => createMountedHookFontStore(resource), [resource]);
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

function preloadFont(input: FontFaceSource): Promise<void>;
function preloadFont<const Format>(input: FontFaceSource, config: SelectedHookFontConfig<Format>): Promise<void>;
function preloadFont(input: FontFaceSource, config: DefaultHookFontConfig = {}): Promise<void> {
  forgetPreloadsOfReplacedDefaultHandle();
  const key = fontResourceKey(input, config.format);
  const existing = defaultFontPreloads.get(key);
  if (existing !== undefined) return existing.promise;
  const preload: DefaultFontPreload = { promise: Promise.resolve(), resource: undefined };
  preload.promise = defaultHandle
    .load()
    .then((handle) => {
      if (defaultFontPreloads.get(key) !== preload) return;
      const fonts = pixi3dRootFonts(handle);
      defaultPreloadFonts = fonts;
      const rejected = fontFaceResources.get(fonts)?.get(key);
      if (rejected?.status === 'rejected') rejected.clear();
      const resource = fontFaceResource(fonts, input, config);
      preload.resource = resource;
      resource.pinPreload();
      preloadSuspense(loadFontResource, resource.suspenseKey);
      return resource.ready;
    })
    .catch((error: unknown) => {
      if (defaultFontPreloads.get(key) === preload) defaultFontPreloads.delete(key);
      throw error;
    });
  defaultFontPreloads.set(key, preload);
  return preload.promise;
}

function clearFont(input: FontFaceSource): void;
function clearFont<const Format>(input: FontFaceSource, config: SelectedHookFontConfig<Format>): void;
function clearFont(input: FontFaceSource, config: DefaultHookFontConfig = {}): void {
  const key = fontResourceKey(input, config.format);
  const preload = defaultFontPreloads.get(key);
  defaultFontPreloads.delete(key);
  preload?.resource?.clear();
  const handle = defaultHandle.ready();
  if (handle !== undefined) fontFaceResources.get(pixi3dRootFonts(handle))?.get(key)?.clear();
}

/** A disposed default handle takes its preloads with it, as `/react` forgets them with its default Three handle. */
function forgetPreloadsOfReplacedDefaultHandle(): void {
  const handle = defaultHandle.ready();
  if (handle === undefined || defaultPreloadFonts === undefined) return;
  if (pixi3dRootFonts(handle) === defaultPreloadFonts) return;
  defaultPreloadFonts = undefined;
  defaultFontPreloads.clear();
}

/**
 * Loads one FontFace through the selected handle and returns a `Font` lease this component holds while it is
 * mounted. Every caller of one handle with the same source and format shares one declaration and one load. The
 * component suspends until the face has loaded; a failed load reaches the nearest error boundary, and again on every
 * render, until a `GlyphErrorBoundary`'s `reset`, `useFont.preload` or `useFont.clear` lets it load again.
 */
export const useFont: UseFont = Object.assign(useFontHook, { preload: preloadFont, clear: clearFont });

const msdfFormat = (options: MsdfOptions | undefined) => (options === undefined ? msdf : msdf(options));
const slugFormat = (options: SlugOptions | undefined) => (options === undefined ? slug : slug(options));

/** Load one MSDF font through the shared `useFont` Suspense resource. */
export const useMsdf: UseMsdf = Object.assign(
  function useMsdf(input: FontFaceSource, options?: MsdfOptions): Font<typeof msdf> {
    return useFont(input, { format: msdfFormat(options) });
  },
  {
    preload: (input: FontFaceSource, options?: MsdfOptions) => useFont.preload(input, { format: msdfFormat(options) }),
    clear: (input: FontFaceSource, options?: MsdfOptions) => useFont.clear(input, { format: msdfFormat(options) }),
  },
);

/** Load one Bitmap font through the shared `useFont` Suspense resource. */
export const useBitmap: UseBitmap = Object.assign(
  function useBitmap(input: FontFaceSource, options: BitmapFormatOptions): Font<typeof bitmap> {
    return useFont(input, { format: bitmap(options) });
  },
  {
    preload: (input: FontFaceSource, options: BitmapFormatOptions) =>
      useFont.preload(input, { format: bitmap(options) }),
    clear: (input: FontFaceSource, options: BitmapFormatOptions) => useFont.clear(input, { format: bitmap(options) }),
  },
);

/** Load one Slug font through the shared `useFont` Suspense resource. */
export const useSlug: UseSlug = Object.assign(
  function useSlug(input: FontFaceSource, options?: SlugOptions): Font<typeof slug> {
    return useFont(input, { format: slugFormat(options) });
  },
  {
    preload: (input: FontFaceSource, options?: SlugOptions) => useFont.preload(input, { format: slugFormat(options) }),
    clear: (input: FontFaceSource, options?: SlugOptions) => useFont.clear(input, { format: slugFormat(options) }),
  },
);

function fontFaceResource(
  fonts: GlyphHandleFonts,
  input: FontFaceSource,
  config: DefaultHookFontConfig,
): FontFaceResource {
  let cache = fontFaceResources.get(fonts);
  if (cache === undefined) {
    cache = new Map();
    fontFaceResources.set(fonts, cache);
  }
  const key = fontResourceKey(input, config.format);
  const existing = cache.get(key);
  if (existing?.failure.retryRequested === true) existing.clear();
  else if (existing !== undefined && (!existing.face.disposed || existing.status === 'rejected')) return existing;
  const face = config.format === undefined ? glyph.fontFace(input) : glyph.fontFace(input, { format: config.format });
  let references = 0;
  let releaseRevision = 0;
  let pendingMount = false;
  let preloadPinned = false;
  let disposed = false;
  let status: FontFaceResource['status'] = 'pending';
  const failure = new AttemptFailure();
  const releaseFace = (): void => {
    if (!face.disposed) face.dispose();
  };
  const ready: Promise<void> = fonts.load(face).then(
    () => {
      status = 'fulfilled';
    },
    (error: unknown) => {
      status = 'rejected';
      failure.record();
      pendingMount = false;
      preloadPinned = false;
      const preload = defaultFontPreloads.get(key);
      if (preload?.resource?.face === face) defaultFontPreloads.delete(key);
      releaseFace();
      throw error;
    },
  );
  // A render that suspends on the load observes it; a preload nobody renders must not report it unhandled.
  ready.catch(() => undefined);
  const suspenseKey: FontSuspenseKey = [fontSuspenseNamespace, fonts, ready];
  const disposeIfUnused = (): void => {
    if (references !== 0 || pendingMount || preloadPinned || disposed) return;
    disposed = true;
    if (cache.get(key)?.face === face) cache.delete(key);
    clearSuspense(suspenseKey);
    releaseFace();
  };
  const resource: FontFaceResource = Object.freeze({
    fonts,
    face,
    ready,
    suspenseKey,
    failure,
    get status(): FontFaceResource['status'] {
      return status;
    },
    markPendingMount(): void {
      if (references === 0 && status !== 'rejected') pendingMount = true;
    },
    pinPreload(): void {
      preloadPinned = true;
    },
    retain(): () => void {
      if (disposed) throw new Error('React cannot retain a disposed font resource');
      references += 1;
      releaseRevision += 1;
      pendingMount = false;
      preloadPinned = false;
      const preload = defaultFontPreloads.get(key);
      if (preload?.resource === resource) defaultFontPreloads.delete(key);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        references -= 1;
        const revision = ++releaseRevision;
        queueMicrotask(() => {
          if (references === 0 && releaseRevision === revision) disposeIfUnused();
        });
      };
    },
    clear(): void {
      pendingMount = false;
      preloadPinned = false;
      if (cache.get(key)?.face === face) cache.delete(key);
      clearSuspense(suspenseKey);
      disposeIfUnused();
    },
  });
  cache.set(key, resource);
  return resource;
}

interface MountedHookFontStore {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => Font<RasterFormatMetadata>;
}

/**
 * A render reads the handle store's own immutable source; the commit that mounts the component acquires the lease
 * it holds, and the last unmount releases the lease and then the resource.
 */
function createMountedHookFontStore(resource: FontFaceResource): MountedHookFontStore {
  const source = resource.fonts.peek(resource.face);
  let current = source;
  let mounted: Font<RasterFormatMetadata> | undefined;
  let releaseResource: (() => void) | undefined;
  const listeners = new Set<() => void>();
  return {
    subscribe(listener) {
      listeners.add(listener);
      if (mounted === undefined) {
        releaseResource = resource.retain();
        try {
          mounted = resource.fonts.acquire(resource.face);
          current = mounted;
        } catch (error) {
          releaseResource();
          releaseResource = undefined;
          throw error;
        }
        for (const subscriber of listeners) subscriber();
      }
      return () => {
        if (!listeners.delete(listener) || listeners.size !== 0 || mounted === undefined) return;
        const releasedFont = mounted;
        const releasedResource = releaseResource;
        mounted = undefined;
        releaseResource = undefined;
        current = source;
        releasedFont.dispose();
        releasedResource?.();
      };
    },
    getSnapshot: () => current,
  };
}
