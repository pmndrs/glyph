import type { GlyphConfig } from '@pmndrs/glyph';
import { defineGlyphConfig } from '@pmndrs/glyph/core';
import {
  createTypeGpuCodecProgram,
  defineTypeGpuConfig,
  type TypeGpuBuffer,
  type TypeGpuConfigOptions,
  type TypeGpuDrawRange,
  type TypeGpuFontFormats,
  type TypeGpuHandle,
  type TypeGpuHost,
  type TypeGpuRasterFormat,
  type TypeGpuResource,
  type TypeGpuRoot,
  type TypeGpuTransform,
} from '@pmndrs/glyph/typegpu';
import { glyphExample, glyphExampleCodec } from '@pmndrs/glyph-example-raster';

import { exampleResource } from './program.js';

type ExampleFormat = TypeGpuRasterFormat | typeof glyphExample;

/** The font formats of TypeGPU and the one this package adds. */
export interface ExampleFontFormats extends TypeGpuFontFormats {
  readonly glyphExample: typeof glyphExample;
}

export type ExampleHandle = TypeGpuHandle<ExampleFormat>;
export type ExampleGlyphConfig = GlyphConfig<
  TypeGpuRoot<ExampleFormat>,
  TypeGpuHost,
  TypeGpuResource,
  TypeGpuBuffer,
  TypeGpuDrawRange,
  object,
  TypeGpuTransform,
  ExampleFontFormats
>;

/** The TypeGPU config that also draws the glyph-example format. Everything else is TypeGPU's own. */
export function defineExampleConfig(options: TypeGpuConfigOptions): ExampleGlyphConfig {
  const base = defineTypeGpuConfig<typeof glyphExample>(options);
  return defineGlyphConfig({
    ...base,
    fonts: { default: 'glyphExample', formats: { ...base.fonts!.formats, glyphExample } },
    encode: (context) => {
      const codec = base.encode(context);
      const program = createTypeGpuCodecProgram(glyphExampleCodec, context.ids, options.glyphInfo);
      return { ...codec, descriptor: { ...codec.descriptor, programs: [...codec.descriptor.programs, program] } };
    },
    device: {
      ...base.device,
      resource: (host, input) =>
        input.format === glyphExample.id ? exampleResource(host, input.payload) : base.device.resource(host, input),
    },
  });
}
