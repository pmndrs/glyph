/**
 * Color fonts in TypeGPU text. Import it before the config that is to draw them; without it nothing of theirs is
 * loaded, and a config refuses a color font.
 */
import type { TgpuRoot } from 'typegpu';

import { createHostRasterCodecProgram } from '../config/raster-host.js';
import { color, colorCodec } from '../raster/color.js';
import { colorResource, colorTiles } from './internal/color.js';
import { rasterRegistry } from './internal/raster-registry.js';

export { registerColorFontReader, type ColorFontReader, type ColorFontRequest } from '../color/reader.js';
export { color, type ColorOptions } from '../raster/color.js';

/**
 * Resolves once the pipelines and pictures of the color glyphs drawn so far with this root are ready. A draw recorded
 * then shows them; before that it leaves their space empty.
 */
export function colorGlyphsReady(root: TgpuRoot): Promise<void> {
  return colorTiles(root).settled();
}

rasterRegistry.set(color.id, {
  compile: (options) => createHostRasterCodecProgram(colorCodec, options),
  createResource: colorResource,
});
