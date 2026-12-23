// Fixtures and helpers the three-*.test.mjs files share. Importing it instruments the next shaper instance, so the
// counters see every engine call of the importing file.
import assert from 'node:assert/strict';
import { after } from 'node:test';
import { glyph } from '@pmndrs/glyph';
import { loadFont } from '../../dist/loader.js';
import { ThreeConfig } from '@pmndrs/glyph/three';
import * as THREE from 'three/webgpu';
import { threeSystemBuffers } from '../../dist/three/codec.js';
import { textShaperAbi } from '../../dist/text-shaper-abi.js';

export const fontUrl = new URL('../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb', import.meta.url);

export const amiriFontUrl = new URL('../../../../benches/fixtures/rendering/amiri-bitmap-16.font.glb', import.meta.url);

export const sourceSerifFontUrl = new URL(
  '../../../../benches/fixtures/rendering/source-serif-4-bitmap-16.font.glb',
  import.meta.url,
);

export const iconSlugFontUrl = new URL(
  '../../../../benches/fixtures/rendering/font-awesome-free-6.7.2-slug.font.glb',
  import.meta.url,
);

export const interSlugFontUrl = new URL('../../../../benches/fixtures/rendering/inter-slug.font.glb', import.meta.url);

export const multiTechniqueFontUrl = new URL(
  '../../../../apps/r3f-hello-world/assets/inter-latin.font.glb',
  import.meta.url,
);

export const glyphAttribute = (bufferId) => `_pmndrsGlyph_${bufferId}`;

export const instrumentedGlyph = instrumentNextGlyphEngine();

let nextThreeTestHandle = 1;

after(() => instrumentedGlyph.restoreInstantiate());

export async function createThreeTestHandle(t, config = ThreeConfig) {
  await glyph.init();
  const handle = glyph.handle(`three:integration:case:${String(nextThreeTestHandle++)}`, config);
  t.after(() => handle.dispose());
  return handle;
}

export function observeThreeRootPreparation(observe) {
  return {
    ...ThreeConfig,
    root: {
      create(context) {
        return ThreeConfig.root.create({
          ...context,
          create(extension, options) {
            const prepare = options.shape?.prepare;
            return context.create(extension, {
              ...options,
              shape: {
                ...options.shape,
                prepare() {
                  const prepared = prepare?.();
                  observe(context.name);
                  return prepared;
                },
              },
            });
          },
        });
      },
    },
  };
}

