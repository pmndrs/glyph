// Fixtures and helpers the three-*.test.mjs files share.
import { crossingSnapshot, crossingsSince, lastCallArguments, trapCallsWhen } from './wasm-crossings.mjs';
import assert from 'node:assert/strict';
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

// Wraps the counting wrapper to reach the shaper's memory, where a publication request can be read back.
let shaper;
const countedInstantiate = WebAssembly.instantiate;
WebAssembly.instantiate = async (source, imports) => {
  const result = await countedInstantiate(source, imports);
  const { exports } = result.instance ?? result;
  if (textShaperAbi.functions.textUpdateBatch in exports) shaper = exports;
  return result;
};

/** Request bytes one batch crossing hands the shaper, over all its roots. Read before the call reuses the entries. */
function batchRequestBytes(entries, count) {
  const entry = textShaperAbi.layouts.engineUpdateBatchEntry;
  const view = new DataView(shaper.memory.buffer);
  let bytes = 0;
  for (let index = 0; index < count; index += 1) {
    bytes += view.getUint32(entries + index * entry.size + entry.requestLength, true);
  }
  return bytes;
}

/** The publication generation the renderer acknowledged in the latest single-root publication request. */
function acknowledgedGeneration() {
  const [entries] = lastCallArguments('engine_update_batch');
  const entry = textShaperAbi.layouts.engineUpdateBatchEntry;
  const view = new DataView(shaper.memory.buffer);
  const request = shaper[textShaperAbi.functions.requestPointer](view.getUint32(entries + entry.rootId, true));
  return view.getUint32(request + textShaperAbi.layouts.engineUpdateRequest.acknowledgedPublicationGeneration, true);
}

/**
 * The engine crossings a caller pays for: what a setter, a read, a frame and a borrow are allowed to cost.
 * The import of `wasm-crossings.mjs` must run before `glyph.init()` instantiates the shaper.
 */
function countEngineCrossings() {
  let snapshot = crossingSnapshot();
  let borrowedCounts = [];
  const requestBytes = {};
  trapCallsWhen((name, args) => {
    if (name === 'engine_borrow_paragraph_glyphs') borrowedCounts.push(args[4]);
    if (name === 'engine_prepare_batch' || name === 'engine_update_batch')
      requestBytes[name] = batchRequestBytes(...args);
  });
  const since = (name) => crossingsSince(snapshot)[name] ?? 0;
  return {
    reset() {
      snapshot = crossingSnapshot();
      borrowedCounts = [];
    },
    /** Publications: one per frame that has something to draw. */
    get crossings() {
      return since('engine_update') + since('engine_update_batch');
    },
    get measureCrossings() {
      return since('engine_measure_paragraph');
    },
    get prepareBatchCrossings() {
      return since('engine_prepare_batch');
    },
    get preparationBytes() {
      return requestBytes.engine_prepare_batch;
    },
    get publicationBytes() {
      return requestBytes.engine_update_batch;
    },
    get acknowledgedGeneration() {
      return acknowledgedGeneration();
    },
    get borrowedGlyphRangeCalls() {
      return borrowedCounts.length;
    },
    /** Records fetched by each borrowed-range call, in order. */
    get borrowedGlyphRangeCounts() {
      return [...borrowedCounts];
    },
  };
}

export const instrumentedGlyph = countEngineCrossings();

let nextThreeTestHandle = 1;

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
