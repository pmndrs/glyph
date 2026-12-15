import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { recordingHost } from '../support/typegpu-recording-host.mjs';
import { bitmap, glyph, GlyphInputError, msdf, span, txt } from '@pmndrs/glyph';
import { id, bitmapSchema, msdfSchema, slugSchema } from '@pmndrs/glyph/core';
import {
  codecDescriptor,
  TYPEGPU_GLYPH_INFO_BUFFER_ID,
  TYPEGPU_PLACEMENT_SLOT_BUFFER_ID,
  TYPEGPU_TRANSFORM_INDEX_BUFFER_ID,
} from '../../dist/typegpu/internal/codec.js';
import { defineTypeGpuConfig } from '@pmndrs/glyph/typegpu';

const fontBytes = await readFile(
  new URL('../../../../apps/r3f-hello-world/assets/inter-latin.font.glb', import.meta.url),
);
globalThis.GPUBufferUsage ??= { VERTEX: 32, COPY_DST: 8, STORAGE: 128 };
await glyph.init();

test('every first-party TypeGPU program reads its Text offset from the transform table', () => {
  const descriptor = codecDescriptor(id);
  assert.equal(descriptor.capabilitySets[0].maxBuffersPerDraw, 9);
  for (const schema of [bitmapSchema, msdfSchema, slugSchema]) {
    const program = descriptor.programs.find((candidate) =>
      candidate.buffers.some((buffer) => buffer.id === Object.values(schema.buffers)[0].id),
    );
    assert.ok(program, schema.technique);
    for (const system of [TYPEGPU_PLACEMENT_SLOT_BUFFER_ID, TYPEGPU_TRANSFORM_INDEX_BUFFER_ID]) {
      assert.ok(
        program.buffers.some((buffer) => buffer.id === system),
        `${schema.technique} carries system lane ${system}`,
      );
    }
  }
  const slugProgram = descriptor.programs.find((candidate) =>
    candidate.buffers.some((buffer) => buffer.id === slugSchema.buffers.glyph.id),
  );
  // rect, color and glyph, plus the stable glyph id, placement slot and transform index.
  assert.equal(slugProgram.buffers.length, 6);
});

test('a TypeGPU config samples Bitmap pages linearly unless it asks for nearest', () => {
  const page = Object.freeze({
    kind: 'texture-array',
    format: 'r8unorm',
    width: 4,
    height: 4,
    layers: 1,
    bytes: new Uint8Array(16),
  });
  // A device-free root: the resource is created up to its pipeline, which needs a GPU and is not under test here.
  const samplerFor = (options) => {
    const samplers = [];
    const stop = new Error('pipeline');
    const root = {
      createTexture: () => ({
        $usage() {
          return this;
        },
        write() {},
        createView: () => ({}),
        destroy() {},
      }),
      createSampler(descriptor) {
        samplers.push(descriptor);
        return {};
      },
      with() {
        throw stop;
      },
    };
    const config = defineTypeGpuConfig({ root, format: 'rgba8unorm', ...options });
    assert.throws(() => config.resolve({ format: 'pmndrs.bitmap', payload: page, resources: new Map() }), stop);
    assert.equal(samplers.length, 1);
    return samplers[0];
  };
  assert.deepEqual(samplerFor({}), { magFilter: 'linear', minFilter: 'linear' });
  assert.deepEqual(samplerFor({ bitmapFilter: 'linear' }), { magFilter: 'linear', minFilter: 'linear' });
  assert.deepEqual(samplerFor({ bitmapFilter: 'nearest' }), { magFilter: 'nearest', minFilter: 'nearest' });
  assert.throws(
    () => defineTypeGpuConfig({ root: {}, format: 'rgba8unorm', bitmapFilter: 'point' }),
    /bitmapFilter must be "linear" or "nearest"/,
  );
});

test('a TypeGPU config publishes glyph info lanes only when it is created with glyphInfo', () => {
  const root = { createUniform: () => ({}), device: {} };
  const lanes = (options) => {
    const { descriptor } = defineTypeGpuConfig({ root, format: 'rgba8unorm', ...options }).encode({ ids: id });
    return {
      perDraw: descriptor.capabilitySets[0].maxBuffersPerDraw,
      info: descriptor.programs.map(
        (program) => program.buffers.filter((buffer) => buffer.id === TYPEGPU_GLYPH_INFO_BUFFER_ID).length,
      ),
    };
  };
  const twoParameters = (position, viewport) => [position, viewport];
  const glyphParameters = (position, viewport, glyphIndex, glyphOrigin) => [glyphIndex, glyphOrigin];
  assert.deepEqual(lanes({}), { perDraw: 9, info: [0, 0, 0, 0] });
  assert.deepEqual(lanes({ transformPosition: twoParameters }), { perDraw: 9, info: [0, 0, 0, 0] });
  assert.deepEqual(lanes({ glyphInfo: true }), { perDraw: 10, info: [1, 1, 1, 1] });
  assert.deepEqual(lanes({ glyphInfo: true, transformColor: glyphParameters }), { perDraw: 10, info: [1, 1, 1, 1] });
  // A callback that asks for a glyph on a config that publishes none would compile against missing arguments.
  for (const name of ['transformPosition', 'transformColor']) {
    assert.throws(
      () => defineTypeGpuConfig({ root, format: 'rgba8unorm', [name]: glyphParameters }),
      new RegExp(`${name} declares glyph parameters.*glyphInfo: true`),
    );
  }
  assert.throws(() => defineTypeGpuConfig({ root, format: 'rgba8unorm', glyphInfo: 1 }), /glyphInfo must be a boolean/);
});

