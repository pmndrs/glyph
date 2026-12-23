/**
 * The font hooks of every React entry: one Suspense-loaded FontFace declaration per handle, source and format, and one
 * immutable `Font` lease per mounted component. This module must not import a renderer or its React binding.
 */
import { useMemo, useSyncExternalStore } from 'react';
import { clear as clearSuspense, preload as preloadSuspense, suspend } from 'suspend-react';

import type { GlyphHandleFonts } from '../../config/glyph.js';
import type { RasterFormatMetadata } from '../../config/raster-format.js';
import type { FontFace, FontFaceFormat, FontFaceFormatInput, FontFaceSource } from '../../font-face.js';
import type { Font } from '../../font.js';
import { glyph } from '../../glyph.js';
import type { BitmapFormatOptions, bitmap } from '../../raster/bitmap.js';
import type { MsdfOptions, msdf } from '../../raster/msdf.js';
import type { SlugOptions, slug } from '../../raster/slug.js';
import type { DefaultHandle } from '../default-handle.js';
import { fontResourceKey } from '../font-resource-key.js';
import { Attempt } from '../retry.js';

import { Retention } from './retention.js';

type SelectedHookFontConfig<Format> = Readonly<{ format: FontFaceFormatInput<Format> }>;
type DefaultHookFontConfig = Readonly<{ format?: FontFaceFormat }>;

type TechniqueOfHookFormat<Format> = Format extends RasterFormatMetadata
  ? Format
  : Format extends { readonly raster: infer Technique extends RasterFormatMetadata }
    ? Technique
    : RasterFormatMetadata;

