import { createFormatHook, type UseMsdf } from '../internal/react/font-hooks.js';
import { msdf, type MsdfOptions } from '../raster/msdf.js';

import { useFont } from './fonts.js';

export type { UseMsdf } from '../internal/react/font-hooks.js';

/** Load one MSDF font through the shared `useFont` Suspense resource. */
export const useMsdf: UseMsdf = createFormatHook(useFont, (options?: MsdfOptions) =>
  options === undefined ? msdf : msdf(options),
);