function renderedState(draws) {
  return draws.map(({ placementSlots: _slots, placementTable: _table, resolvedPlacement, ...draw }) => {
    const buffers = draw.buffers.map((buffer) => buffer.slice());
    const rects = new Float32Array(buffers[0].buffer, buffers[0].byteOffset, buffers[0].byteLength / 4);
    for (let index = 0; index < resolvedPlacement.length; index++) {
      rects[index * 4] = Math.fround(rects[index * 4] + resolvedPlacement[index][0]);
      rects[index * 4 + 1] = Math.fround(rects[index * 4 + 1] + resolvedPlacement[index][1]);
    }
    return { ...draw, buffers };
  });
}

test('TypeGPU width reflow retains raster bytes and changes only host placement', async () => {
  const host = recordingHost();
  const handle = glyph.handle('typegpu:direct-placement', host.config);
  const font = glyph.fontFace(new Blob([fontBytes]), { format: msdf });
  try {
    await font.load();
    const text = handle.createText({
      font,
      text: 'alpha beta gamma delta epsilon zeta eta theta',
      constraints: { width: { mode: 'exact', size: 300 } },
    });
    glyph.shape();
    handle.draw({}, { width: 640, height: 240 });
    const before = host.recorded.splice(0);
    const allocationCount = host.stats.allocations;
    const preparationCount = host.stats.preparations;

    text.update({ constraints: { width: { mode: 'exact', size: 90 } } });
    glyph.shape();
    handle.draw({}, { width: 640, height: 240 });
    const after = host.recorded.splice(0);

    assert.equal(after.length, before.length, 'width reflow preserves draw topology');
    assert.deepEqual(
      after.map((draw) => draw.buffers),
      before.map((draw) => draw.buffers),
      'width reflow preserves every raster Codec buffer',
    );
    assert.deepEqual(
      after.map((draw) => draw.placementSlots),
      before.map((draw) => draw.placementSlots),
      'width reflow retains each glyph-to-segment assignment',
    );
    assert.notDeepEqual(
      after.map((draw) => draw.placementTable),
      before.map((draw) => draw.placementTable),
      'width reflow updates only the root-owned x/y segment table',
    );
    assert.equal(host.stats.allocations, allocationCount, 'same-capacity reflow allocates no GPU buffers');
    assert.equal(host.stats.preparations, preparationCount, 'same-buffer reflow retains prepared draws');
    text.dispose();
  } finally {
    handle.dispose();
    font.dispose();
  }
  assert.equal(host.allocations.size, 0);
});

