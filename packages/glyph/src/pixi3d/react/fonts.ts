/** The font hooks of `@pmndrs/glyph/pixi3d/react`: one Suspense-loaded FontFace per source and format, shared by every caller. */
import { use, useEffect } from 'react';

import type { RasterFormatRequest } from '../../config/raster-format.js';
import type {
  FontFace,
  FontFaceDeclaredFormat,
  FontFaceFormat,
  FontFaceFormatInput,
  FontFaceSource,
} from '../../font-face.js';
import { glyph } from '../../glyph.js';
import { fontResourceKey } from '../../internal/font-resource-key.js';
import { bitmap, type BitmapFormatOptions } from '../../raster/bitmap.js';
import { msdf, type MsdfOptions } from '../../raster/msdf.js';
import { slug, type SlugOptions } from '../../raster/slug.js';

type SelectedHookFontConfig<Format> = Readonly<{ format: FontFaceFormatInput<Format> }>;
type DefaultHookFontConfig = Readonly<{ format?: FontFaceFormat }>;

/**
 * Generic PixiJS 3D hook for one source and optional format declaration. It returns the loaded FontFace, which a
 * `Text` takes as its `font`; PixiJS 3D text draws FontFace selections, not `Font` values.
 */
export interface UseFont {
  /** Load one FontFace and keep it while this component is mounted. Suspends until it has loaded. */
  (input: FontFaceSource): FontFace<never>;
  <const Format>(
    input: FontFaceSource,
    config: SelectedHookFontConfig<Format>,
  ): FontFace<FontFaceDeclaredFormat<Format>>;
  /** Start the same shared Suspense load before a component requests it. */
  preload(input: FontFaceSource): Promise<void>;
  preload<const Format>(input: FontFaceSource, config: SelectedHookFontConfig<Format>): Promise<void>;
  /** Release the shared load without invalidating the FontFace of a mounted component. */
  clear(input: FontFaceSource): void;
  clear<const Format>(input: FontFaceSource, config: SelectedHookFontConfig<Format>): void;
}

/** MSDF convenience hook over the shared `useFont` resource. */
export interface UseMsdf {
  (input: FontFaceSource, options?: MsdfOptions): FontFace<typeof msdf | RasterFormatRequest<typeof msdf>>;
  /** Start the same shared MSDF load before a component requests it. */
  preload(input: FontFaceSource, options?: MsdfOptions): Promise<void>;
  /** Release the shared MSDF load without invalidating mounted consumers. */
  clear(input: FontFaceSource, options?: MsdfOptions): void;
}

/** Bitmap convenience hook over the shared `useFont` resource. */
export interface UseBitmap {
  (input: FontFaceSource, options: BitmapFormatOptions): FontFace<RasterFormatRequest<typeof bitmap>>;
  /** Start the same shared Bitmap load before a component requests it. */
  preload(input: FontFaceSource, options: BitmapFormatOptions): Promise<void>;
  /** Release the shared Bitmap load without invalidating mounted consumers. */
  clear(input: FontFaceSource, options: BitmapFormatOptions): void;
}

/** Slug convenience hook over the shared `useFont` resource. */
export interface UseSlug {
  (input: FontFaceSource, options?: SlugOptions): FontFace<typeof slug | RasterFormatRequest<typeof slug>>;
  /** Start the same shared Slug load before a component requests it. */
  preload(input: FontFaceSource, options?: SlugOptions): Promise<void>;
  /** Release the shared Slug load without invalidating mounted consumers. */
  clear(input: FontFaceSource, options?: SlugOptions): void;
}

interface FontFaceResource {
  readonly face: FontFace;
  /** Marked with its settled `status`, which React's `use` reads without suspending again. */
  readonly ready: Promise<void>;
  readonly status: 'pending' | 'fulfilled' | 'rejected';
  markPendingMount(): void;
  pinPreload(): void;
  retain(): () => void;
  clear(): void;
}

interface FontPreload {
  promise: Promise<void>;
  resource: FontFaceResource | undefined;
}

/**
 * A PixiJS 3D text loads its FontFace itself, through no handle, so one resource per source and format serves every
 * provider and root. A rejected resource stays until a preload or `clear` replaces it, so every render rethrows it.
 */
const resources = new Map<string, FontFaceResource>();
const preloads = new Map<string, FontPreload>();

function useFontHook(input: FontFaceSource): FontFace<never>;
function useFontHook<const Format>(
  input: FontFaceSource,
  config: SelectedHookFontConfig<Format>,
): FontFace<FontFaceDeclaredFormat<Format>>;
function useFontHook(input: FontFaceSource, config: DefaultHookFontConfig = {}): FontFace {
  const resource = fontFaceResource(input, config);
  resource.markPendingMount();
  if (resource.status !== 'fulfilled') use(resource.ready);
  // Passive, as a `Text` is: a Suspense boundary that hides this component keeps its FontFace.
  useEffect(() => resource.retain(), [resource]);
  return resource.face;
}

