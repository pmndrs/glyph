import type { CodecBufferId, CodecCapabilitySet, CodecDescriptor, CodecIdFactory } from '../../index.js';
import { id } from '../../config/codec.js';
import { defineCodecBuffers } from '../../config/schema.js';
import { createDecorationCodecProgram, decorationSchema } from '../../config/decoration.js';
import { createHostRasterCodecProgram } from '../../config/raster-host.js';
import { bitmapCodec } from '../../raster/bitmap.js';
import { msdfCodec } from '../../raster/msdf.js';
import { slugCodec } from '../../raster/slug.js';
import { rasterRegistry } from './raster-registry.js';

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
/**
 * `glyphInfoLanes` adds the glyph info lane a config publishes when one of its callbacks declares the
 * glyph parameters. A config that asks for neither publishes, uploads and binds exactly what it did without them.
 */
export function codecDescriptor(ids: CodecIdFactory, glyphInfoLanes = false): CodecDescriptor {
  const capabilitySet: CodecCapabilitySet = {
    ...capabilities,
    // Bitmap's six vertex lanes plus the placement-slot and transform-index storage lanes, and the glyph info
    // lane when published; stableGlyphId is published but never bound.
    maxBuffersPerDraw: glyphInfoLanes ? 10 : 9,
  };
  // Batched programs read each Text's offset from the transform table, so many Texts share one draw.
  const lanes = glyphInfoLanes ? { ...system, ...glyphInfo } : system;
  // A decoration rectangle is written in its paragraph's space, so its rows have no placement to look up.
  const { placementSlot: _placementSlot, ...decorationLanes } = lanes;
  const options = {
    ids,
    namespace: 'typegpu',
    system: lanes,
    capabilitySet,
    transformMode: 'indexed',
  } as const;
  return {
    capabilitySets: [capabilitySet],
    programs: [
      createHostRasterCodecProgram(bitmapCodec, options),
      createHostRasterCodecProgram(msdfCodec, options),
      createHostRasterCodecProgram(slugCodec, options),
      ...Array.from(rasterRegistry.values(), ({ compile }) => compile(options)),
      createDecorationCodecProgram({
        techniqueId: ids.technique(decorationSchema.technique),
        programId: ids.program(decorationSchema.technique, 'typegpu'),
        transformMode: 'indexed',
        system: decorationLanes,
      }),
    ],
  };
}