test('localized TypeGPU edits retain GPU buffers and discard leaves accepted bytes untouched', async (t) => {
  const host = recordingHost();
  const handle = glyph.handle('typegpu:incremental', host.config);
  const font = glyph.fontFace(new Blob([fontBytes]), { format: msdf });
  const prefix = 'a'.repeat(2048);
  const snapshot = () => {
    handle.draw({}, { width: 640, height: 240 });
    return host.recorded.splice(0);
  };
  try {
    await font.load();
    const first = handle.createText({ font, text: 'x' });
    handle.createText({ font, text: prefix });
    const text = handle.createText({ font, text: 'b' });
    glyph.shape();
    const before = snapshot();
    const allocationCount = host.stats.allocations;
    const preparationCount = host.stats.preparations;
    host.uploads.length = 0;
    first.update({ text: 'y' });
    text.update({ text: 'c' });
    glyph.shape();
    const edited = snapshot();
    assert.notDeepEqual(edited, before);
    assert.equal(host.stats.allocations, allocationCount, 'same-capacity edits allocate no GPU buffers');
    assert.equal(host.stats.preparations, preparationCount, 'unchanged draw bindings stay prepared');
    assert.ok(host.uploads.length > 0);
    const vertexUploads = host.uploads.filter((upload) => (upload.usage & GPUBufferUsage.VERTEX) !== 0);
    assert.ok(
      vertexUploads.every((upload) => upload.length <= upload.capacity / 8),
      JSON.stringify(vertexUploads),
    );
    const storageUploads = host.uploads.filter((upload) => (upload.usage & GPUBufferUsage.STORAGE) !== 0);
    assert.ok(
      storageUploads.every((upload) => upload.length <= 6 * 2 * Float32Array.BYTES_PER_ELEMENT),
      JSON.stringify(storageUploads),
    );
    t.diagnostic(
      `Localized edit: ${host.uploads.reduce((sum, upload) => sum + upload.length, 0)} bytes uploaded; zero GPU allocations or draw preparations.`,
    );
    host.uploads.length = 0;
    text.update({ text: 'd' });
    host.stats.reject = true;
    assert.throws(() => glyph.shape(), /Injected renderer rejection/);
    assert.deepEqual(snapshot(), edited);
    assert.equal(host.uploads.length, 0, 'decode/discard must not upload into accepted buffers');
    assert.equal(host.stats.allocations, allocationCount);
    host.stats.reject = false;
    assert.throws(() => text.update({ text: 'invalid', style: { fontSize: -1 } }), /fontSize/);
    assert.deepEqual(snapshot(), edited, 'a failed setter does not change accepted or pending owners');
    text.update({ text: 'temporary' });
    text.update({ text: 'e' });
    glyph.shape();
    const after = snapshot();
    assert.notDeepEqual(after, before);
    assert.equal(host.stats.allocations, allocationCount, 'same-capacity edits allocate no GPU buffers');
    assert.equal(host.stats.preparations, preparationCount, 'unchanged draw bindings stay prepared');
    // A cold publication independently proves the committed patch bytes.
    const cold = handle('cold');
    cold.createText({ font, text: 'y' });
    cold.createText({ font, text: prefix });
    cold.createText({ font, text: 'e' });
    glyph.shape();
    cold.draw({}, { width: 640, height: 240 });
    assert.deepEqual(renderedState(host.recorded.splice(0)), renderedState(after));
    const retainedAllocations = host.allocations.size;
    host.uploads.length = 0;
    host.stats.reject = true;
    text.update({ text: 'z'.repeat(8192) });
    assert.throws(() => glyph.shape(), /Injected renderer rejection/);
    const rejectedResize = host.projectedBuffers.at(-1);
    assert.ok(rejectedResize.retirements.length > 0, 'resize replaces accepted buffer bindings');
    assert.equal(
      new Set(rejectedResize.retirements).size,
      rejectedResize.retirements.length,
      'explicit retirement is deduplicated',
    );
    assert.equal(host.allocations.size, retainedAllocations, 'discard releases resized staging buffers');
    assert.equal(host.uploads.length, 0, 'a discarded resize uploads nothing');
    assert.deepEqual(snapshot(), after);
    host.stats.reject = false;
    text.update({ text: 'e' });
    glyph.shape();
    const recoveredResize = host.projectedBuffers.at(-1);
    assert.ok(
      rejectedResize.updates.every((buffer) => !recoveredResize.retirements.includes(buffer)),
      'rejected candidate bindings never enter accepted retirement ownership',
    );
    assert.deepEqual(renderedState(snapshot()), renderedState(after));
    assert.equal(
      host.allocations.size,
      retainedAllocations,
      'accepted checkpoint recovery replaces buffers without leaking the rejected generation',
    );
    host.uploads.length = 0;
    glyph.shape();
    assert.equal(host.uploads.length, 0, 'idle shaping uploads nothing');
  } finally {
    handle.dispose();
    font.dispose();
  }
  assert.equal(host.allocations.size, 0);
});

test('TypeGPU Bitmap omits equal retained color and page uploads but writes paint and checkpoints', async () => {
  const host = recordingHost(bitmapSchema);
  const handle = glyph.handle('typegpu:bitmap-equal-writes', host.config);
  const baked = await readFile(
    new URL('../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb', import.meta.url),
  );
  const font = glyph.fontFace(new Blob([baked]), { format: bitmap({ strikes: [16] }) });
  const colorId = bitmapSchema.buffers.color.id;
  const pageId = bitmapSchema.buffers.page.id;
  const originId = bitmapSchema.buffers.origin.id;
  const snapshot = () => {
    handle.draw({}, { width: 640, height: 240 });
    return host.recorded.splice(0);
  };
  try {
    await font.load();
    const text = handle.createText({ font, text: '54,321' });
    glyph.shape();
    const before = snapshot();
    const allocations = host.stats.allocations;
    host.uploads.length = 0;
    text.update({ text: '12,345' });
    glyph.shape();
    const edited = snapshot();
    assert.equal(host.stats.allocations, allocations, 'retained digit replacement keeps GPU buffers');
    assert.notDeepEqual(edited[0].buffers[0], before[0].buffers[0], 'origin bytes change');
    assert.deepEqual(edited[0].buffers[4], before[0].buffers[4], 'color mirror remains equal');
    assert.deepEqual(edited[0].buffers[5], before[0].buffers[5], 'page mirror remains equal');
    assert.ok(
      host.uploads.some((upload) => upload.codecId === originId),
      'changed origin uploads',
    );
    assert.ok(host.uploads.every((upload) => upload.codecId !== colorId && upload.codecId !== pageId));

    host.uploads.length = 0;
    text.update({ style: { color: '#00ff00' } });
    glyph.shape();
    const painted = snapshot();
    assert.notDeepEqual(painted[0].buffers[4], edited[0].buffers[4], 'paint changes color mirror');
    assert.ok(
      host.uploads.some((upload) => upload.codecId === colorId),
      'changed paint uploads color',
    );

    host.uploads.length = 0;
    text.update({ text: '98,765' });
    host.stats.reject = true;
    assert.throws(() => glyph.shape(), /Injected renderer rejection/);
    assert.equal(host.uploads.length, 0, 'discard submits no writes');
    assert.deepEqual(snapshot(), painted, 'rejected content leaves the accepted GPU mirror');
    host.stats.reject = false;
    text.update({ text: '12,345' });
    glyph.shape();
    const recovered = snapshot();
    assert.ok(
      host.uploads.some((upload) => upload.codecId === colorId),
      'checkpoint retransmits equal color',
    );
    assert.ok(
      host.uploads.some((upload) => upload.codecId === pageId),
      'checkpoint retransmits equal page',
    );
    const cold = handle('bitmap-cold');
    cold.createText({ font, text: '12,345', style: { color: '#00ff00' } });
    glyph.shape();
    cold.draw({}, { width: 640, height: 240 });
    const oracle = host.recorded.splice(0);
    assert.deepEqual(
      recovered.map((draw) => draw.buffers),
      oracle.map((draw) => draw.buffers),
    );
    assert.deepEqual(
      recovered.map((draw) => draw.resolvedPlacement),
      oracle.map((draw) => draw.resolvedPlacement),
    );
  } finally {
    handle.dispose();
    font.dispose();
  }
  assert.equal(host.allocations.size, 0);
});

