import assert from 'node:assert/strict';
import test from 'node:test';

import {
  compilePlannerFrameUpdate,
  createPlannerFrameScratch,
  preparePlannerFrameUpdate,
  writePreparedPlannerFrameUpdate,
} from '../../dist/internal/frame-wire.js';
import { permanentGlyphId } from '../../dist/internal/glyph-id.js';
import { engineFrameUpdateBytes } from '../support/engine-abi.mjs';
import { textShaperAbi } from '../../dist/text-shaper-abi.js';

const ROOT_ID = permanentGlyphId('planner', 'engine-frame-wire/planner');
const CODEC_ID = permanentGlyphId('codec', 'engine-frame-wire/codec');
const FONT_STACK_ID = permanentGlyphId('font-stack', 'engine-frame-wire/font-stack');
const PARAGRAPH_ID = permanentGlyphId('paragraph', 'engine-frame-wire/paragraph');
const STYLE_ID = permanentGlyphId('style', 'engine-frame-wire/style');
const FLOW_THREAD_ID = permanentGlyphId('flow-thread', 'engine-frame-wire/flow-thread');
const REGION_ID = permanentGlyphId('region', 'engine-frame-wire/region');
const EXCLUSION_ID = permanentGlyphId('exclusion', 'engine-frame-wire/exclusion');
const INLINE_OBJECT_ID = permanentGlyphId('inline-object', 'engine-frame-wire/inline-object');
const MATERIAL_ID = permanentGlyphId('material', 'engine-frame-wire/material');
const RESOURCE_ID = permanentGlyphId('resource', 'engine-frame-wire/resource');

test('single-text direct arena bytes match an independent ABI record across semantic views and offsets', () => {
  const abi = textShaperAbi;
  const header = abi.layouts.engineUpdateRequest;
  const record = abi.layouts.engineTextMutation;
  const limits = {
    maxParagraphs: 2,
    maxClusters: 32,
    maxLines: 8,
    maxRegions: 1,
    maxExclusions: 1,
    maxInlineObjects: 1,
    maxSlotsPerBand: 1,
    maxOutputBytes: 65_536,
  };
  for (const [insert, semanticViewMask] of [
    ['', 0],
    ['A😀B', abi.engine.semanticViewMasks.all],
  ]) {
    const frame = {
      rootId: ROOT_ID,
      codecHandle: CODEC_ID,
      expectedEngineRevision: 3,
      consumedRevision: 4,
      acknowledgedPublicationGeneration: 5,
      semanticViewMask,
      limits,
      textMutations: [{ paragraphId: PARAGRAPH_ID, start: 1, deleteCount: 2, insert }],
    };
    const prepared = preparePlannerFrameUpdate(frame);
    const textOffset = Math.ceil(header.size / 4) * 4;
    const payloadOffset = insert.length === 0 ? 0 : Math.ceil((textOffset + record.size) / 2) * 2;
    const byteLength = insert.length === 0 ? textOffset + record.size : payloadOffset + insert.length * 2;
    const expected = new Uint8Array(byteLength);
    const view = new DataView(expected.buffer);
    for (const [field, value] of Object.entries({
      abiVersion: abi.version,
      byteLength,
      rootId: ROOT_ID,
      expectedEngineRevision: 3,
      consumedRevision: 4,
      acknowledgedPublicationGeneration: 5,
      codecHandle: CODEC_ID,
      capabilitySet: 1,
      semanticViewMask,
      ...limits,
      textMutationsOffset: textOffset,
      textMutationCount: 1,
    })) {
      view.setUint32(header[field], value, true);
    }
    view.setUint8(textOffset + record.opcode, abi.engine.textMutationOpcodes.replaceUtf16);
    view.setUint8(textOffset + record.encoding, abi.engine.textEncodings.utf16Le);
    view.setUint32(textOffset + record.paragraphId, PARAGRAPH_ID, true);
    view.setUint32(textOffset + record.textStart, 1, true);
    view.setUint32(textOffset + record.deleteCount, 2, true);
    view.setUint32(textOffset + record.insertOffset, payloadOffset, true);
    view.setUint32(textOffset + record.insertCount, insert.length, true);
    expected.set(Buffer.from(insert, 'utf16le'), payloadOffset);
    assert.equal(prepared.singleTextMutation, true);
    assert.equal(prepared.byteLength, byteLength);
    for (const offset of [0, 1, 8]) {
      const storage = new Uint8Array(byteLength + offset + 5).fill(0xa5);
      const arena = storage.subarray(offset, offset + byteLength);
      writePreparedPlannerFrameUpdate(
        prepared,
        arena,
        offset === 1 ? new DataView(arena.buffer, arena.byteOffset, arena.byteLength) : undefined,
      );
      assert.deepEqual(arena, expected);
      assert.ok(storage.subarray(0, offset).every((byte) => byte === 0xa5));
      assert.ok(storage.subarray(offset + byteLength).every((byte) => byte === 0xa5));
    }
  }
});

