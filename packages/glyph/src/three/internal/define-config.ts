import { defineGlyphConfig, resourceLease, type RendererContext } from '../../config/glyph.js';
import { normalizeBitmapFilter } from '../../raster/bitmap.js';
import { normalizeGlyphBufferCapacity } from '../../text-properties.js';
import { threeCodecDescriptor } from '../codec.js';
import type { ThreePublicationBoundary } from './publication-boundary.js';
import { createThreeCodec, threeCodecResources } from './renderer-resources.js';
import { ThreeRootHost, threeTextConstructionToken, type ThreeRootOptions } from '../text.js';

import {
  ThreeSchema,
  ThreeFontFormats,
  type ThreeConfigOptions,
  type ThreeGlyphConfig,
  type ThreeBindings,
  type ThreeCodec,
} from '../schema.js';
import type { ThreeShaderSet } from './shader-set.js';

/** Creates a pure Three config descriptor; every handle still owns independent mutable state. */
export function createThreeConfig(options: ThreeConfigOptions, shaders: ThreeShaderSet): ThreeGlyphConfig {
  if (typeof options !== 'object' || options === null || Array.isArray(options)) {
    throw new TypeError('ThreeConfig options must be an object');
  }
  const transformMode = options.transformMode ?? 'indexed';
  const defaultFontFormat = options.defaultFontFormat ?? 'msdf';
  const msdfAtlas = options.msdfAtlas ?? 'msdf';
  if (msdfAtlas !== 'msdf' && msdfAtlas !== 'sdf') throw new TypeError('ThreeConfig msdfAtlas must be "msdf" or "sdf"');
  const bitmapFilter = normalizeBitmapFilter(options.bitmapFilter, 'ThreeConfig');
  const msdfMinification = options.msdfMinification ?? false;
  if (typeof msdfMinification !== 'boolean') throw new TypeError('ThreeConfig msdfMinification must be a boolean');
  const glyphInfo = options.glyphInfo ?? false;
  if (typeof glyphInfo !== 'boolean') throw new TypeError('ThreeConfig glyphInfo must be a boolean');
  const capacity =
    options.capacity === undefined ? undefined : normalizeGlyphBufferCapacity(options.capacity, 'ThreeConfig capacity');
  const config = defineGlyphConfig({
    schema: ThreeSchema,
    fonts: { default: defaultFontFormat, formats: ThreeFontFormats },
    encode: ({ ids }) =>
      createThreeCodec(
        ids,
        transformMode,
        (programs) =>
          threeCodecDescriptor(
            ids,
            transformMode,
            programs.map((program) => program.codec),
            glyphInfo,
          ),
        options.material,
        shaders,
        msdfAtlas === 'sdf',
        bitmapFilter,
        msdfMinification,
      ),
    resolve: ({ format, resourceName, resources }) =>
      resourceLease(
        Object.freeze({
          format,
          resourceName,
          resources,
        }),
        () => undefined,
      ),
    renderer: (context: RendererContext<ThreeBindings, void, ThreeCodec, ThreePublicationBoundary>) => {
      if (context.defaultRenderer === undefined) {
        throw new TypeError('ThreeConfig.renderer() must be constructed by a Three publication boundary');
      }
      return context.defaultRenderer;
    },
    commands: {
      limits: {
        maxParagraphs: 4_096,
        maxClusters: 65_536,
        maxLines: 65_536,
        maxRegions: 65_536,
        maxExclusions: 65_536,
        maxInlineObjects: 1,
        maxSlotsPerBand: 8,
        maxOutputBytes: 64 * 1024 * 1024,
      },
      requestBytes: 64 * 1024,
      resultBytes: 256 * 1024,
      textUnits: 64,
      ...(options.maxTextUnits === undefined ? {} : { maxTextUnits: options.maxTextUnits }),
    },
    root: {
      create: (context) => {
        if (context.fonts === undefined) throw new TypeError('Three GlyphConfig must declare font formats');
        const rootOptions: ThreeRootOptions = {
          ...(capacity === undefined ? {} : { capacity }),
        };
        const root = new ThreeRootHost(
          threeTextConstructionToken,
          context.name,
          context.fonts,
          context.services,
          threeCodecResources(context.codec),
          rootOptions,
        );
        const selected = context.create(root.publicRoot(), {
          boundary: root.boundary(options.material),
          defaultRenderer: root.renderer,
          shape: {
            prepare: () => root.prepareShape(),
            prepared: () => root.resolvePreparedAnchors(),
            layout: () => root.runLayoutPhase(),
            invalidated: () => root.notifyInvalidated(),
            unchanged: () => root.acceptShape(),
            accepted: () => root.acceptShape(),
            rejected: () => root.rejectShape(),
          },
          dispose: () => root.disposeHost(),
        });
        root.bindPublicRoot(selected);
        return selected;
      },
    },
  });
  config satisfies ThreeGlyphConfig;
  return config;
}