export function instrumentNextGlyphEngine() {
  const abi = textShaperAbi;
  const originalInstantiate = WebAssembly.instantiate;
  let crossings = 0;
  let measureCrossings = 0;
  let prepareBatchCrossings = 0;
  let arenaQueries = 0;
  let latestRequest;
  let latestMeasurementRequest;
  // The request of the latest preparation by either route: one read, or the last root of a frame's batch.
  let latestPreparationRequest;
  let latestUpdateFlags = 0;
  let latestUpdateGeneration = 0;
  let latestSemanticByteLength = 0;
  let latestSemanticRecordCount = 0;
  let latestSemanticParagraphCount = 0;
  let latestPlanCounts;
  let borrowedGlyphRangeCalls = 0;
  let borrowedLayoutCalls = 0;
  let borrowedGlyphRangeCounts = [];
  let latestBorrowedLayout;
  let rawBorrowGlyphs;
  let latestBatchCount = 0;
  let latestBatchRootIds = [];
  WebAssembly.instantiate = async (source, imports) => {
    const instance = await originalInstantiate(source, imports);
    const exports = { ...instance.exports };
    const update = exports[abi.functions.textUpdate];
    assert.equal(typeof update, 'function', 'instrumented shaper must export text_update');
    const captureResult = (resultPointer) => {
      const result = abi.layouts.engineResult;
      const semantic = abi.layouts.engineSemanticView;
      const memory = new DataView(exports.memory.buffer);
      latestUpdateFlags = memory.getUint32(resultPointer + result.flags, true);
      latestUpdateGeneration = memory.getUint32(resultPointer + result.publicationGeneration, true);
      latestSemanticRecordCount = memory.getUint32(resultPointer + result.semanticViewCount, true);
      latestSemanticByteLength = latestSemanticRecordCount * semantic.size;
      latestSemanticParagraphCount = 0;
      latestPlanCounts = {
        buffers: memory.getUint32(resultPointer + result.bufferCount, true),
        draws: memory.getUint32(resultPointer + result.drawCount, true),
        patches: memory.getUint32(resultPointer + result.patchCount, true),
        primitives: memory.getUint32(resultPointer + result.primitiveCount, true),
        resources: memory.getUint32(resultPointer + result.resourceCount, true),
        retirements: memory.getUint32(resultPointer + result.retirementCount, true),
      };
      const semanticOffset = memory.getUint32(resultPointer + result.semanticViewsOffset, true);
      for (let index = 0; index < latestSemanticRecordCount; index += 1) {
        const record = resultPointer + semanticOffset + index * semantic.size;
        const kind = memory.getUint16(record + semantic.kind, true);
        if (kind === abi.engine.semanticKinds.paragraphMeasurement) latestSemanticParagraphCount += 1;
      }
    };
    exports[abi.functions.textUpdate] = (...arguments_) => {
      crossings += 1;
      latestBatchCount = 1;
      const [, pointer, length] = arguments_;
      latestRequest = new Uint8Array(exports.memory.buffer, pointer, length).slice();
      const resultPointer = update(...arguments_);
      if (resultPointer !== 0) captureResult(resultPointer);
      return resultPointer;
    };
    const updateBatch = exports[abi.functions.textUpdateBatch];
    const requestPointer = exports[abi.functions.requestPointer];
    assert.equal(typeof updateBatch, 'function', 'instrumented shaper must export text_update_batch');
    assert.equal(typeof requestPointer, 'function', 'instrumented shaper must export request_ptr');
    for (const name of [abi.functions.requestPointer, abi.functions.requestCapacity]) {
      const query = exports[name];
      exports[name] = (...arguments_) => {
        arenaQueries += 1;
        return query(...arguments_);
      };
    }
    exports[abi.functions.textUpdateBatch] = (pointer, count) => {
      crossings += 1;
      latestBatchCount = count;
      latestBatchRootIds = [];
      const entry = abi.layouts.engineUpdateBatchEntry;
      const before = new DataView(exports.memory.buffer, pointer, count * entry.size);
      for (let index = 0; index < count; index += 1) {
        const offset = index * entry.size;
        const rootId = before.getUint32(offset + entry.rootId, true);
        latestBatchRootIds.push(rootId);
        const length = before.getUint32(offset + entry.requestLength, true);
        const request = requestPointer(rootId);
        latestRequest = new Uint8Array(exports.memory.buffer, request, length).slice();
      }
      const status = updateBatch(pointer, count);
      const results = new DataView(exports.memory.buffer, pointer, count * entry.size);
      for (let index = 0; index < count; index += 1) {
        const resultPointer = results.getUint32(index * entry.size + entry.resultPointer, true);
        if (resultPointer === 0) continue;
        captureResult(resultPointer);
      }
      return status;
    };
    const prepareBatch = exports[abi.functions.prepareBatch];
    assert.equal(typeof prepareBatch, 'function', 'instrumented shaper must export prepare_batch');
    exports[abi.functions.prepareBatch] = (pointer, count) => {
      prepareBatchCrossings += 1;
      const entry = abi.layouts.engineUpdateBatchEntry;
      const entries = new DataView(exports.memory.buffer, pointer, count * entry.size);
      for (let index = 0; index < count; index += 1) {
        const offset = index * entry.size;
        const rootId = entries.getUint32(offset + entry.rootId, true);
        const length = entries.getUint32(offset + entry.requestLength, true);
        latestPreparationRequest = new Uint8Array(exports.memory.buffer, requestPointer(rootId), length).slice();
      }
      return prepareBatch(pointer, count);
    };
    const measure = exports[abi.functions.measureParagraph];
    if (typeof measure === 'function') {
      exports[abi.functions.measureParagraph] = (...arguments_) => {
        measureCrossings += 1;
        const [, pointer, length] = arguments_;
        latestMeasurementRequest = new Uint8Array(exports.memory.buffer, pointer, length).slice();
        latestPreparationRequest = latestMeasurementRequest;
        const resultPointer = measure(...arguments_);
        if (resultPointer !== 0) captureResult(resultPointer);
        return resultPointer;
      };
    }
    const borrowLayout = exports[abi.functions.borrowParagraphLayout];
    exports[abi.functions.borrowParagraphLayout] = (...arguments_) => {
      borrowedLayoutCalls += 1;
      const pointer = borrowLayout(...arguments_);
      if (pointer !== 0) {
        const layout = abi.layouts.borrowedLayoutDescriptor;
        const view = new DataView(exports.memory.buffer, pointer, layout.size);
        latestBorrowedLayout = {
          generation: view.getUint32(layout.generation, true),
          rootId: view.getUint32(layout.rootId, true),
          paragraphId: view.getUint32(layout.paragraphId, true),
          glyphCount: view.getUint32(layout.glyphCount, true),
        };
      }
      return pointer;
    };
    const borrowGlyphs = exports[abi.functions.borrowParagraphGlyphs];
    rawBorrowGlyphs = borrowGlyphs;
    exports[abi.functions.borrowParagraphGlyphs] = (...arguments_) => {
      borrowedGlyphRangeCalls += 1;
      borrowedGlyphRangeCounts.push(arguments_[4]);
      return borrowGlyphs(...arguments_);
    };
    return { exports };
  };
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    WebAssembly.instantiate = originalInstantiate;
  };
  return {
    restoreInstantiate: restore,
    get crossings() {
      return crossings;
    },
    get measureCrossings() {
      return measureCrossings;
    },
    /** Calls to `prepare_batch`: one per frame or `glyph.prepare()` that found a dirty paragraph. */
    get prepareBatchCrossings() {
      return prepareBatchCrossings;
    },
    get arenaQueries() {
      return arenaQueries;
    },
    get latestUpdateFlags() {
      return latestUpdateFlags;
    },
    get latestUpdateGeneration() {
      return latestUpdateGeneration;
    },
    get latestRequestFlags() {
      assert.ok(latestRequest, 'a text update request must have been captured');
      const request = abi.layouts.engineUpdateRequest;
      return new DataView(latestRequest.buffer, latestRequest.byteOffset, latestRequest.byteLength).getUint32(
        request.flags,
        true,
      );
    },
    get latestRequestSemanticViewMask() {
      assert.ok(latestRequest, 'a text update request must have been captured');
      const request = abi.layouts.engineUpdateRequest;
      return new DataView(latestRequest.buffer, latestRequest.byteOffset, latestRequest.byteLength).getUint32(
        request.semanticViewMask,
        true,
      );
    },
    get latestMeasurementRequestSemanticViewMask() {
      assert.ok(latestMeasurementRequest, 'a paragraph measurement request must have been captured');
      const request = abi.layouts.engineUpdateRequest;
      return new DataView(
        latestMeasurementRequest.buffer,
        latestMeasurementRequest.byteOffset,
        latestMeasurementRequest.byteLength,
      ).getUint32(request.semanticViewMask, true);
    },
    /** The semantic view mask of the latest preparation request, from a read or from a frame's batch. */
    get latestPreparationRequestSemanticViewMask() {
      assert.ok(latestPreparationRequest, 'a paragraph preparation request must have been captured');
      const request = abi.layouts.engineUpdateRequest;
      return new DataView(
        latestPreparationRequest.buffer,
        latestPreparationRequest.byteOffset,
        latestPreparationRequest.byteLength,
      ).getUint32(request.semanticViewMask, true);
    },
    get latestSemanticByteLength() {
      return latestSemanticByteLength;
    },
    get latestSemanticRecordCount() {
      return latestSemanticRecordCount;
    },
    get latestSemanticParagraphCount() {
      return latestSemanticParagraphCount;
    },
    get borrowedGlyphRangeCalls() {
      return borrowedGlyphRangeCalls;
    },
    get borrowedLayoutCalls() {
      return borrowedLayoutCalls;
    },
    get borrowedGlyphRangeCounts() {
      return [...borrowedGlyphRangeCounts];
    },
    get latestBorrowedLayout() {
      assert.ok(latestBorrowedLayout, 'a borrowed layout descriptor must have been captured');
      return { ...latestBorrowedLayout };
    },
    rawBorrowGlyphs(rootId, paragraphId, generation, start, count) {
      assert.equal(typeof rawBorrowGlyphs, 'function');
      return rawBorrowGlyphs(rootId, paragraphId, generation, start, count);
    },
    get latestBatchCount() {
      return latestBatchCount;
    },
    get latestBatchRootIds() {
      return [...latestBatchRootIds];
    },
    latestPlanCounts() {
      assert.ok(latestPlanCounts, 'a render-plan result must have been captured');
      return { ...latestPlanCounts };
    },
    get latestAcknowledgedGeneration() {
      assert.ok(latestRequest, 'a text update request must have been captured');
      const request = abi.layouts.engineUpdateRequest;
      return new DataView(latestRequest.buffer, latestRequest.byteOffset, latestRequest.byteLength).getUint32(
        request.acknowledgedPublicationGeneration,
        true,
      );
    },
    latestRequestCounts() {
      assert.ok(latestRequest, 'a text update request must have been captured');
      const request = abi.layouts.engineUpdateRequest;
      const view = new DataView(latestRequest.buffer, latestRequest.byteOffset, latestRequest.byteLength);
      return {
        paragraph: view.getUint32(request.paragraphMutationCount, true),
        paragraphOrder: view.getUint32(request.paragraphOrderMutationCount, true),
        text: view.getUint32(request.textMutationCount, true),
        style: view.getUint32(request.styleMutationCount, true),
        constraint: view.getUint32(request.constraintCount, true),
        region: view.getUint32(request.regionCount, true),
        exclusion: view.getUint32(request.exclusionCount, true),
        inlineObject: view.getUint32(request.inlineObjectCount, true),
      };
    },
    latestMeasurementRequestCounts() {
      assert.ok(latestMeasurementRequest, 'a paragraph measurement request must have been captured');
      const request = abi.layouts.engineUpdateRequest;
      const view = new DataView(
        latestMeasurementRequest.buffer,
        latestMeasurementRequest.byteOffset,
        latestMeasurementRequest.byteLength,
      );
      return {
        paragraph: view.getUint32(request.paragraphMutationCount, true),
        paragraphOrder: view.getUint32(request.paragraphOrderMutationCount, true),
        text: view.getUint32(request.textMutationCount, true),
        style: view.getUint32(request.styleMutationCount, true),
        constraint: view.getUint32(request.constraintCount, true),
        region: view.getUint32(request.regionCount, true),
        exclusion: view.getUint32(request.exclusionCount, true),
        inlineObject: view.getUint32(request.inlineObjectCount, true),
      };
    },
    /** Record counts of the latest preparation request, from a read or from a frame's batch. */
    latestPreparationRequestCounts() {
      assert.ok(latestPreparationRequest, 'a paragraph preparation request must have been captured');
      const request = abi.layouts.engineUpdateRequest;
      const view = new DataView(
        latestPreparationRequest.buffer,
        latestPreparationRequest.byteOffset,
        latestPreparationRequest.byteLength,
      );
      return {
        paragraph: view.getUint32(request.paragraphMutationCount, true),
        paragraphOrder: view.getUint32(request.paragraphOrderMutationCount, true),
        text: view.getUint32(request.textMutationCount, true),
        style: view.getUint32(request.styleMutationCount, true),
        constraint: view.getUint32(request.constraintCount, true),
        region: view.getUint32(request.regionCount, true),
        exclusion: view.getUint32(request.exclusionCount, true),
        inlineObject: view.getUint32(request.inlineObjectCount, true),
      };
    },
    reset() {
      crossings = 0;
      measureCrossings = 0;
      prepareBatchCrossings = 0;
      arenaQueries = 0;
      borrowedGlyphRangeCalls = 0;
      borrowedLayoutCalls = 0;
      borrowedGlyphRangeCounts = [];
      latestBatchRootIds = [];
      latestMeasurementRequest = undefined;
      latestPreparationRequest = undefined;
    },
    latestParagraphMutations() {
      assert.ok(latestRequest, 'a text update request must have been captured');
      const request = abi.layouts.engineUpdateRequest;
      const mutation = abi.layouts.engineParagraphMutation;
      const view = new DataView(latestRequest.buffer, latestRequest.byteOffset, latestRequest.byteLength);
      const offset = view.getUint32(request.paragraphMutationsOffset, true);
      const count = view.getUint32(request.paragraphMutationCount, true);
      return Array.from({ length: count }, (_recordValue, index) => {
        const record = offset + index * mutation.size;
        return {
          opcode: view.getUint8(record + mutation.opcode),
          flags: view.getUint8(record + mutation.flags),
          reserved0: view.getUint16(record + mutation.reserved0, true),
          paragraphId: view.getUint32(record + mutation.paragraphId, true),
          order: view.getUint32(record + mutation.order, true),
        };
      });
    },
    latestParagraphOrderMutations() {
      assert.ok(latestRequest, 'a text update request must have been captured');
      const request = abi.layouts.engineUpdateRequest;
      const mutation = abi.layouts.engineParagraphOrderMutation;
      const view = new DataView(latestRequest.buffer, latestRequest.byteOffset, latestRequest.byteLength);
      const offset = view.getUint32(request.paragraphOrderMutationsOffset, true);
      const count = view.getUint32(request.paragraphOrderMutationCount, true);
      return Array.from({ length: count }, (_recordValue, index) => {
        const record = offset + index * mutation.size;
        return {
          paragraphId: view.getUint32(record + mutation.paragraphId, true),
          orderScope: view.getUint32(record + mutation.orderScope, true),
          orderRank: view.getFloat64(record + mutation.orderRank, true),
        };
      });
    },
    latestMeasurementParagraphOrderMutations() {
      assert.ok(latestMeasurementRequest, 'a paragraph measurement request must have been captured');
      const request = abi.layouts.engineUpdateRequest;
      const mutation = abi.layouts.engineParagraphOrderMutation;
      const view = new DataView(
        latestMeasurementRequest.buffer,
        latestMeasurementRequest.byteOffset,
        latestMeasurementRequest.byteLength,
      );
      const offset = view.getUint32(request.paragraphOrderMutationsOffset, true);
      const count = view.getUint32(request.paragraphOrderMutationCount, true);
      return Array.from({ length: count }, (_recordValue, index) => {
        const record = offset + index * mutation.size;
        return {
          paragraphId: view.getUint32(record + mutation.paragraphId, true),
          orderScope: view.getUint32(record + mutation.orderScope, true),
          orderRank: view.getFloat64(record + mutation.orderRank, true),
        };
      });
    },
    latestConstraints() {
      assert.ok(latestRequest, 'a text update request must have been captured');
      const request = abi.layouts.engineUpdateRequest;
      const constraint = abi.layouts.engineConstraint;
      const view = new DataView(latestRequest.buffer, latestRequest.byteOffset, latestRequest.byteLength);
      const offset = view.getUint32(request.constraintsOffset, true);
      const count = view.getUint32(request.constraintCount, true);
      return Array.from({ length: count }, (_recordValue, index) => {
        const record = offset + index * constraint.size;
        return {
          paragraphId: view.getUint32(record + constraint.paragraphId, true),
          flowThreadId: view.getUint32(record + constraint.flowThreadId, true),
          regionStart: view.getUint32(record + constraint.regionStart, true),
          regionCount: view.getUint16(record + constraint.regionCount, true),
          resumeRegion: view.getUint16(record + constraint.resumeRegion, true),
        };
      });
    },
    latestRegions() {
      assert.ok(latestRequest, 'a text update request must have been captured');
      const request = abi.layouts.engineUpdateRequest;
      const region = abi.layouts.engineRegion;
      const view = new DataView(latestRequest.buffer, latestRequest.byteOffset, latestRequest.byteLength);
      const offset = view.getUint32(request.regionsOffset, true);
      const count = view.getUint32(request.regionCount, true);
      return Array.from({ length: count }, (_recordValue, index) => {
        const record = offset + index * region.size;
        return {
          id: view.getUint32(record + region.id, true),
          transformIndex: view.getUint32(record + region.transformIndex, true),
        };
      });
    },
    latestTextMutations() {
      assert.ok(latestRequest, 'a text update request must have been captured');
      const request = abi.layouts.engineUpdateRequest;
      const mutation = abi.layouts.engineTextMutation;
      const view = new DataView(latestRequest.buffer, latestRequest.byteOffset, latestRequest.byteLength);
      const offset = view.getUint32(request.textMutationsOffset, true);
      const count = view.getUint32(request.textMutationCount, true);
      return Array.from({ length: count }, (_recordValue, index) => {
        const record = offset + index * mutation.size;
        const insertOffset = view.getUint32(record + mutation.insertOffset, true);
        const insertCount = view.getUint32(record + mutation.insertCount, true);
        const insert = String.fromCharCode(
          ...Array.from({ length: insertCount }, (_unitValue, unit) => view.getUint16(insertOffset + unit * 2, true)),
        );
        return {
          start: view.getUint32(record + mutation.textStart, true),
          deleteCount: view.getUint32(record + mutation.deleteCount, true),
          insert,
        };
      });
    },
    /** Paragraph ids of the text records of the latest preparation request, in wire order. */
    latestPreparationTextMutationParagraphIds() {
      assert.ok(latestPreparationRequest, 'a paragraph preparation request must have been captured');
      const request = abi.layouts.engineUpdateRequest;
      const mutation = abi.layouts.engineTextMutation;
      const view = new DataView(
        latestPreparationRequest.buffer,
        latestPreparationRequest.byteOffset,
        latestPreparationRequest.byteLength,
      );
      const offset = view.getUint32(request.textMutationsOffset, true);
      const count = view.getUint32(request.textMutationCount, true);
      return Array.from({ length: count }, (_recordValue, index) =>
        view.getUint32(offset + index * mutation.size + mutation.paragraphId, true),
      );
    },
    latestPreparationTextMutations() {
      assert.ok(latestPreparationRequest, 'a paragraph preparation request must have been captured');
      const request = abi.layouts.engineUpdateRequest;
      const mutation = abi.layouts.engineTextMutation;
      const view = new DataView(
        latestPreparationRequest.buffer,
        latestPreparationRequest.byteOffset,
        latestPreparationRequest.byteLength,
      );
      const offset = view.getUint32(request.textMutationsOffset, true);
      const count = view.getUint32(request.textMutationCount, true);
      return Array.from({ length: count }, (_recordValue, index) => {
        const record = offset + index * mutation.size;
        const insertOffset = view.getUint32(record + mutation.insertOffset, true);
        const insertCount = view.getUint32(record + mutation.insertCount, true);
        const insert = String.fromCharCode(
          ...Array.from({ length: insertCount }, (_unitValue, unit) => view.getUint16(insertOffset + unit * 2, true)),
        );
        return {
          start: view.getUint32(record + mutation.textStart, true),
          deleteCount: view.getUint32(record + mutation.deleteCount, true),
          insert,
        };
      });
    },
  };
}