test('prepared frame writes exact bytes into a nonzero-offset request arena', () => {
  const frame = {
    rootId: ROOT_ID,
    codecHandle: CODEC_ID,
    expectedEngineRevision: 1,
    consumedRevision: 2,
    acknowledgedPublicationGeneration: 3,
    limits: {
      maxParagraphs: 2,
      maxClusters: 32,
      maxLines: 8,
      maxRegions: 1,
      maxExclusions: 1,
      maxInlineObjects: 1,
      maxSlotsPerBand: 1,
      maxOutputBytes: 65_536,
    },
    paragraphOrderMutations: [{ paragraphId: PARAGRAPH_ID, orderScope: 4, orderRank: 5 }],
    textMutations: [{ paragraphId: PARAGRAPH_ID, start: 1, deleteCount: 2, insert: 'A😀B' }],
  };
  const expected = compilePlannerFrameUpdate(frame);
  const prepared = preparePlannerFrameUpdate(frame);
  const storage = new Uint8Array(prepared.byteLength + 16).fill(0xa5);
  const arena = storage.subarray(8, 8 + prepared.byteLength);

  writePreparedPlannerFrameUpdate(prepared, arena);

  assert.equal(prepared.byteLength, expected.byteLength);
  assert.deepEqual(arena, expected);
  assert.deepEqual(storage.subarray(0, 8), new Uint8Array(8).fill(0xa5));
  assert.deepEqual(storage.subarray(8 + prepared.byteLength), new Uint8Array(8).fill(0xa5));
  assert.throws(() => writePreparedPlannerFrameUpdate(prepared, arena.subarray(1)), /exactly/u);
});

test('a bound arena view longer than the request is written without touching the bytes past it', () => {
  const frame = {
    rootId: ROOT_ID,
    codecHandle: CODEC_ID,
    expectedEngineRevision: 1,
    consumedRevision: 2,
    acknowledgedPublicationGeneration: 3,
    limits: {
      maxParagraphs: 2,
      maxClusters: 32,
      maxLines: 8,
      maxRegions: 1,
      maxExclusions: 1,
      maxInlineObjects: 1,
      maxSlotsPerBand: 1,
      maxOutputBytes: 65_536,
    },
    paragraphOrderMutations: [{ paragraphId: PARAGRAPH_ID, orderScope: 4, orderRank: 5 }],
    textMutations: [
      { paragraphId: PARAGRAPH_ID, start: 1, deleteCount: 2, insert: 'A😀B' },
      { paragraphId: PARAGRAPH_ID, start: 0, deleteCount: 0, insert: 'odd' },
      { paragraphId: PARAGRAPH_ID, start: 0, deleteCount: 0, insert: '' },
    ],
  };
  const expected = compilePlannerFrameUpdate(frame);
  const prepared = preparePlannerFrameUpdate(frame);
  // The arena starts dirty, as it is after an earlier and longer request.
  const arena = new Uint8Array(prepared.byteLength + 64).fill(0xa5);
  const view = new DataView(arena.buffer);

  writePreparedPlannerFrameUpdate(prepared, arena, view);
  assert.deepEqual(arena.subarray(0, prepared.byteLength), expected, 'padding and reserved fields are cleared');
  assert.deepEqual(arena.subarray(prepared.byteLength), new Uint8Array(64).fill(0xa5));

  const shorter = preparePlannerFrameUpdate({ ...frame, textMutations: [frame.textMutations[1]] });
  writePreparedPlannerFrameUpdate(shorter, arena, view);
  assert.deepEqual(
    arena.subarray(0, shorter.byteLength),
    compilePlannerFrameUpdate({ ...frame, textMutations: [frame.textMutations[1]] }),
    'the same views serve a request of another length',
  );
  assert.throws(() => writePreparedPlannerFrameUpdate(prepared, arena.subarray(0, 8), view), /exactly/u);
});

