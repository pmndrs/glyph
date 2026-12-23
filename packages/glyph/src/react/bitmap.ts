import { createFormatHook, type UseBitmap } from '../internal/react/font-hooks.js';
import { bitmap, type BitmapFormatOptions } from '../raster/bitmap.js';

import { useFont } from './fonts.js';

export type { UseBitmap } from '../internal/react/font-hooks.js';

/** Load one Bitmap font through the shared `useFont` Suspense resource. */
export const useBitmap: UseBitmap = createFormatHook(useFont, (options: BitmapFormatOptions) => bitmap(options));
