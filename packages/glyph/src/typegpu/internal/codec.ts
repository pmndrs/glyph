import type {
  CodecBufferId,
  CodecDescriptor,
  CodecIdFactory,
  CodecProgram,
  RasterCodec,
  RasterFormatMetadata,
} from '../../index.js';
import { id } from '../../config/codec.js';
import { defineCodecBuffers, type TechniqueSchemaMetadata } from '../../config/schema.js';
import { createDecorationCodecProgram, decorationSchema } from '../../config/decoration.js';
import { createHostRasterCodecProgram, type RasterCodecHostOptions } from '../../config/raster-host.js';
import { bitmapCodec } from '../../raster/bitmap.js';
import { msdfCodec } from '../../raster/msdf.js';
import { slugCodec } from '../../raster/slug.js';

const system = defineCodecBuffers({
  stableGlyphId: { id: id.buffer('glyph-typegpu/stable-glyph'), scalar: 'u32', lanes: ['stableGlyphId'] },
  placementSlot: { id: id.buffer('glyph-typegpu/placement-slot'), scalar: 'u32', lanes: ['placementSlot'] },
  transformIndex: { id: id.buffer('glyph-typegpu/transform-index'), scalar: 'u32', lanes: ['transformIndex'] },
});
/** The lane behind the glyph parameters of `transformPosition` and `transformColor`; published only when one asks. */
const glyphInfo = defineCodecBuffers({
  glyphInfo: {
    id: id.buffer('glyph-typegpu/glyph-info'),
    scalar: 'f32',
    lanes: ['inlineOrigin', 'blockOrigin', 'glyphIndex', 'unused'],
  },
});
export const TYPEGPU_GLYPH_INFO_BUFFER_ID: CodecBufferId = glyphInfo.glyphInfo.id;
export const TYPEGPU_PLACEMENT_SLOT_BUFFER_ID: CodecBufferId = system.placementSlot.id;
/** Per-instance record in the renderer's transform table; every program is indexed. */
export const TYPEGPU_TRANSFORM_INDEX_BUFFER_ID: CodecBufferId = system.transformIndex.id;
const capabilities = {
  capabilities: ['storage-buffers', 'alias-vec2', 'alias-vec4', 'ordered-direct'],
  maxBufferBytes: 16 * 1024 * 1024,
  updateAlignment: 4,
  coalesceGapBytes: 128,
  rangeCallPenaltyBytes: 256,
  maxResourcesPerDraw: 4,
  maxIndirectDraws: 0,
  fragmentationBudget: 8,
  wholeBufferThresholdBasisPoints: 7500,
} as const;
/** How every raster program of a TypeGPU config is assembled. `glyphInfoLanes` adds the glyph info lane. */
function programOptions(ids: CodecIdFactory, glyphInfoLanes: boolean): RasterCodecHostOptions {
  return {
    ids,
    namespace: 'typegpu',
    // Batched programs read each Text's offset from the transform table, so many Texts share one draw.
    system: glyphInfoLanes ? { ...system, ...glyphInfo } : system,
    // Bitmap's six vertex lanes plus the placement-slot and transform-index storage lanes, and the glyph info
    // lane when published; stableGlyphId is published but never bound.
    capabilitySet: { ...capabilities, maxBuffersPerDraw: glyphInfoLanes ? 10 : 9 },
    transformMode: 'indexed',
  };
}
/**
 * The program of one more raster format, for the `encode` of a config that draws it: append it to the programs of the
 * config's descriptor. `glyphInfoLanes` is the
 * `glyphInfo` option the config was created with.
 */
export function createTypeGpuCodecProgram<Format extends RasterFormatMetadata, Schema extends TechniqueSchemaMetadata>(
  codec: RasterCodec<Format, Schema>,
  ids: CodecIdFactory,
  glyphInfoLanes = false,
): CodecProgram {
  return createHostRasterCodecProgram(codec, programOptions(ids, glyphInfoLanes));
}
/**
 * `glyphInfoLanes` adds the glyph info lane a config publishes when one of its callbacks declares the
 * glyph parameters. A config that asks for neither publishes, uploads and binds exactly what it did without them.
 */
export function codecDescriptor(ids: CodecIdFactory, glyphInfoLanes = false): CodecDescriptor {
  const options = programOptions(ids, glyphInfoLanes);
  // A decoration rectangle is written in its paragraph's space, so its rows have no placement to look up.
  const { placementSlot: _placementSlot, ...decorationLanes } = options.system;
  return {
    capabilitySets: [options.capabilitySet],
    programs: [
      createHostRasterCodecProgram(bitmapCodec, options),
      createHostRasterCodecProgram(msdfCodec, options),
      createHostRasterCodecProgram(slugCodec, options),
      createDecorationCodecProgram({
        techniqueId: ids.technique(decorationSchema.technique),
        programId: ids.program(decorationSchema.technique, 'typegpu'),
        transformMode: 'indexed',
        system: decorationLanes,
      }),
    ],
  };
}