function preloadFont(input: FontFaceSource): Promise<void>;
function preloadFont<const Format>(input: FontFaceSource, config: SelectedHookFontConfig<Format>): Promise<void>;
function preloadFont(input: FontFaceSource, config: DefaultHookFontConfig = {}): Promise<void> {
  const key = fontResourceKey(input, config.format);
  const existing = preloads.get(key);
  if (existing !== undefined) return existing.promise;
  const rejected = resources.get(key);
  if (rejected?.status === 'rejected') rejected.clear();
  const resource = fontFaceResource(input, config);
  resource.pinPreload();
  const preload: FontPreload = { promise: Promise.resolve(), resource };
  preload.promise = resource.ready.catch((error: unknown) => {
    if (preloads.get(key) === preload) preloads.delete(key);
    throw error;
  });
  preloads.set(key, preload);
  return preload.promise;
}

function clearFont(input: FontFaceSource): void;
function clearFont<const Format>(input: FontFaceSource, config: SelectedHookFontConfig<Format>): void;
function clearFont(input: FontFaceSource, config: DefaultHookFontConfig = {}): void {
  const key = fontResourceKey(input, config.format);
  const preload = preloads.get(key);
  preloads.delete(key);
  preload?.resource?.clear();
  resources.get(key)?.clear();
}

/**
 * Loads one FontFace and keeps it while a component that called it is mounted. Every caller with the same source and
 * format shares one declaration and one load. The component suspends until the face has loaded; a failed load reaches
 * the nearest error boundary, and again on every render, until `useFont.preload` or `useFont.clear` is called.
 */
export const useFont: UseFont = Object.assign(useFontHook, { preload: preloadFont, clear: clearFont });

const msdfFormat = (options: MsdfOptions | undefined) => (options === undefined ? msdf : msdf(options));
const slugFormat = (options: SlugOptions | undefined) => (options === undefined ? slug : slug(options));

/** Load one MSDF FontFace through the shared `useFont` resource. */
export const useMsdf: UseMsdf = Object.assign(
  function useMsdf(input: FontFaceSource, options?: MsdfOptions) {
    return useFont(input, { format: msdfFormat(options) });
  },
  {
    preload: (input: FontFaceSource, options?: MsdfOptions) => useFont.preload(input, { format: msdfFormat(options) }),
    clear: (input: FontFaceSource, options?: MsdfOptions) => useFont.clear(input, { format: msdfFormat(options) }),
  },
);

/** Load one Bitmap FontFace through the shared `useFont` resource. */
export const useBitmap: UseBitmap = Object.assign(
  function useBitmap(input: FontFaceSource, options: BitmapFormatOptions) {
    return useFont(input, { format: bitmap(options) });
  },
  {
    preload: (input: FontFaceSource, options: BitmapFormatOptions) =>
      useFont.preload(input, { format: bitmap(options) }),
    clear: (input: FontFaceSource, options: BitmapFormatOptions) => useFont.clear(input, { format: bitmap(options) }),
  },
);

/** Load one Slug FontFace through the shared `useFont` resource. */
export const useSlug: UseSlug = Object.assign(
  function useSlug(input: FontFaceSource, options?: SlugOptions) {
    return useFont(input, { format: slugFormat(options) });
  },
  {
    preload: (input: FontFaceSource, options?: SlugOptions) => useFont.preload(input, { format: slugFormat(options) }),
    clear: (input: FontFaceSource, options?: SlugOptions) => useFont.clear(input, { format: slugFormat(options) }),
  },
);

function fontFaceResource(input: FontFaceSource, config: DefaultHookFontConfig): FontFaceResource {
  const key = fontResourceKey(input, config.format);
  const existing = resources.get(key);
  if (existing !== undefined && (!existing.face.disposed || existing.status === 'rejected')) return existing;
  const face = config.format === undefined ? glyph.fontFace(input) : glyph.fontFace(input, { format: config.format });
  let references = 0;
  let releaseRevision = 0;
  let pendingMount = false;
  let preloadPinned = false;
  let disposed = false;
  let status: FontFaceResource['status'] = 'pending';
  const ready: Promise<void> = face.load().then(
    () => {
      status = 'fulfilled';
      Object.assign(ready, { status, value: undefined });
    },
    (error: unknown) => {
      status = 'rejected';
      Object.assign(ready, { status, reason: error });
      pendingMount = false;
      preloadPinned = false;
      face.dispose();
      throw error;
    },
  );
  // A render that suspends on the load observes it; a preload nobody renders must not report it unhandled.
  ready.catch(() => undefined);
  const disposeIfUnused = (): void => {
    if (references !== 0 || pendingMount || preloadPinned || disposed) return;
    disposed = true;
    if (resources.get(key) === resource) resources.delete(key);
    if (!face.disposed) face.dispose();
  };
  const resource: FontFaceResource = Object.freeze({
    face,
    ready,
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
      if (preloads.get(key)?.resource === resource) preloads.delete(key);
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
      if (resources.get(key) === resource) resources.delete(key);
      disposeIfUnused();
    },
  });
  resources.set(key, resource);
  return resource;
}