test('TypeGPU roots consume real engine output, retain idle draws and isolate named roots', async () => {
  const host = recordingHost();
  const handle = glyph.handle('typegpu:test', host.config);
  const font = glyph.fontFace(new Blob([fontBytes]), { format: msdf });
  try {
    await font.load();
    const text = handle.createText({ font, text: 'Hello', style: { fontSize: 48 }, position: [12, 24] });
    const overlay = handle('overlay');
    const label = overlay.createText({ font, text: 'World', position: [100, 80] });
    glyph.shape();
    assert.equal(text.glyphs().glyphIds.length, 5);
    assert.ok(text.measure().width > 0);
    handle.draw({}, { width: 640, height: 240 });
    const first = host.recorded.splice(0);
    assert.ok(first.length > 0);
    assert.equal(
      first.reduce((sum, draw) => sum + draw.count, 0),
      5,
    );
    assert.deepEqual(first[0].position, [12, 24]);
    overlay.draw({}, { width: 640, height: 240 });
    assert.deepEqual(host.recorded[0].position, [100, 80]);
    host.recorded.length = 0;
    const publicationCount = host.stats.publications;
    const transformWriteCount = host.stats.transformWrites;
    host.stats.reject = true;
    text.update({ position: [36, 48] });
    text.update({ position: [36, 48] });
    text.update({});
    assert.doesNotThrow(() => glyph.shape(), 'position-only updates must not enter semantic publication');
    assert.equal(host.stats.publications, publicationCount, 'position-only updates leave the semantic root idle');
    handle.draw({}, { width: 640, height: 240 });
    assert.equal(host.stats.transformWrites, transformWriteCount + 1, 'a move uploads its one table record at draw');
    assert.deepEqual(host.recorded[0].position, [36, 48]);
    handle.draw({}, { width: 640, height: 240 });
    assert.equal(host.stats.transformWrites, transformWriteCount + 1, 'an unmoved Text uploads nothing');
    host.recorded.splice(host.recorded.length / 2);
    const moved = host.recorded.splice(0);
    host.stats.reject = false;
    glyph.shape();
    handle.draw({}, { width: 640, height: 240 });
    assert.deepEqual(host.recorded.splice(0), moved);
    assert.throws(
      () => text.update({ constraints: { width: { mode: 'at-most', size: NaN } }, position: [72, 96] }),
      /width/i,
    );
    assert.throws(() => text.update({ constraints: { width: { mode: 'at-most', size: NaN } } }), /width/i);
    assert.throws(() => text.update({ position: [NaN, 0] }), /position/);
    handle.draw({}, { width: 640, height: 240 });
    assert.deepEqual(host.recorded.splice(0), moved, 'rejected caller input preserves the accepted frame');
    text.update({ text: 'Updated', position: [36, 48] });
    glyph.shape();
    handle.draw({}, { width: 640, height: 240 });
    assert.equal(
      host.recorded.reduce((sum, draw) => sum + draw.count, 0),
      7,
    );
    assert.deepEqual(host.recorded[0].position, [36, 48]);
    host.recorded.length = 0;
    text.dispose();
    glyph.shape();
    handle.draw({}, { width: 640, height: 240 });
    assert.equal(host.recorded.length, 0);
    assert.throws(() => text.measure(), /disposed/);
    label.dispose();
    overlay.dispose();
    handle.dispose();
    assert.equal(host.allocations.size, 0, 'all renderer-owned buffers are released');
    assert.throws(() => handle.draw({}, { width: 640, height: 240 }), /disposed/);
  } finally {
    handle.dispose();
    font.dispose();
  }
});

test('TypeGPU text snapshots nested desired state before comparing later updates', async () => {
  const host = recordingHost();
  const handle = glyph.handle('typegpu:nested-state-snapshot', host.config);
  const font = glyph.fontFace(new Blob([fontBytes]), { format: msdf });
  try {
    await font.load();
    const width = { mode: 'exact', size: 200 };
    const text = handle.createText({
      font,
      text: 'A deliberately long line that must wrap after its exact width changes.',
      constraints: { width },
      layout: { wrap: 'word' },
    });
    glyph.shape();
    const before = text.measure();
    assert.equal(before.width, 200);

    const originalStructuredClone = globalThis.structuredClone;
    let structuredCloneCalls = 0;
    globalThis.structuredClone = (...arguments_) => {
      structuredCloneCalls += 1;
      return originalStructuredClone(...arguments_);
    };
    try {
      width.size = 40;
      text.update({ constraints: { width } });
    } finally {
      globalThis.structuredClone = originalStructuredClone;
    }
    const after = text.measure();
    assert.equal(after.width, 40);
    assert.ok(after.lineCount > before.lineCount);
    assert.equal(structuredCloneCalls, 0, 'a plain property change is snapshotted without the serializer');
    width.size = 400;
    assert.equal(text.measure().width, 40, 'the owned snapshot is isolated from later caller mutation');

    const OriginalWeakMap = globalThis.WeakMap;
    globalThis.WeakMap = class extends OriginalWeakMap {
      constructor() {
        super();
        throw new Error('unchanged properties must not allocate comparison state');
      }
    };
    try {
      text.update({ text: 'A different line reuses the retained property snapshots.' });
    } finally {
      globalThis.WeakMap = OriginalWeakMap;
    }

    text.dispose();
  } finally {
    handle.dispose();
    font.dispose();
  }
});