export function assertLineGlyphSpans(actual, positioned, context) {
  assert.equal(actual.lineCount, positioned.lineCount, `${context}: line count`);
  assert.equal(actual.glyphCount, positioned.glyphCount, `${context}: glyph count`);
  assert.deepEqual(
    actual.lines.map(({ glyphStart, glyphCount }) => [glyphStart, glyphCount]),
    Array.from(positioned.lineGlyphStarts, (glyphStart, index) => [glyphStart, positioned.lineGlyphCounts[index]]),
    `${context}: line glyph spans`,
  );
  assert.equal(
    actual.lines.reduce((count, line) => count + line.glyphCount, 0),
    actual.glyphCount,
    `${context}: all positioned glyphs belong to one line`,
  );
}

export function createThreeFontDomain(firstLoad, onDispose = () => {}) {
  let initial = true;
  return {
    loadFont(input, raster) {
      const load = () => loadFont(input, raster);
      if (!initial || firstLoad === undefined) return load();
      initial = false;
      return firstLoad(load);
    },
    dispose() {
      onDispose();
    },
  };
}

export function dataUrl(bytes) {
  return `data:model/gltf-binary;base64,${bytes.toString('base64')}`;
}

export const publicSemanticLayoutFields = [
  'glyphFontSlots',
  'glyphIds',
  'clusters',
  'glyphBidiLevels',
  'glyphFontSizes',
  'x',
  'y',
  'glyphAdvances',
  'glyphInkX',
  'glyphInkY',
  'glyphInkWidths',
  'glyphInkHeights',
  'glyphFlags',
  'lineTextStarts',
  'lineTextEnds',
  'lineGlyphStarts',
  'lineGlyphCounts',
  'lineBaselines',
  'lineAdvances',
];

