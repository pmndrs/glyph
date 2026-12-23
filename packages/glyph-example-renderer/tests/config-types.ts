import { defineRasterFormat } from '@pmndrs/glyph/core';
import { glyph, msdf } from '@pmndrs/glyph';
import { glyphExample } from '@pmndrs/glyph-example-raster';
import type { TypeGpuConfigOptions, TypeGpuText } from '@pmndrs/glyph/typegpu';
import { defineExampleConfig } from '../src/index.js';

declare const options: TypeGpuConfigOptions;
const config = defineExampleConfig(options);
const handle = glyph.handle('example:type-proof', config);

const face = glyph.fontFace('/fonts/Inter.font.glb', { format: glyphExample({ paletteSeed: 17 }) });
const text = handle.createText({ font: face, text: 'inferred' });
text satisfies TypeGpuText<typeof face>;

// The formats of the config it was made from still draw.
handle.createText({ font: glyph.fontFace('/fonts/Inter.font.glb', { format: msdf }), text: 'msdf' });

declare const otherFormat: ReturnType<
  typeof defineRasterFormat<'studio.other', 'other', undefined, Record<string, never>, { readonly other: true }>
>;
// @ts-expect-error a format that the config does not declare
handle.createText({ font: glyph.fontFace('/fonts/Inter.font.glb', { format: otherFormat }), text: 'unsupported' });