test('single-text preparation clears prior variable payload scratch and preserves general fallback', () => {
  const base = {
    rootId: ROOT_ID,
    codecHandle: CODEC_ID,
    expectedEngineRevision: 0,
    consumedRevision: 0,
    acknowledgedPublicationGeneration: 0,
    limits: {
      maxParagraphs: 1,
      maxClusters: 32,
      maxLines: 8,
      maxRegions: 1,
      maxExclusions: 1,
      maxInlineObjects: 1,
      maxSlotsPerBand: 1,
      maxOutputBytes: 65_536,
    },
  };
  const styled = {
    ...base,
    styleMutations: [
      {
        opcode: 'upsert',
        paragraphId: PARAGRAPH_ID,
        styleId: STYLE_ID,
        cascadeOrder: 0,
        start: 0,
        end: 1,
        value: { language: 'en', features: [{ tag: 'kern', value: 1, start: 0, end: 1 }] },
      },
    ],
  };
  const scratch = createPlannerFrameScratch();
  const first = preparePlannerFrameUpdate(styled, scratch);
  assert.equal(first.singleTextMutation, false);
  const firstBytes = new Uint8Array(first.byteLength);
  writePreparedPlannerFrameUpdate(first, firstBytes);

  const text = { ...base, textMutations: [{ paragraphId: PARAGRAPH_ID, start: 0, deleteCount: 0, insert: 'x' }] };
  const middle = preparePlannerFrameUpdate(text, scratch);
  assert.equal(middle.singleTextMutation, true);
  assert.equal(scratch.languageBytes.length, 0);
  assert.equal(scratch.featureOffsets.length, 0);
  writePreparedPlannerFrameUpdate(middle, new Uint8Array(middle.byteLength));

  const last = preparePlannerFrameUpdate(styled, scratch);
  assert.equal(last.singleTextMutation, false);
  const lastBytes = new Uint8Array(last.byteLength);
  writePreparedPlannerFrameUpdate(last, lastBytes);
  assert.deepEqual(lastBytes, firstBytes);
  assert.throws(() => writePreparedPlannerFrameUpdate(last, lastBytes.subarray(1)), /exactly/u);
  writePreparedPlannerFrameUpdate(last, lastBytes);
  assert.deepEqual(lastBytes, firstBytes);
});

test('text request payloads preserve every UTF-16 unit at odd and even lengths and arena offsets', () => {
  let seed = 0x12345678;
  const lengths = [0, 1, 2, 3, 4, 7, 8, 31, 64, 127, 128, 129, 22_000];
  const payload = textShaperAbi.layouts.engineTextMutation;
  for (const length of lengths) {
    const units = Array.from({ length }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed >>> 16;
    });
    const insert = units.map((unit) => String.fromCharCode(unit)).join('');
    const prepared = preparePlannerFrameUpdate({
      rootId: ROOT_ID,
      codecHandle: CODEC_ID,
      expectedEngineRevision: 0,
      consumedRevision: 0,
      acknowledgedPublicationGeneration: 0,
      limits: {
        maxParagraphs: 1,
        maxClusters: 32_000,
        maxLines: 8,
        maxRegions: 1,
        maxExclusions: 1,
        maxInlineObjects: 1,
        maxSlotsPerBand: 1,
        maxOutputBytes: 65_536,
      },
      // The leading odd-length insertion also exercises a payload only aligned to two bytes.
      textMutations: [
        { paragraphId: PARAGRAPH_ID, start: 0, deleteCount: 0, insert: '\u0000' },
        { paragraphId: PARAGRAPH_ID, start: 1, deleteCount: 0, insert },
      ],
    });
    for (const offset of [0, 1, 3, 8]) {
      const storage = new Uint8Array(prepared.byteLength + offset + 5).fill(0xa5);
      const arena = storage.subarray(offset, offset + prepared.byteLength);
      writePreparedPlannerFrameUpdate(prepared, arena);
      const view = new DataView(arena.buffer, arena.byteOffset, arena.byteLength);
      const record = prepared.offsets.textOffset + payload.size;
      const start = view.getUint32(record + payload.insertOffset, true);
      assert.equal(view.getUint32(record + payload.insertCount, true), length);
      assert.deepEqual(arena.subarray(start, start + length * 2), new Uint8Array(Buffer.from(insert, 'utf16le')));
      assert.ok(storage.subarray(0, offset).every((byte) => byte === 0xa5));
      assert.ok(storage.subarray(offset + prepared.byteLength).every((byte) => byte === 0xa5));
    }
  }
});