export function assertPublicSemanticLayoutEqual(actualText, expectedText, context) {
  const actual = actualText.glyphs();
  const expected = expectedText.glyphs();
  assert.deepEqual(actualText.measure(), expectedText.measure(), `${context} measurement`);
  assert.equal(actual.glyphCount, expected.glyphCount, `${context} glyphCount`);
  assert.equal(actual.lineCount, expected.lineCount, `${context} lineCount`);
  assert.equal(actual.missingGlyphCount, expected.missingGlyphCount, `${context} missingGlyphCount`);
  assert.equal(actual.fontHandles.length, expected.fontHandles.length, `${context} font count`);
  assert.deepEqual(actual.lines, expected.lines, `${context} lines`);
  for (const field of publicSemanticLayoutFields) {
    assert.deepEqual(Array.from(actual[field]), Array.from(expected[field]), `${context} ${field}`);
  }
}

export function rootDraws(scene, name = undefined) {
  const renderObject = scene.getObjectByName(name === undefined ? '@pmndrs/glyph:anonymous' : `@pmndrs/glyph:${name}`);
  return renderObject?.children.filter((child) => child.isMesh) ?? [];
}

/**
 * How the installed Three frees a storage attribute's GPU buffer. r185/r186 free it only when the renderer's
 * attribute manager deletes it, which the package asks for (#317). From r187 the manager listens for the
 * attribute's own `dispose` event, so the package only disposes the attribute.
 */
