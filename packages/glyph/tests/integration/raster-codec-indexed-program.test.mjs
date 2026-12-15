import assert from 'node:assert/strict';
import test from 'node:test';

import { glyph } from '@pmndrs/glyph';
import { bitmapCodec, createRasterCodecProgram, defineCodecBuffers, id } from '@pmndrs/glyph/core';

await glyph.init();

const system = defineCodecBuffers({
  stableGlyphId: { id: id.buffer('test.indexed-program/stable-glyph'), scalar: 'u32', lanes: ['stableGlyphId'] },
  transformIndex: { id: id.buffer('test.indexed-program/transform-index'), scalar: 'u32', lanes: ['transformIndex'] },
  placementSlot: { id: id.buffer('test.indexed-program/placement-slot'), scalar: 'u32', lanes: ['placementSlot'] },
});
const directSystem = defineCodecBuffers({
  stableGlyphId: system.stableGlyphId,
  placementSlot: system.placementSlot,
});
// The bitmap technique publishes six schema buffers; each host system buffer adds one more per draw.
const BITMAP_TECHNIQUE_BUFFERS = 6;

function capabilitySet(maxBuffersPerDraw) {
  return Object.freeze({
    capabilities: Object.freeze(['alias-vec2', 'alias-vec4', 'ordered-direct']),
    maxBufferBytes: 16 * 1024 * 1024,
    updateAlignment: 4,
    coalesceGapBytes: 128,
    rangeCallPenaltyBytes: 256,
    maxBuffersPerDraw,
    maxResourcesPerDraw: 4,
    maxIndirectDraws: 0,
    fragmentationBudget: 8,
    wholeBufferThresholdBasisPoints: 7_500,
  });
}

function programOptions(transformMode, maxBuffersPerDraw, ids) {
  return {
    namespace: 'indexed-program-test',
    system: transformMode === 'indexed' ? system : directSystem,
    capabilitySet: capabilitySet(maxBuffersPerDraw),
    transformMode,
    ids,
  };
}

test('createRasterCodecProgram rejects a capability set that cannot bind every buffer of the assembled program', () => {
  const directBuffers = BITMAP_TECHNIQUE_BUFFERS + 2;
  assert.doesNotThrow(() => createRasterCodecProgram(bitmapCodec, programOptions('direct', directBuffers)));
  assert.throws(() => createRasterCodecProgram(bitmapCodec, programOptions('direct', directBuffers - 1)), {
    name: 'RangeError',
    message:
      /needs 8 buffers per draw \(6 technique buffers plus stableGlyphId, placementSlot\) but the capability set binds at most 7/,
  });
  assert.doesNotThrow(() => createRasterCodecProgram(bitmapCodec, programOptions('indexed', directBuffers + 1)));
  assert.throws(() => createRasterCodecProgram(bitmapCodec, programOptions('indexed', directBuffers)), {
    name: 'RangeError',
    message:
      /needs 9 buffers per draw \(6 technique buffers plus stableGlyphId, placementSlot, transformIndex\) but the capability set binds at most 8/,
  });
});