test('production frame compiler preserves the established benchmark request bytes', async () => {
  const abi = textShaperAbi;
  const text = 'A😀B';
  const units = Array.from({ length: text.length }, (_, index) => text.charCodeAt(index));
  const limits = { maxClusters: 8, maxLines: 8, maxOutputBytes: 65_536 };
  const expected = engineFrameUpdateBytes(abi, {
    rootId: ROOT_ID,
    codecHandle: CODEC_ID,
    fontStackHandle: FONT_STACK_ID,
    paragraphId: PARAGRAPH_ID,
    styleId: STYLE_ID,
    flowThreadId: FLOW_THREAD_ID,
    regionId: REGION_ID,
    transformIndex: 1,
    textMutation: { start: 0, deleteCount: 0, insert: units },
    style: { textEnd: text.length, fontSize: 24, lineHeight: 1.2, rasterPixelRatio: 2 },
    geometry: { width: 320, height: 180, maxLines: 8, revision: 9 },
    limits,
  });
  const actual = compilePlannerFrameUpdate({
    rootId: ROOT_ID,
    codecHandle: CODEC_ID,
    expectedEngineRevision: 0,
    consumedRevision: 0,
    acknowledgedPublicationGeneration: 0,
    limits: {
      ...limits,
      maxParagraphs: 1,
      maxRegions: 1,
      maxExclusions: 1,
      maxInlineObjects: 1,
      maxSlotsPerBand: 1,
    },
    paragraphMutations: [{ opcode: 'upsert', paragraphId: PARAGRAPH_ID, order: 0 }],
    textMutations: [{ paragraphId: PARAGRAPH_ID, start: 0, deleteCount: 0, insert: text }],
    styleMutations: [
      {
        opcode: 'upsert',
        paragraphId: PARAGRAPH_ID,
        styleId: STYLE_ID,
        cascadeOrder: 0,
        start: 0,
        end: text.length,
        root: true,
        value: { fontStackHandle: FONT_STACK_ID, fontSize: 24, lineHeight: 1.2, rasterPixelRatio: 2 },
      },
    ],
    constraints: [
      {
        paragraphId: PARAGRAPH_ID,
        flowThreadId: FLOW_THREAD_ID,
        geometryRevision: 0,
        width: 320,
        height: 180,
        viewportBlockStart: 0,
        viewportBlockEnd: 180,
        resumeBlockOffset: 0,
        maxLines: 8,
        regionStart: 0,
        resumeCluster: 0,
        regionCount: 1,
        resumeRegion: 0,
        widthMode: 'exact',
        heightMode: 'exact',
        wrap: 'word',
        align: 'start',
        overflow: 'visible',
        blockAlign: 'start',
      },
    ],
    regions: [
      {
        id: REGION_ID,
        geometryRevision: 9,
        transformIndex: 1,
        shape: 'rectangle',
        exclusionStart: 0,
        exclusionCount: 0,
        writingMode: 'horizontal-tb',
        textOrientation: 'mixed',
        inlineStart: 0,
        blockStart: 0,
        inlineEnd: 320,
        blockEnd: 180,
        clipInlineStart: 0,
        clipBlockStart: 0,
        clipInlineEnd: 320,
        clipBlockEnd: 180,
      },
    ],
  });
  assert.deepEqual(actual, expected);
});