export const threeReleasesStorageOnDispose = Number(THREE.REVISION) >= 187;

export const storageDisposalRecorders = new Set();

if (threeReleasesStorageOnDispose) {
  const dispose = THREE.BufferAttribute.prototype.dispose;
  THREE.BufferAttribute.prototype.dispose = function recordStorageDisposal() {
    if (this.isStorageInstancedBufferAttribute === true || this.isStorageBufferAttribute === true) {
      for (const deleted of storageDisposalRecorders) deleted.push(this);
    }
    dispose.call(this);
  };
}

/**
 * A renderer stand-in that records each storage attribute the installed Three would free: on r185/r186 those its
 * attribute manager is asked to delete, from r187 those that are disposed. From r187 the release is not per
 * renderer, so every stand-in records every disposal.
 */
export function storageReleaseRenderer(t) {
  const deleted = [];
  if (threeReleasesStorageOnDispose) {
    storageDisposalRecorders.add(deleted);
    t.after(() => storageDisposalRecorders.delete(deleted));
    return { deleted, renderer: {} };
  }
  return {
    deleted,
    renderer: {
      _attributes: {
        has: () => true,
        delete: (attribute) => deleted.push(attribute),
      },
    },
  };
}

export function sharedStorageOf(draw) {
  return Object.values(draw.geometry.attributes).filter((attribute) => attribute.isStorageInstancedBufferAttribute);
}

