import { createFormatHook, type UseSlug } from '../internal/react/font-hooks.js';
import { slug, type SlugOptions } from '../raster/slug.js';

import { useFont } from './fonts.js';

export type { UseSlug } from '../internal/react/font-hooks.js';

/** Load one Slug font through the shared `useFont` Suspense resource. */
export const useSlug: UseSlug = createFormatHook(useFont, (options?: SlugOptions) =>
  options === undefined ? slug : slug(options),
);