test('production frame compiler carries full style, polygon, exclusion, and inline-object payloads', async () => {
  const abi = textShaperAbi;
  const bytes = compilePlannerFrameUpdate({
    rootId: ROOT_ID,
    codecHandle: CODEC_ID,
    expectedEngineRevision: 3,
    consumedRevision: 4,
    acknowledgedPublicationGeneration: 5,
    semanticViewMask: abi.engine.semanticViewMasks.all,
    compositingIndependent: true,
    publishBindings: true,
    limits: {
      maxParagraphs: 4,
      maxClusters: 32,
      maxLines: 16,
      maxRegions: 2,
      maxExclusions: 2,
      maxInlineObjects: 2,
      maxSlotsPerBand: 3,
      maxOutputBytes: 1_048_576,
    },
    paragraphMutations: [{ opcode: 'upsert', paragraphId: PARAGRAPH_ID, order: 2 }],
    textMutations: [{ paragraphId: PARAGRAPH_ID, start: 0, deleteCount: 0, insert: 'hello' }],
    styleMutations: [
      {
        opcode: 'upsert',
        paragraphId: PARAGRAPH_ID,
        styleId: STYLE_ID,
        cascadeOrder: 2,
        start: 1,
        end: 5,
        root: true,
        value: {
          fontStackHandle: FONT_STACK_ID,
          materialId: MATERIAL_ID,
          language: 'ja',
          features: [{ tag: 'kern', value: 1, start: 1, end: 5 }],
          fontSize: 18,
          lineHeight: 1.25,
          letterSpacing: 0.5,
          wordSpacing: 1.5,
          baselineShift: -2,
          rasterPixelRatio: 2,
          direction: 'rtl',
          foregroundRgba: 0x1122_3344,
          opacity: 0.75,
          outline: { rgba: 0x99aa_bbcc, width: 1.5 },
          shadow: { rgba: 0xddee_ff11, offsetX: 2, offsetY: -3 },
          decoration: {
            style: 'solid',
            rgba: 0x5566_7788,
            underline: true,
            lineThrough: true,
            skipInk: true,
            thickness: 1,
            offset: 2,
          },
        },
      },
    ],
    constraints: [
      {
        paragraphId: PARAGRAPH_ID,
        flowThreadId: FLOW_THREAD_ID,
        geometryRevision: 1,
        width: 100,
        height: 100,
        viewportBlockStart: 0,
        viewportBlockEnd: 100,
        resumeBlockOffset: 0,
        maxLines: 16,
        regionStart: 0,
        resumeCluster: 0,
        regionCount: 1,
        resumeRegion: 0,
        widthMode: 'exact',
        heightMode: 'exact',
        wrap: 'word',
        align: 'start',
        overflow: 'visible',
        blockAlign: 'start',
      },
    ],
    regions: [
      {
        id: REGION_ID,
        geometryRevision: 1,
        transformIndex: 1,
        shape: 'polygon',
        vertices: [
          { inline: 0, block: 0 },
          { inline: 100, block: 0 },
          { inline: 100, block: 100 },
        ],
        exclusionStart: 0,
        exclusionCount: 1,
        writingMode: 'vertical-rl',
        textOrientation: 'upright',
        inlineStart: 0,
        blockStart: 0,
        inlineEnd: 100,
        blockEnd: 100,
        clipInlineStart: 0,
        clipBlockStart: 0,
        clipInlineEnd: 100,
        clipBlockEnd: 100,
      },
    ],
    exclusions: [
      {
        id: EXCLUSION_ID,
        regionId: REGION_ID,
        geometryRevision: 1,
        shape: 'polygon',
        vertices: [
          { inline: 20, block: 20 },
          { inline: 40, block: 20 },
          { inline: 30, block: 40 },
        ],
        wrapSide: 'largest',
        inlineStart: 20,
        blockStart: 20,
        inlineEnd: 40,
        blockEnd: 40,
        marginInline: 2,
        marginBlock: 3,
      },
    ],
    inlineObjects: [
      {
        paragraphId: PARAGRAPH_ID,
        id: INLINE_OBJECT_ID,
        contentRevision: 1,
        textOffset: 4,
        materialId: MATERIAL_ID,
        resourceId: RESOURCE_ID,
        resourceGeneration: 1,
        inlineExtent: 12,
        blockExtent: 14,
        baselineOffset: 2,
        marginInlineStart: 1,
        marginInlineEnd: 1,
        marginBlockStart: 0,
        marginBlockEnd: 0,
        baselineAlignment: 'alphabetic',
      },
    ],
  });
  const request = abi.layouts.engineUpdateRequest;
  const header = new DataView(bytes.buffer, bytes.byteOffset, request.size);
  assert.equal(
    header.getUint32(request.flags, true),
    abi.engine.frameFlags.compositingIndependent | abi.engine.frameFlags.publishBindings,
  );
  assert.equal(header.getUint32(request.byteLength, true), bytes.byteLength);
  assert.equal(header.getUint32(request.textMutationCount, true), 1);
  assert.equal(header.getUint32(request.styleMutationCount, true), 1);
  assert.equal(header.getUint32(request.regionCount, true), 1);
  assert.equal(header.getUint32(request.exclusionCount, true), 1);
  assert.equal(header.getUint32(request.inlineObjectCount, true), 1);
  assert.equal(header.getUint32(request.codecParametersLength, true), 0);
  assert.equal(header.getUint32(request.codecParametersOffset, true), 0);
  const styleOffset = header.getUint32(request.styleMutationsOffset, true);
  const style = abi.layouts.engineStyleMutation;
  const styleView = new DataView(bytes.buffer, bytes.byteOffset + styleOffset, style.size);
  assert.equal(styleView.getUint32(style.paragraphId, true), PARAGRAPH_ID);
  assert.equal(styleView.getUint8(style.direction), 2);
  assert.equal(styleView.getUint16(style.languageLength, true), 2);
  assert.equal(styleView.getUint16(style.featureCount, true), 1);
  assert.equal(styleView.getUint32(style.materialId, true), MATERIAL_ID);
  assert.equal(styleView.getUint32(style.decorationFlags, true), 13);
  const inlineObjectOffset = header.getUint32(request.inlineObjectsOffset, true);
  const inlineObject = abi.layouts.engineInlineObject;
  const inlineObjectView = new DataView(bytes.buffer, bytes.byteOffset + inlineObjectOffset, inlineObject.size);
  assert.equal(inlineObjectView.getUint32(inlineObject.paragraphId, true), PARAGRAPH_ID);
  assertOwnedFrameRangesDoNotOverlap(bytes, abi);
});