export function mountRendererDifferentialEntry(root, font, parent, entry) {
  const group = root.createTextGroup({ batching: entry.batching, renderOrder: entry.renderOrder });
  const label = root.createText({
    font,
    ...(entry.material === undefined ? {} : { material: entry.material }),
    style: { color: entry.color },
    text: entry.text,
  });
  group.position.x = entry.x;
  group.visible = entry.visible;
  group.add(label);
  parent.add(group);
  return { group, label };
}

export const rendererDifferentialLayoutColumns = [
  'glyphIds',
  'clusters',
  'glyphFontSlots',
  'glyphBidiLevels',
  'glyphFontSizes',
  'x',
  'y',
  'glyphAdvances',
  'glyphInkX',
  'glyphInkY',
  'glyphInkWidths',
  'glyphInkHeights',
  'glyphFlags',
  'lineTextStarts',
  'lineTextEnds',
  'lineGlyphStarts',
  'lineGlyphCounts',
  'lineBaselines',
  'lineAdvances',
];

export function rendererDifferentialSnapshot(scene, rootName, entries, mounted) {
  const layouts = entries.map(({ id }) => {
    const layout = mounted.get(id).label.glyphs();
    return {
      id,
      columns: Object.fromEntries(rendererDifferentialLayoutColumns.map((field) => [field, Array.from(layout[field])])),
      measurement: {
        contentHeight: layout.contentHeight,
        contentWidth: layout.contentWidth,
        glyphCount: layout.glyphCount,
        height: layout.height,
        lineCount: layout.lineCount,
        maxContentWidth: layout.maxContentWidth,
        minContentWidth: layout.minContentWidth,
        width: layout.width,
      },
    };
  });
  const visibilityByEntry = entries.map(({ id }) => {
    const group = mounted.get(id).group;
    const original = group.visible;
    group.visible = false;
    scene.updateMatrixWorld(true);
    const whenHidden = rootDraws(scene, rootName).map((draw) => draw.visible);
    group.visible = true;
    scene.updateMatrixWorld(true);
    const whenVisible = rootDraws(scene, rootName).map((draw) => draw.visible);
    group.visible = original;
    scene.updateMatrixWorld(true);
    return { id, whenHidden, whenVisible };
  });
  const omittedAttributes = new Set([
    '_pmndrsGlyphInstanceTransforms',
    '_pmndrsGlyphTransforms',
    glyphAttribute(threeSystemBuffers.placementSlot.id),
    glyphAttribute(threeSystemBuffers.stableGlyphId.id),
    glyphAttribute(threeSystemBuffers.transformIndex.id),
  ]);
  const draws = rootDraws(scene, rootName).map((draw) => {
    const start = draw.userData.pmndrsGlyphRunStart;
    const count = draw.geometry.instanceCount;
    const transformIndices = draw.geometry.getAttribute(glyphAttribute(threeSystemBuffers.transformIndex.id));
    const transformTable = draw.geometry.getAttribute('_pmndrsGlyphTransforms');
    const matrices = Array.from({ length: count }, (_, index) => {
      if (transformIndices === undefined || transformTable === undefined) {
        return draw.matrix.elements.map(Math.fround);
      }
      const transformId = transformIndices.getX(start + index);
      return Array.from(transformTable.array.subarray(transformId * 16, transformId * 16 + 16));
    });
    const attributes = Object.fromEntries(
      Object.entries(draw.geometry.attributes)
        .filter(([name]) => !omittedAttributes.has(name))
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([name, attribute]) => {
          const first = start * attribute.itemSize;
          const end = (start + count) * attribute.itemSize;
          return [
            name,
            {
              itemSize: attribute.itemSize,
              normalized: attribute.normalized,
              values: Array.from(attribute.array.subarray(first, end)),
            },
          ];
        }),
    );
    return {
      attributes,
      count,
      depthKey: draw.userData.pmndrsGlyphDepthKey,
      matrices,
      primitiveKind: draw.userData.pmndrsGlyphPrimitiveKind,
      renderOrder: draw.renderOrder,
      visible: draw.visible,
    };
  });
  return { draws, layouts, visibilityByEntry };
}

/** An ancestor whose `updateWorldMatrix` runs `visit` while armed: application code inside a root's transform sync. */
export class VisitingParent extends THREE.Object3D {
  armed = false;
  #visit;

  constructor(visit) {
    super();
    this.#visit = visit;
  }

  updateWorldMatrix(updateParents, updateChildren) {
    if (this.armed) this.#visit();
    return super.updateWorldMatrix(updateParents, updateChildren);
  }
}

export function captureThrown(call) {
  try {
    call();
  } catch (error) {
    return { present: true, error };
  }
  return { present: false };
}
