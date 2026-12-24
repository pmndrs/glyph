import type { Font, RasterFormatInput, RasterFormatMetadata } from '@pmndrs/glyph';
import {
  createFontLibrary,
  type FontLoadOptions,
  type LoadFontInput,
  type RuntimeFontBake,
  type RuntimeFontBakeRequest,
} from '../../../../packages/glyph/src/loader.js';

/** Application-lifetime font cache. */
export const benchmarkFontLibrary = createFontLibrary();

export type { RuntimeFontBake, RuntimeFontBakeRequest };

/** Benchmark-only access to the package-private loader. */
export function loadBenchmarkFont<Format extends RasterFormatMetadata>(
  input: LoadFontInput,
  raster: RasterFormatInput<Format>,
  options?: FontLoadOptions,
): Promise<Font<Format>> {
  return benchmarkFontLibrary.loadFont(input, raster, options);
}

if (import.meta.hot !== undefined) {
  import.meta.hot.dispose(() => benchmarkFontLibrary.dispose());
}