/** One rectangular region with a rectangle cut out of its inline start, beside which the first lines are shorter. */
function notchedFlow(width, notch) {
  return {
    regions: [
      {
        key: 'body',
        shape: { kind: 'rectangle', bounds: [0, 0, width, 400] },
        exclusions: [{ key: 'notch', shape: { kind: 'rectangle', bounds: [0, 0, notch, 30] } }],
      },
    ],
  };
}

test('TypeGPU text flows around exclusions, snapshots its flow and drops it when told', async () => {
  const host = recordingHost();
  const handle = glyph.handle('typegpu:flow', host.config);
  const font = glyph.fontFace(new Blob([fontBytes]), { format: msdf });
  try {
    await font.load();
    const flow = notchedFlow(200, 80);
    const text = handle.createText({
      font,
      text: 'The first lines run beside the shape and the later lines take the whole width of the region again.',
      style: { fontSize: 16 },
      constraints: { width: { mode: 'exact', size: 200 } },
      flow,
    });
    const lineStarts = () => {
      const { lineCount, lineGlyphStarts, x } = text.glyphs();
      return Array.from(lineGlyphStarts.subarray(0, lineCount), (first) => x[first]);
    };
    const flowed = lineStarts();
    assert.ok(flowed[0] >= 80, 'the first line starts after the exclusion');
    assert.ok(flowed.at(-1) < 5, 'a line under the exclusion starts at the region edge');

    // Equal regions are the regions the text has; a caller mutating its own object later changes nothing.
    glyph.shape();
    host.uploads.length = 0;
    text.update({ flow: notchedFlow(200, 80) });
    flow.regions[0].exclusions[0].shape.bounds[2] = 10;
    glyph.shape();
    assert.deepEqual(lineStarts(), flowed);
    assert.deepEqual(host.uploads, [], 'an equal flow uploads nothing');

    text.update({ flow: notchedFlow(200, 120) });
    assert.ok(lineStarts()[0] >= 120, 'a changed exclusion reflows the text');
    text.update({ flow: undefined });
    assert.ok(lineStarts()[0] < 5, 'without a flow the text is an ordinary paragraph');

    assert.throws(
      () => text.update({ flow: { regions: [] } }),
      (error) => error instanceof GlyphInputError && error.path.join('.') === 'flow',
    );
    assert.ok(lineStarts()[0] < 5, 'a refused flow leaves the text as it was');
  } finally {
    handle.dispose();
    font.dispose();
  }
});

test('TypeGPU spans change the style and font of part of a text and follow its edits', async () => {
  const host = recordingHost();
  const handle = glyph.handle('typegpu:spans', host.config);
  const font = glyph.fontFace(new Blob([fontBytes]), { format: msdf });
  try {
    await font.load();
    const text = handle.createText({
      font,
      text: txt`small ${span({ fontSize: 40, color: '#ff0000' })`LARGE`} small`,
      style: { fontSize: 10, color: '#ffffff' },
    });
    const sizes = () => {
      const { glyphCount, glyphFontSizes } = text.glyphs();
      return Array.from(glyphFontSizes.subarray(0, glyphCount)).join(' ');
    };
    const run = (size, count) => Array(count).fill(size).join(' ');
    assert.equal(sizes(), [run(10, 6), run(40, 5), run(10, 6)].join(' '));

    // Text typed after a span's last letter joins it; the spans after an edit still cover their own letters.
    text.replace(11, 11, 'ER');
    assert.equal(sizes(), [run(10, 6), run(40, 7), run(10, 6)].join(' '));
    text.replace(0, 5, 'a');
    assert.equal(sizes(), [run(10, 2), run(40, 7), run(10, 6)].join(' '));

    // The last span goes with the text it covered, which leaves ordinary plain text.
    text.replace(2, 9, '');
    assert.equal(sizes(), run(10, 8));
    glyph.shape();
    handle.draw({}, { width: 640, height: 240 });

    for (const content of [12, undefined, { text: 'no spans' }]) {
      assert.throws(
        () => text.update({ text: content }),
        (error) => error instanceof GlyphInputError && error.path.join('.') === 'text',
      );
    }
    assert.equal(sizes(), run(10, 8));
  } finally {
    handle.dispose();
    font.dispose();
  }
});