test('style payloads stay in per-record order when several paragraphs carry language and features', async () => {
  // Per-record allocation prevents languages and features from interleaving across styled paragraphs.
  const abi = textShaperAbi;
  const styleMutation = (paragraphId) => ({
    opcode: 'upsert',
    paragraphId,
    styleId: permanentGlyphId('style', `engine-frame-wire/style/${paragraphId}`),
    cascadeOrder: 0,
    start: 0,
    end: 5,
    root: true,
    value: {
      fontStackHandle: FONT_STACK_ID,
      language: 'en',
      features: [
        { tag: 'kern', value: 1, start: 0, end: 5 },
        { tag: 'liga', value: 1, start: 0, end: 5 },
      ],
      fontSize: 16,
      lineHeight: 1.25,
      rasterPixelRatio: 1,
    },
  });
  const paragraphIds = Array.from({ length: 4 }, (_, index) =>
    permanentGlyphId('paragraph', `engine-frame-wire/paragraph/${index}`),
  );
  const bytes = compilePlannerFrameUpdate({
    rootId: ROOT_ID,
    codecHandle: CODEC_ID,
    expectedEngineRevision: 0,
    consumedRevision: 0,
    acknowledgedPublicationGeneration: 0,
    semanticViewMask: 0,
    compositingIndependent: false,
    limits: {
      maxParagraphs: 4,
      maxClusters: 32,
      maxLines: 16,
      maxRegions: 4,
      maxExclusions: 1,
      maxInlineObjects: 1,
      maxSlotsPerBand: 8,
      maxOutputBytes: 1_048_576,
    },
    paragraphMutations: paragraphIds.map((paragraphId, order) => ({ opcode: 'upsert', paragraphId, order })),
    styleMutations: paragraphIds.map(styleMutation),
  });

  const request = abi.layouts.engineUpdateRequest;
  const style = abi.layouts.engineStyleMutation;
  const header = new DataView(bytes.buffer, bytes.byteOffset, request.size);
  const styleOffset = header.getUint32(request.styleMutationsOffset, true);
  let previousPayloadEnd = styleOffset + paragraphIds.length * style.size;
  for (const [index] of paragraphIds.entries()) {
    const view = new DataView(bytes.buffer, bytes.byteOffset + styleOffset + index * style.size, style.size);
    const languageOffset = view.getUint32(style.languageOffset, true);
    const languageLength = view.getUint16(style.languageLength, true);
    const featuresOffset = view.getUint32(style.featuresOffset, true);
    const featureCount = view.getUint16(style.featureCount, true);
    for (const [start, end] of [
      [languageOffset, languageOffset + languageLength],
      [featuresOffset, featuresOffset + featureCount * abi.layouts.feature.size],
    ]) {
      assert.ok(
        start >= previousPayloadEnd,
        `style ${index} payload at ${start} must not start before the previous payload end ${previousPayloadEnd}`,
      );
      previousPayloadEnd = end;
    }
  }
  assert.equal(previousPayloadEnd, bytes.byteLength);
});