/** Generic hook for one source and optional raster-format declaration. */
export interface UseFont {
  /** Load and retain one immutable mounted Font lease through the selected handle. */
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

/** A hook that calls an entry's `useFont`, `preload` and `clear` with the format its own options make. */
export function createFormatHook<Options extends readonly unknown[], const Format>(
  useFont: UseFont,
  format: (...options: Options) => FontFaceFormatInput<Format>,
): ((input: FontFaceSource, ...options: Options) => Font<TechniqueOfHookFormat<Format>>) & {
  preload(input: FontFaceSource, ...options: Options): Promise<void>;
  clear(input: FontFaceSource, ...options: Options): void;
} {
  return Object.assign(
    function useFormatFont(input: FontFaceSource, ...options: Options) {
      return useFont(input, { format: format(...options) });
    },
    {
      preload: (input: FontFaceSource, ...options: Options) => useFont.preload(input, { format: format(...options) }),
      clear: (input: FontFaceSource, ...options: Options) => useFont.clear(input, { format: format(...options) }),
    },
  );
}

const suspenseNamespace = '@pmndrs/glyph:use-font';
/** Carries the load, so `suspend-react` holds one entry per resource. */
type FontSuspenseKey = [typeof suspenseNamespace, Promise<void>];

function loadFontResource(_namespace: typeof suspenseNamespace, ready: Promise<void>): Promise<void> {
  return ready;
}

interface FontFaceResource {
  readonly fonts: GlyphHandleFonts;
  readonly face: FontFace;
  readonly ready: Promise<void>;
  readonly suspenseKey: FontSuspenseKey;
  readonly status: 'pending' | 'fulfilled' | 'rejected';
  readonly load: Attempt<void>;
  markPendingMount(): void;
  pinPreload(): void;
  retain(): () => void;
  clear(): void;
}

interface DefaultFontPreload {
  promise: Promise<void>;
  resource: FontFaceResource | undefined;
}

/**
 * The `useFont` of one React entry. Every caller of one handle with the same source and format shares one declaration
 * and one load. The component suspends until the face has loaded; a failed load reaches the nearest error boundary,
 * and again on every render, until a `GlyphErrorBoundary`'s `reset`, `useFont.preload` or `useFont.clear` lets it load
 * again.
 */
export function createUseFont<Handle>({
  defaultHandle,
  fontsOf,
  useSelectedFonts,
}: {
  /** The handle `preload` and `clear` act on. */
  readonly defaultHandle: DefaultHandle<Handle>;
  readonly fontsOf: (handle: Handle) => GlyphHandleFonts;
  /** Reads the font store of the handle the calling component draws through. */
  readonly useSelectedFonts: () => GlyphHandleFonts;
}): UseFont {
  /** One cache per handle font store, which every root of a handle shares. */
  const resources = new WeakMap<GlyphHandleFonts, Map<string, FontFaceResource>>();
  const preloads = new Map<string, DefaultFontPreload>();

  function useFont(input: FontFaceSource, config: DefaultHookFontConfig = {}): Font<RasterFormatMetadata> {
    const resource = fontFaceResource(useSelectedFonts(), input, config);
    resource.markPendingMount();
    if (resource.status !== 'fulfilled') suspend(loadFontResource, resource.suspenseKey);
    const store = useMemo(() => createMountedFontStore(resource), [resource]);
    return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  }

  function preload(input: FontFaceSource, config: DefaultHookFontConfig = {}): Promise<void> {
    const key = fontResourceKey(input, config.format);
    const existing = preloads.get(key);
    if (existing !== undefined) return existing.promise;
    const requested: DefaultFontPreload = { promise: Promise.resolve(), resource: undefined };
    requested.promise = defaultHandle
      .load()
      .then((handle) => {
        if (preloads.get(key) !== requested) return;
        const fonts = fontsOf(handle);
        const rejected = resources.get(fonts)?.get(key);
        if (rejected?.status === 'rejected') rejected.clear();
        const resource = fontFaceResource(fonts, input, config);
        requested.resource = resource;
        resource.pinPreload();
        preloadSuspense(loadFontResource, resource.suspenseKey);
        return resource.ready;
      })
      .catch((error: unknown) => {
        if (preloads.get(key) === requested) preloads.delete(key);
        throw error;
      });
    preloads.set(key, requested);
    return requested.promise;
  }

  function clear(input: FontFaceSource, config: DefaultHookFontConfig = {}): void {
    const key = fontResourceKey(input, config.format);
    const requested = preloads.get(key);
    preloads.delete(key);
    requested?.resource?.clear();
    const handle = defaultHandle.ready();
    if (handle !== undefined) resources.get(fontsOf(handle))?.get(key)?.clear();
  }

  function fontFaceResource(
    fonts: GlyphHandleFonts,
    input: FontFaceSource,
    config: DefaultHookFontConfig,
  ): FontFaceResource {
    let cache = resources.get(fonts);
    if (cache === undefined) {
      cache = new Map();
      resources.set(fonts, cache);
    }
    const key = fontResourceKey(input, config.format);
    const existing = cache.get(key);
    if (existing?.load.retryRequested === true) existing.clear();
    else if (existing !== undefined && (!existing.face.disposed || existing.status === 'rejected')) return existing;
    const face = config.format === undefined ? glyph.fontFace(input) : glyph.fontFace(input, { format: config.format });
    let pendingMount = false;
    let preloadPinned = false;
    let disposed = false;
    let status: FontFaceResource['status'] = 'pending';
    const releaseFace = (): void => {
      if (!face.disposed) face.dispose();
    };
    const ready: Promise<void> = fonts.load(face).then(
      () => {
        status = 'fulfilled';
      },
      (error: unknown) => {
        status = 'rejected';
        pendingMount = false;
        preloadPinned = false;
        if (preloads.get(key)?.resource?.face === face) preloads.delete(key);
        releaseFace();
        throw error;
      },
    );
    const suspenseKey: FontSuspenseKey = [suspenseNamespace, ready];
    const disposeIfUnused = (): void => {
      if (retention.held || pendingMount || preloadPinned || disposed) return;
      disposed = true;
      if (cache.get(key)?.face === face) cache.delete(key);
      clearSuspense(suspenseKey);
      releaseFace();
    };
    const retention = new Retention(disposeIfUnused);
    const resource: FontFaceResource = Object.freeze({
      fonts,
      face,
      ready,
      suspenseKey,
      load: new Attempt(ready),
      get status(): FontFaceResource['status'] {
        return status;
      },
      markPendingMount(): void {
        if (!retention.held && status !== 'rejected') pendingMount = true;
      },
      pinPreload(): void {
        preloadPinned = true;
      },
      retain(): () => void {
        if (disposed) throw new Error('React cannot retain a disposed font resource');
        pendingMount = false;
        preloadPinned = false;
        if (preloads.get(key)?.resource === resource) preloads.delete(key);
        return retention.retain();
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

  return Object.assign(useFont as UseFont, { preload, clear });
}

interface MountedFontStore {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => Font<RasterFormatMetadata>;
}

/**
 * A render reads the handle store's own immutable source; the commit that mounts the component acquires the lease
 * it holds, and the last unmount releases the lease and then the resource.
 */
function createMountedFontStore(resource: FontFaceResource): MountedFontStore {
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
