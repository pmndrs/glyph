/** The font hooks of `@pmndrs/glyph/pixi3d/react`. */
import { createFormatHook, createUseFont } from '../../internal/react/font-hooks.js';
import type { UseBitmap, UseFont, UseMsdf, UseSlug } from '../../internal/react/font-hooks.js';
import { bitmap, type BitmapFormatOptions } from '../../raster/bitmap.js';
import { msdf, type MsdfOptions } from '../../raster/msdf.js';
import { slug, type SlugOptions } from '../../raster/slug.js';

import { pixi3dRootFonts } from '../config.js';
import { defaultHandle, useHold, useSelectedRoot } from './context.js';

export type { UseBitmap, UseFont, UseMsdf, UseSlug } from '../../internal/react/font-hooks.js';

/** Load one FontFace through the selected PixiJS 3D handle and hold its `Font` while the component is mounted. */
export const useFont: UseFont = createUseFont({
  defaultHandle,
  fontsOf: pixi3dRootFonts,
  useSelectedFonts: () => pixi3dRootFonts(useSelectedRoot()),
  useHold,
});

/** Load one MSDF font through the shared `useFont` Suspense resource. */
export const useMsdf: UseMsdf = createFormatHook(useFont, (options?: MsdfOptions) =>
  options === undefined ? msdf : msdf(options),
);

/** Load one Bitmap font through the shared `useFont` Suspense resource. */
export const useBitmap: UseBitmap = createFormatHook(useFont, (options: BitmapFormatOptions) => bitmap(options));

/** Load one Slug font through the shared `useFont` Suspense resource. */
export const useSlug: UseSlug = createFormatHook(useFont, (options?: SlugOptions) =>
  options === undefined ? slug : slug(options),
);