test('production frame compiler encodes typography controls and their defaults', async () => {
  const abi = textShaperAbi;
  const constraint = (typography) => ({
    paragraphId: PARAGRAPH_ID,
    flowThreadId: FLOW_THREAD_ID,
    geometryRevision: 1,
    width: 320,
    height: 180,
    viewportBlockStart: 0,
    viewportBlockEnd: 180,
    resumeBlockOffset: 0,
    maxLines: 8,
    regionStart: 0,
    resumeCluster: 0,
    regionCount: 1,
    resumeRegion: 0,
    widthMode: 'exact',
    heightMode: 'exact',
    wrap: 'word',
    align: 'justify',
    overflow: 'visible',
    blockAlign: 'start',
    ...typography,
  });
  const compile = (typography) =>
    compilePlannerFrameUpdate({
      rootId: ROOT_ID,
      codecHandle: CODEC_ID,
      expectedEngineRevision: 0,
      consumedRevision: 0,
      acknowledgedPublicationGeneration: 0,
      limits: {
        maxParagraphs: 1,
        maxClusters: 8,
        maxLines: 8,
        maxRegions: 1,
        maxExclusions: 1,
        maxInlineObjects: 1,
        maxSlotsPerBand: 1,
        maxOutputBytes: 65_536,
      },
      constraints: [constraint(typography)],
      regions: [
        {
          id: REGION_ID,
          geometryRevision: 1,
          transformIndex: 1,
          shape: 'rectangle',
          exclusionStart: 0,
          exclusionCount: 0,
          writingMode: 'horizontal-tb',
          textOrientation: 'mixed',
          inlineStart: 0,
          blockStart: 0,
          inlineEnd: 320,
          blockEnd: 180,
          clipInlineStart: 0,
          clipBlockStart: 0,
          clipInlineEnd: 320,
          clipBlockEnd: 180,
        },
      ],
    });

  const layout = abi.layouts.engineConstraint;
  const request = abi.layouts.engineUpdateRequest;
  const record = (bytes) => {
    const header = new DataView(bytes.buffer, bytes.byteOffset, request.size);
    const offset = header.getUint32(request.constraintsOffset, true);
    return new DataView(bytes.buffer, bytes.byteOffset + offset, layout.size);
  };

  const fullBytes = compile({
    firstLineIndent: 24,
    spaceBefore: 8,
    spaceAfter: 4,
    justify: { minWordSpaceRatio: 0.75, maxWordSpaceRatio: 2.5, letterSpaceExpansion: 0.5 },
    lastLine: 'justify',
    dropCap: {
      lines: 3,
      align: 'baseline',
      side: 'inline-end',
      marginInline: 6,
      marginBlock: 2,
      contour: [
        { inline: 0, block: 0 },
        { inline: 1, block: 0 },
        { inline: 0, block: 1 },
      ],
    },
  });
  const full = record(fullBytes);
  assert.equal(full.getFloat32(layout.firstLineIndent, true), 24);
  assert.equal(full.getFloat32(layout.spaceBefore, true), 8);
  assert.equal(full.getFloat32(layout.spaceAfter, true), 4);
  assert.equal(full.getFloat32(layout.justifyMinWordSpaceRatio, true), 0.75);
  assert.equal(full.getFloat32(layout.justifyMaxWordSpaceRatio, true), 2.5);
  assert.equal(full.getFloat32(layout.justifyLetterSpaceExpansion, true), 0.5);
  assert.equal(full.getUint8(layout.lastLine), abi.engine.lastLinePolicies.justify);
  assert.equal(full.getUint8(layout.dropCapLines), 3);
  assert.equal(full.getUint8(layout.dropCapAlignment), abi.engine.dropCapAlignments.baseline);
  assert.equal(full.getUint8(layout.dropCapSide), abi.engine.dropCapSides.inlineEnd);
  assert.equal(full.getFloat32(layout.dropCapMarginInline, true), 6);
  assert.equal(full.getFloat32(layout.dropCapMarginBlock, true), 2);
  assert.equal(full.getUint16(layout.dropCapVertexCount, true), 3);
  assert.equal(full.getUint16(layout.dropCapReserved, true), 0);
  const contourOffset = full.getUint32(layout.dropCapVerticesOffset, true);
  const contour = new DataView(
    fullBytes.buffer,
    fullBytes.byteOffset + contourOffset,
    3 * abi.layouts.engineFlowVertex.size,
  );
  assert.deepEqual(
    Array.from({ length: 3 }, (_, index) => [
      contour.getFloat32(index * abi.layouts.engineFlowVertex.size + abi.layouts.engineFlowVertex.inline, true),
      contour.getFloat32(index * abi.layouts.engineFlowVertex.size + abi.layouts.engineFlowVertex.block, true),
    ]),
    [
      [0, 0],
      [1, 0],
      [0, 1],
    ],
  );

  const defaults = record(compile({}));
  assert.equal(defaults.getFloat32(layout.firstLineIndent, true), 0);
  assert.equal(defaults.getFloat32(layout.spaceBefore, true), 0);
  assert.equal(defaults.getFloat32(layout.spaceAfter, true), 0);
  assert.equal(defaults.getFloat32(layout.justifyMinWordSpaceRatio, true), 0);
  assert.equal(defaults.getFloat32(layout.justifyMaxWordSpaceRatio, true), 0);
  assert.equal(defaults.getFloat32(layout.justifyLetterSpaceExpansion, true), 0);
  assert.equal(defaults.getUint8(layout.lastLine), abi.engine.lastLinePolicies.auto);
  assert.equal(defaults.getUint8(layout.dropCapLines), 0);
  assert.equal(defaults.getUint8(layout.dropCapAlignment), 0);
  assert.equal(defaults.getUint8(layout.dropCapSide), 0);
  assert.equal(defaults.getFloat32(layout.dropCapMarginInline, true), 0);
  assert.equal(defaults.getFloat32(layout.dropCapMarginBlock, true), 0);
  assert.equal(defaults.getUint32(layout.dropCapVerticesOffset, true), 0);
  assert.equal(defaults.getUint16(layout.dropCapVertexCount, true), 0);

  assert.throws(() => compile({ firstLineIndent: Number.NaN }), /firstLineIndent/);
  assert.throws(() => compile({ dropCap: { lines: 256 } }), /dropCap lines/);
});