test('the shared planner rejects duplicate final orders while allowing atomic swaps', async () => {
  const host = recordingHost();
  const handle = glyph.handle('typegpu:order-preflight', host.config);
  const font = glyph.fontFace(new Blob([fontBytes]), { format: msdf });
  let first;
  let second;
  try {
    await font.load();
    first = handle.createCoreText(font, { text: 'first', order: 0 });
    second = handle.createCoreText(font, { text: 'second', order: 1 });
    glyph.shape();

    first.update({ order: 1 });
    second.update({ order: 0 });
    assert.doesNotThrow(() => glyph.shape(), 'the final desired order permits an atomic swap');

    second.update({ order: 1 });
    assert.throws(() => glyph.shape(), /retained text order 1 is already in use/);
    second.update({ order: 0 });
    assert.doesNotThrow(() => glyph.shape(), 'a rejected duplicate leaves the desired frame repairable');

    // Exercise both phases of order settlement repeatedly; a cold root independently
    // proves that pending membership never drops a swap owner or retains a stale one.
    let seed = 0x1234abcd;
    for (let step = 0; step < 8; step++) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      const order = (seed >>> 0) & 1;
      const firstText = `first ${step}`;
      const secondText = `second ${step}`;
      first.update({ text: firstText, order });
      second.update({ text: secondText, order: 1 - order });
      glyph.shape();
      handle.draw({}, { width: 640, height: 240 });
      const actual = renderedState(host.recorded.splice(0));
      const cold = handle(`cold-order-${step}`);
      let coldFirst;
      let coldSecond;
      try {
        coldFirst = cold.createCoreText(font, { text: firstText, order });
        coldSecond = cold.createCoreText(font, { text: secondText, order: 1 - order });
        glyph.shape();
        cold.draw({}, { width: 640, height: 240 });
        assert.deepEqual(renderedState(host.recorded.splice(0)), actual, `order sequence ${step}`);
      } finally {
        coldFirst?.dispose();
        coldSecond?.dispose();
        cold.dispose();
      }
    }
    first.dispose();
    second.dispose();
    glyph.shape();
    handle.draw({}, { width: 640, height: 240 });
    assert.deepEqual(host.recorded.splice(0), [], 'empty adoption settles every pending removal');
    first = handle.createCoreText(font, { text: 'replacement', order: 0 });
    first.update({ text: 'replacement updated', order: 0 });
    glyph.shape();
    handle.draw({}, { width: 640, height: 240 });
    assert.ok(host.recorded.splice(0).length > 0, 'the same empty publisher retains its lease until disposal');
  } finally {
    first?.dispose();
    second?.dispose();
    handle.dispose();
    font.dispose();
  }
});

test('TypeGPU application and shader entrypoints have separate dependency boundaries', async () => {
  const integration = await import('@pmndrs/glyph/typegpu');
  const shaders = await import('@pmndrs/glyph/shaders/typegpu');
  assert.deepEqual(Object.keys(integration), ['defineTypeGpuConfig']);
  assert.equal(typeof shaders.bitmapFragment, 'function');
  for (const subpath of ['typegpu/bitmap', 'typegpu/internal/renderer', 'typegpu/text']) {
    await assert.rejects(import(`@pmndrs/glyph/${subpath}`), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });
  }
  const { readJavaScriptModuleClosure } = await import('../support/javascript-module-closure.mjs');
  const closure = await readJavaScriptModuleClosure([new URL('../../dist/typegpu.js', import.meta.url)]);
  assert.equal(
    [...closure.staticImports].some((value) => /^(three|@typegpu\/three|@react-three|react)(\/|$)/.test(value)),
    false,
  );
  const shaderClosure = await readJavaScriptModuleClosure([
    new URL('../../dist/shaders/typegpu/index.js', import.meta.url),
  ]);
  assert.equal(
    shaderClosure.paths.some((value) => /\/(glyph|font|shaper|typegpu\/config)\.js$/.test(value)),
    false,
  );
});

test('TypeGPU anchors translate the host origin while preserving paragraph metrics and idle publication', async () => {
  const host = recordingHost();
  const handle = glyph.handle('typegpu:anchors', host.config);
  const font = glyph.fontFace(new Blob([fontBytes]), { format: msdf });
  try {
    await font.load();
    const text = handle.createText({
      font,
      text: 'Anchored',
      position: [100, 80],
      constraints: { anchor: { x: 'center', y: 'first-baseline' } },
    });
    const measured = text.measure();
    glyph.shape();
    handle.draw({}, { width: 640, height: 240 });
    assert.deepEqual(host.recorded.splice(0)[0].position, [
      100 + measured.anchorOffset.x,
      80 + measured.anchorOffset.y,
    ]);
    const publications = host.stats.publications;
    text.update({ constraints: { anchor: { x: 'right', y: 'bottom' } } });
    const next = text.measure();
    assert.equal(next.width, measured.width);
    assert.equal(next.height, measured.height);
    glyph.shape();
    handle.draw({}, { width: 640, height: 240 });
    assert.deepEqual(host.recorded.splice(0)[0].position, [100 - next.width, 80 - next.height]);
    assert.equal(host.stats.publications, publications, 'placement-only anchor changes leave engine publication idle');
    text.update({ position: [120, 90] });
    handle.draw({}, { width: 640, height: 240 });
    assert.deepEqual(host.recorded.splice(0)[0].position, [120 - next.width, 90 - next.height]);
    text.update({ constraints: {} });
    handle.draw({}, { width: 640, height: 240 });
    assert.deepEqual(host.recorded.splice(0)[0].position, [120, 90]);
    text.dispose();
  } finally {
    handle.dispose();
    font.dispose();
  }
  assert.equal(host.allocations.size, 0);
});

