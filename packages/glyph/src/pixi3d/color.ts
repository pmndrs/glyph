/**
 * Color fonts in PixiJS 3D text. Import it before the config that is to draw them; without it nothing of theirs is
 * loaded, and a config refuses a color font.
 */
import { createRasterCodecProgram } from '../config/raster.js';
import { color, colorCodec } from '../raster/color.js';
import { picturesSettled } from './internal/color-pictures.js';
import { ColorRecords } from './internal/color.js';
import { rasterRegistry } from './internal/raster-registry.js';

export { registerColorFontReader, type ColorFontReader, type ColorFontRequest } from '../color/reader.js';
export { color, type ColorOptions } from '../raster/color.js';

/**
 * Resolves once the pictures of the bitmap emoji shaped so far are decoded. A frame rendered then shows them; before
 * that it leaves their space empty.
 */
export function colorGlyphsReady(): Promise<void> {
  return picturesSettled();
}

rasterRegistry.set(color.id, {
  compile: (options) => createRasterCodecProgram(colorCodec, options),
  createResource: (payload) => new ColorRecords(payload),
});