function assertOwnedFrameRangesDoNotOverlap(bytes, abi) {
  const request = abi.layouts.engineUpdateRequest;
  const header = new DataView(bytes.buffer, bytes.byteOffset, request.size);
  const ranges = [];
  const add = (label, start, count, stride) => {
    if (count === 0) return;
    ranges.push({ label, start, end: start + count * stride });
  };
  for (const [label, offsetField, countField, layout] of [
    ['paragraph mutations', 'paragraphMutationsOffset', 'paragraphMutationCount', abi.layouts.engineParagraphMutation],
    [
      'paragraph order mutations',
      'paragraphOrderMutationsOffset',
      'paragraphOrderMutationCount',
      abi.layouts.engineParagraphOrderMutation,
    ],
    ['text mutations', 'textMutationsOffset', 'textMutationCount', abi.layouts.engineTextMutation],
    ['style mutations', 'styleMutationsOffset', 'styleMutationCount', abi.layouts.engineStyleMutation],
    ['constraints', 'constraintsOffset', 'constraintCount', abi.layouts.engineConstraint],
    ['regions', 'regionsOffset', 'regionCount', abi.layouts.engineRegion],
    ['exclusions', 'exclusionsOffset', 'exclusionCount', abi.layouts.engineExclusion],
    ['inline objects', 'inlineObjectsOffset', 'inlineObjectCount', abi.layouts.engineInlineObject],
  ]) {
    add(label, header.getUint32(request[offsetField], true), header.getUint32(request[countField], true), layout.size);
  }

  const addRecordPayloads = (tableName, tableLayout, countField, payloads) => {
    const tableOffset = header.getUint32(request[`${tableName}Offset`], true);
    const count = header.getUint32(request[countField], true);
    for (let index = 0; index < count; index += 1) {
      const record = new DataView(
        bytes.buffer,
        bytes.byteOffset + tableOffset + index * tableLayout.size,
        tableLayout.size,
      );
      for (const [label, offsetField, countFieldName, stride] of payloads) {
        add(
          `${label} ${index}`,
          record.getUint32(tableLayout[offsetField], true),
          record.getUint16(tableLayout[countFieldName], true),
          stride,
        );
      }
    }
  };
  addRecordPayloads('styleMutations', abi.layouts.engineStyleMutation, 'styleMutationCount', [
    ['style language', 'languageOffset', 'languageLength', 1],
    ['style features', 'featuresOffset', 'featureCount', abi.layouts.feature.size],
  ]);

  const text = abi.layouts.engineTextMutation;
  const textOffset = header.getUint32(request.textMutationsOffset, true);
  const textCount = header.getUint32(request.textMutationCount, true);
  for (let index = 0; index < textCount; index += 1) {
    const record = new DataView(bytes.buffer, bytes.byteOffset + textOffset + index * text.size, text.size);
    add(
      `text payload ${index}`,
      record.getUint32(text.insertOffset, true),
      record.getUint32(text.insertCount, true),
      2,
    );
  }

  for (const [tableName, countField, layout] of [
    ['regions', 'regionCount', abi.layouts.engineRegion],
    ['exclusions', 'exclusionCount', abi.layouts.engineExclusion],
  ]) {
    const tableOffset = header.getUint32(request[`${tableName}Offset`], true);
    const count = header.getUint32(request[countField], true);
    for (let index = 0; index < count; index += 1) {
      const record = new DataView(bytes.buffer, bytes.byteOffset + tableOffset + index * layout.size, layout.size);
      add(
        `${tableName} vertices ${index}`,
        record.getUint32(layout.verticesOffset, true),
        record.getUint16(layout.vertexCount, true),
        abi.layouts.engineFlowVertex.size,
      );
    }
  }

  ranges.sort((left, right) => left.start - right.start);
  let previousEnd = request.size;
  for (const range of ranges) {
    assert.ok(range.start >= previousEnd, `${range.label} overlaps the prior package-owned range`);
    assert.ok(range.end <= bytes.byteLength, `${range.label} exceeds the package-owned request`);
    previousEnd = range.end;
  }
}