test('TypeGPU holds the accepted anchor across pending and rejected semantic updates', async () => {
  const host = recordingHost();
  const handle = glyph.handle('typegpu:anchor-rejection', host.config);
  const font = glyph.fontFace(new Blob([fontBytes]), { format: msdf });
  const snapshot = () => {
    handle.draw({}, { width: 640, height: 240 });
    return host.recorded.splice(0);
  };
  try {
    await font.load();
    const text = handle.createText({
      font,
      text: 'Accepted',
      position: [100, 80],
      constraints: { anchor: { x: 'center', y: 'first-baseline' } },
    });
    glyph.shape();
    const accepted = snapshot();
    assert.ok(accepted.length > 0);
    text.update({ text: 'Much longer pending text', constraints: { anchor: { x: 'right', y: 'bottom' } } });
    const desired = text.measure();
    assert.notDeepEqual([100 + desired.anchorOffset.x, 80 + desired.anchorOffset.y], accepted[0].position);
    assert.deepEqual(snapshot(), accepted, 'pending measure must not move accepted glyphs');
    host.stats.reject = true;
    assert.throws(() => glyph.shape(), /Injected renderer rejection/);
    assert.deepEqual(snapshot(), accepted, 'rejected semantic+anchor update retains accepted placement');
    host.stats.reject = false;
    text.update({ text: 'Much longer pending text' }); // Explicit invalidation retries the rejected publication.
    glyph.shape();
    assert.deepEqual(snapshot()[0].position, [100 + desired.anchorOffset.x, 80 + desired.anchorOffset.y]);
    host.stats.reject = true;
    text.update({ text: 'Second pending paragraph', constraints: { anchor: { x: 'center', y: 'bottom' } } });
    assert.throws(() => glyph.shape(), /Injected renderer rejection/);
    host.stats.reject = false;
    text.update({ constraints: { anchor: { x: 'left', y: 'first-baseline' } } });
    const retried = text.measure();
    glyph.shape();
    assert.deepEqual(
      snapshot()[0].position,
      [100 + retried.anchorOffset.x, 80 + retried.anchorOffset.y],
      'anchor edit explicitly retries failed semantic output',
    );
    text.dispose();
  } finally {
    handle.dispose();
    font.dispose();
  }
  assert.equal(host.allocations.size, 0);
});

// Issue #322: columns whose gap leaves no positive column measure are refused by the update itself, so an anchored
// text never adopts them: it keeps measuring and drawing its accepted state, and a valid correction still applies.
test('TypeGPU refuses columns with no positive measure before an anchored text adopts them', async () => {
  const host = recordingHost();
  const handle = glyph.handle('typegpu:anchored-invalid-columns', host.config);
  const font = glyph.fontFace(new Blob([fontBytes]), { format: msdf });
  const snapshot = () => {
    handle.draw({}, { width: 640, height: 240 });
    return host.recorded.splice(0);
  };
  try {
    await font.load();
    const text = handle.createText({
      font,
      text: 'Anchored text',
      position: [100, 80],
      constraints: { anchor: { x: 'center', y: 'first-baseline' } },
    });
    const before = text.measure();
    glyph.shape();
    const accepted = snapshot();
    assert.ok(accepted.length > 0);
    assert.throws(
      () =>
        text.update({
          layout: { columns: { count: 2, gap: 20 } },
          constraints: {
            width: { mode: 'exact', size: 10 },
            height: { mode: 'exact', size: 100 },
            anchor: { x: 'right' },
          },
        }),
      { name: 'GlyphInputError', message: /no positive column measure/ },
    );
    assert.deepEqual(text.measure(), before, 'the refused update leaves the accepted measurement');
    glyph.shape();
    assert.deepEqual(snapshot(), accepted, 'and the accepted draw');

    const constraints = {
      width: { mode: 'exact', size: 240 },
      height: { mode: 'exact', size: 40 },
      anchor: { x: 'right' },
    };
    const correction = {
      text: 'A valid correction that wraps across two columns',
      layout: { columns: { count: 2, gap: 20 } },
    };
    text.update({ ...correction, constraints });
    const corrected = text.measure();
    glyph.shape();
    const drawn = snapshot();
    const control = handle.createText({ font, ...correction, position: [100, 80], constraints });
    const cold = control.measure();
    assert.deepEqual(corrected, cold, 'the correction measures like a text created with it');
    assert.ok(corrected.lineCount > 1, 'the correction wraps');
    assert.ok(drawn.length > 0);
    assert.deepEqual(drawn[0].position, [100 + cold.anchorOffset.x, 80 + cold.anchorOffset.y]);
    control.dispose();
    text.dispose();
  } finally {
    handle.dispose();
    font.dispose();
  }
  assert.equal(host.allocations.size, 0);
});

test('TypeGPU keeps accepted placement when a reused mutable paint and anchor change is rejected', async () => {
  const host = recordingHost();
  const handle = glyph.handle('typegpu:paint-anchor-rejection', host.config);
  const font = glyph.fontFace(new Blob([fontBytes]), { format: msdf });
  const snapshot = () => {
    handle.draw({}, { width: 640, height: 240 });
    return host.recorded.splice(0);
  };
  try {
    await font.load();
    const sharedStyle = { color: '#ff0000' };
    const text = handle.createText({
      font,
      text: 'Same metrics',
      style: sharedStyle,
      position: [100, 80],
      constraints: { anchor: { x: 'center', y: 'first-baseline' } },
    });
    glyph.shape();
    const before = snapshot();
    const measured = text.measure();
    sharedStyle.color = '#00ff00';
    text.update({ style: sharedStyle, constraints: { anchor: { x: 'right', y: 'bottom' } } });
    const desired = text.measure();
    assert.equal(desired.width, measured.width);
    assert.equal(desired.height, measured.height);
    assert.notDeepEqual([100 + desired.anchorOffset.x, 80 + desired.anchorOffset.y], before[0].position);
    assert.deepEqual(snapshot(), before, 'paint update cannot move accepted glyphs before publication');
    host.stats.reject = true;
    assert.throws(() => glyph.shape(), /Injected renderer rejection/);
    assert.deepEqual(snapshot(), before, 'rejected paint keeps the accepted host origin');
    host.stats.reject = false;
    text.update({ style: { color: '#0000ff' } }); // Explicitly retry the rejected publication.
    glyph.shape();
    assert.deepEqual(snapshot()[0].position, [100 + desired.anchorOffset.x, 80 + desired.anchorOffset.y]);
  } finally {
    handle.dispose();
    font.dispose();
  }
  assert.equal(host.allocations.size, 0);
});

test('TypeGPU keeps accepted placement when reused mutable layout and constraints change', async () => {
  const host = recordingHost();
  const handle = glyph.handle('typegpu:layout-anchor-rejection', host.config);
  const font = glyph.fontFace(new Blob([fontBytes]), { format: msdf });
  const snapshot = () => {
    handle.draw({}, { width: 640, height: 240 });
    return host.recorded.splice(0);
  };
  try {
    await font.load();
    const sharedLayout = { align: 'start' };
    const sharedConstraints = {
      width: { mode: 'exact', size: 240 },
      anchor: { x: 'center', y: 'first-baseline' },
    };
    const text = handle.createText({
      font,
      text: 'Layout',
      layout: sharedLayout,
      constraints: sharedConstraints,
      position: [100, 80],
    });
    glyph.shape();
    const before = snapshot();
    const measured = text.measure();
    sharedLayout.align = 'end';
    sharedConstraints.anchor = { x: 'right', y: 'bottom' };
    text.update({ layout: sharedLayout, constraints: sharedConstraints });
    const desired = text.measure();
    assert.equal(desired.width, measured.width);
    assert.equal(desired.height, measured.height);
    assert.deepEqual(snapshot(), before, 'layout change cannot move accepted glyphs before publication');
    host.stats.reject = true;
    assert.throws(() => glyph.shape(), /Injected renderer rejection/);
    assert.deepEqual(snapshot(), before, 'rejected layout keeps the accepted host origin');
  } finally {
    handle.dispose();
    font.dispose();
  }
  assert.equal(host.allocations.size, 0);
});

test('TypeGPU settles every accepted anchor and a removal in one shape, rewriting only moved records', async () => {
  const host = recordingHost();
  const handle = glyph.handle('typegpu:anchor-settlement', host.config);
  const font = glyph.fontFace(new Blob([fontBytes]), { format: msdf });
  const snapshot = () => {
    handle.draw({}, { width: 640, height: 240 });
    return host.recorded.splice(0);
  };
  try {
    await font.load();
    const first = handle.createText({
      font,
      text: 'First',
      position: [100, 80],
      constraints: { anchor: { x: 'center', y: 'first-baseline' } },
    });
    const second = handle.createText({
      font,
      text: 'Second',
      position: [200, 80],
      constraints: { anchor: { x: 'center', y: 'first-baseline' } },
    });
    const removed = handle.createText({ font, text: 'Removed' });
    glyph.shape();
    const before = snapshot();
    assert.equal(before.length, 3);

    first.update({ text: 'A much longer first paragraph', constraints: { anchor: { x: 'right', y: 'bottom' } } });
    second.update({ text: 'A much longer second paragraph', constraints: { anchor: { x: 'right', y: 'bottom' } } });
    const firstAnchor = first.measure().anchorOffset;
    const secondAnchor = second.measure().anchorOffset;
    removed.dispose();
    glyph.shape();
    const settled = snapshot();
    assert.equal(settled.length, 2, 'the removal leaves two Texts');
    assert.deepEqual(settled[0].position, [100 + firstAnchor.x, 80 + firstAnchor.y]);
    assert.deepEqual(settled[1].position, [200 + secondAnchor.x, 80 + secondAnchor.y]);

    const writes = host.stats.transformWrites;
    second.update({ position: [220, 90] });
    const moved = snapshot();
    assert.deepEqual(moved[0].position, settled[0].position);
    assert.deepEqual(moved[1].position, [220 + secondAnchor.x, 90 + secondAnchor.y]);
    assert.equal(host.stats.transformWrites, writes + 1, 'only the moved Text record is rewritten');
  } finally {
    handle.dispose();
    font.dispose();
  }
  assert.equal(host.allocations.size, 0);
});
