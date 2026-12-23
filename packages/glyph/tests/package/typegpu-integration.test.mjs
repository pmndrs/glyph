import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { recordingHost } from '../support/typegpu-recording-host.mjs';
import { createFontStack, glyph, GlyphFontError, GlyphInputError, msdf, slug, span, txt } from '@pmndrs/glyph';
import { id } from '@pmndrs/glyph/core';
import { TYPEGPU_GLYPH_INFO_BUFFER_ID } from '../../dist/typegpu/internal/codec.js';
import { TypeGpuHost } from '../../dist/typegpu/internal/host.js';
import { defineTypeGpuConfig } from '@pmndrs/glyph/typegpu';
import { ThreeConfig } from '@pmndrs/glyph/three';
import { acquireThreeHandleFont } from '../../dist/three/internal/handle-access.js';
import { immutableFontVariantIdentity } from '../../dist/loaded-font.js';

const fontBytes = await readFile(
  new URL('../../../../apps/r3f-hello-world/assets/inter-latin.font.glb', import.meta.url),
);
const iconSlugBytes = gunzipSync(
  await readFile(
    new URL('../../../../benches/fixtures/rendering/font-awesome-free-6.7.2-slug.font.glb.gz', import.meta.url),
  ),
);
globalThis.GPUBufferUsage ??= { VERTEX: 32, COPY_DST: 8, STORAGE: 128 };
await glyph.init();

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
    assert.throws(
      () =>
        config.device.resource(
          { options: { root, format: 'rgba8unorm', ...options } },
          {
            format: 'pmndrs.bitmap',
            payload: page,
          },
        ),
      stop,
    );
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

test('placement rows reach the shaders in the width that glyphInfo reads, whichever width the engine sends', () => {
  const rows = { 2: [1, 2, 3, 4, 5, 6], 4: [1, 2, 10, 0, 3, 4, 20, 0, 5, 6, 30, 0] };
  const table = (glyphInfo, vectorWidth) => {
    const host = new TypeGpuHost({ root: recordingHost().root, format: 'rgba8unorm', glyphInfo });
    const sent = new Float32Array(rows[vectorWidth]);
    const buffer = host.createBuffer({
      declaration: { kind: 'placement' },
      scalarType: 'f32',
      vectorWidth,
      byteLength: sent.byteLength,
    });
    host.write(buffer, 0, new Uint8Array(sent.buffer));
    // The last row again, alone, as an edit writes it.
    const changed = sent.slice(-vectorWidth);
    changed[0] = 50;
    host.write(buffer, sent.byteLength - changed.byteLength, new Uint8Array(changed.buffer));
    return [...new Float32Array(buffer.gpu.bytes.buffer)];
  };
  assert.deepEqual(table(false, 2), [1, 2, 3, 4, 50, 6]);
  assert.deepEqual(table(false, 4), [1, 2, 3, 4, 50, 6]);
  assert.deepEqual(table(true, 2), [1, 2, 0, 0, 3, 4, 0, 0, 50, 6, 0, 0]);
  assert.deepEqual(table(true, 4), [1, 2, 10, 0, 3, 4, 20, 0, 50, 6, 30, 0]);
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

test('localized TypeGPU edits retain GPU buffers and match a text drawn from the start', async (t) => {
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
    assert.throws(() => text.update({ text: 'invalid', style: { fontSize: -1 } }), /fontSize/);
    assert.deepEqual(snapshot(), edited, 'a refused setter changes nothing');
    text.update({ text: 'temporary' });
    text.update({ text: 'e' });
    glyph.shape();
    const after = snapshot();
    assert.notDeepEqual(after, before);
    assert.equal(host.stats.allocations, allocationCount, 'same-capacity edits allocate no GPU buffers');
    assert.equal(host.stats.preparations, preparationCount, 'unchanged draw bindings stay prepared');
    // A text drawn from the start independently proves the written bytes.
    const cold = handle('cold');
    cold.createText({ font, text: 'y' });
    cold.createText({ font, text: prefix });
    cold.createText({ font, text: 'e' });
    glyph.shape();
    cold.draw({}, { width: 640, height: 240 });
    assert.deepEqual(renderedState(host.recorded.splice(0)), renderedState(after));
    const liveAllocations = host.allocations.size;
    text.update({ text: 'z'.repeat(8192) });
    glyph.shape();
    assert.equal(host.allocations.size, liveAllocations, 'a buffer that grew replaces the one before');
    text.update({ text: 'e' });
    glyph.shape();
    assert.deepEqual(renderedState(snapshot()), renderedState(after));
    host.uploads.length = 0;
    glyph.shape();
    assert.equal(host.uploads.length, 0, 'idle shaping uploads nothing');
  } finally {
    handle.dispose();
    font.dispose();
  }
  assert.equal(host.allocations.size, 0);
});

test('a TypeGPU device part that throws leaves the root empty, leaks nothing and is followed by a whole publication', async (t) => {
  for (const part of ['resource', 'buffer', 'write', 'transform', 'draw', 'order', 'finish']) {
    await t.test(part, async () => {
      const host = recordingHost();
      const handle = glyph.handle(`typegpu:failure-${part}`, host.config);
      const cold = recordingHost();
      const coldHandle = glyph.handle(`typegpu:failure-cold-${part}`, cold.config);
      const font = glyph.fontFace(new Blob([fontBytes]), { format: msdf });
      const drawn = (target, recorder) => {
        target.draw({}, { width: 640, height: 240 });
        return renderedState(recorder.recorded.splice(0));
      };
      try {
        await font.load();
        const kept = handle.createText({ font, text: 'kept', position: [5, 6] });
        // A resource is made once, by the root's first publication; the others fail in a later one.
        if (part !== 'resource') {
          glyph.shape();
          assert.ok(drawn(handle, host).length > 0);
        }

        // One change that calls every part: a new text, whose rows do not fit the buffers there are.
        const grown = 'grown '.repeat(400);
        host.stats.failIn = part;
        const added = handle.createText({ font, text: grown, position: [7, 8] });
        assert.throws(() => glyph.shape(), new RegExp(`Injected failure in ${part}`));
        assert.deepEqual(drawn(handle, host), [], 'the root draws nothing');
        assert.equal(host.owned.size, 0, 'every value a part made is disposed');

        host.stats.failIn = undefined;
        kept.update({ text: 'kept on' });
        glyph.shape();
        coldHandle.createText({ font, text: 'kept on', position: [5, 6] });
        coldHandle.createText({ font, text: grown, position: [7, 8] });
        glyph.shape();
        assert.deepEqual(drawn(handle, host), drawn(coldHandle, cold), 'the next publication draws everything');
        added.dispose();
      } finally {
        handle.dispose();
        coldHandle.dispose();
        font.dispose();
      }
      assert.equal(host.owned.size + cold.owned.size, 0);
      assert.equal(host.allocations.size + cold.allocations.size, 0);
    });
  }
});

test('TypeGPU device parts are called for what changed and no more', async () => {
  const host = recordingHost();
  const handle = glyph.handle('typegpu:calls', host.config);
  const font = glyph.fontFace(new Blob([fontBytes]), { format: msdf });
  const callsOf = (change) => {
    for (const part of Object.keys(host.stats.calls)) host.stats.calls[part] = 0;
    change();
    glyph.shape();
    handle.draw({}, { width: 640, height: 240 });
    return Object.entries(host.stats.calls).filter(([, count]) => count !== 0);
  };
  try {
    await font.load();
    const texts = Array.from({ length: 100 }, (_, index) => handle.createText({ font, text: `Label ${index % 10}` }));
    glyph.shape();
    assert.deepEqual(
      callsOf(() => {}),
      [],
      'an idle shape calls nothing',
    );
    assert.deepEqual(
      callsOf(() => texts[50].update({ position: [3, 4] })),
      [],
      'a move calls nothing: the host uploads it when it draws',
    );
    const edit = new Map(callsOf(() => texts[50].update({ text: 'Lable 0' })));
    assert.deepEqual([...edit.keys()], ['write', 'finish'], 'an edit of as many letters writes rows');
    assert.ok(edit.get('write') <= 6);
    const shorter = new Map(callsOf(() => texts[50].update({ text: 'Lab 0' })));
    assert.ok((shorter.get('draw') ?? 0) <= 2, 'an edit makes only the draws it changed');
    assert.equal(shorter.get('buffer'), undefined);
  } finally {
    handle.dispose();
    font.dispose();
  }
  assert.equal(host.owned.size, 0);
});

test('a TypeGPU frame that nothing changed uploads nothing', async () => {
  const host = recordingHost();
  const handle = glyph.handle('typegpu:idle', host.config);
  const font = glyph.fontFace(new Blob([fontBytes]), { format: msdf });
  const frame = (width) => {
    host.uploads.length = 0;
    host.stats.viewportWrites = 0;
    glyph.shape();
    handle.draw({}, { width, height: 240 });
    return { rows: host.uploads.length, viewport: host.stats.viewportWrites };
  };
  try {
    await font.load();
    handle.createText({ font, text: 'idle', position: [1, 2] });
    assert.ok(frame(640).rows > 0);
    assert.deepEqual(frame(640), { rows: 0, viewport: 0 });
    assert.deepEqual(frame(320), { rows: 0, viewport: 1 }, 'a resize uploads the size');
    assert.deepEqual(frame(320), { rows: 0, viewport: 0 });
  } finally {
    handle.dispose();
    font.dispose();
  }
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
    host.stats.failIn = 'finish';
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
    host.stats.failIn = undefined;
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

test('TypeGPU holds the drawn anchor while an update is pending and after one failed', async () => {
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
    host.stats.failIn = 'finish';
    assert.throws(() => glyph.shape(), /Injected failure in finish/);
    assert.deepEqual(snapshot(), [], 'a root whose device failed draws nothing');
    host.stats.failIn = undefined;
    text.update({ text: 'Much longer pending text' }); // Naming the text again asks for the next publication.
    glyph.shape();
    assert.deepEqual(snapshot()[0].position, [100 + desired.anchorOffset.x, 80 + desired.anchorOffset.y]);
    host.stats.failIn = 'finish';
    text.update({ text: 'Second pending paragraph', constraints: { anchor: { x: 'center', y: 'bottom' } } });
    assert.throws(() => glyph.shape(), /Injected failure in finish/);
    host.stats.failIn = undefined;
    text.update({ constraints: { anchor: { x: 'left', y: 'first-baseline' } } });
    const retried = text.measure();
    glyph.shape();
    assert.deepEqual(
      snapshot()[0].position,
      [100 + retried.anchorOffset.x, 80 + retried.anchorOffset.y],
      'an anchor edit draws the text whose publication failed',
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

test('TypeGPU takes a font stack of FontFace selections, alone or in a span, and leases their Fonts', async () => {
  const host = recordingHost();
  const handle = glyph.handle('typegpu:face-stack', host.config);
  const hooks = glyph.handle('typegpu:face-stack-hook-fonts', ThreeConfig);
  const latin = glyph.fontFace(new Blob([fontBytes]), { format: msdf });
  const icons = glyph.fontFace(new Blob([iconSlugBytes], { type: 'model/gltf-binary' }), { format: slug });
  const unloaded = glyph.fontFace(new Blob([fontBytes]), { format: slug });
  const fonts = [];
  try {
    await Promise.all([latin.load(), icons.load()]);
    fonts.push(acquireThreeHandleFont(hooks, latin), acquireThreeHandleFont(hooks, icons));
    const columns = (text) => {
      const { glyphCount, glyphIds, glyphFontSlots, x } = text.glyphs();
      return {
        glyphIds: Array.from(glyphIds.subarray(0, glyphCount)),
        glyphFontSlots: Array.from(glyphFontSlots.subarray(0, glyphCount)),
        x: Array.from(x.subarray(0, glyphCount)),
      };
    };
    const stack = createFontStack(latin, icons);
    const fromFaces = handle.createText({ font: stack, text: 'Hello ' });
    const fromFonts = handle.createText({ font: createFontStack(fonts[0], fonts[1]), text: 'Hello ' });
    const fromSpan = handle.createText({ font: latin, text: txt`Hello ${span(icons)``}` });
    const expected = columns(fromFonts);
    assert.deepEqual(columns(fromFaces), expected);
    assert.deepEqual(columns(fromSpan), expected);
    assert.equal(new Set(expected.glyphFontSlots).size, 2);

    fromFaces.update({ font: latin });
    assert.notDeepEqual(columns(fromFaces).glyphFontSlots, expected.glyphFontSlots);
    fromFaces.update({ font: stack });
    assert.deepEqual(columns(fromFaces), expected, 'a stack named again is leased again');
    fromSpan.update({ text: 'Hello' });
    fromSpan.update({ text: txt`Hello ${span(createFontStack(icons, latin))``}` });
    assert.deepEqual(columns(fromSpan), expected);

    assert.throws(
      () => handle.createText({ font: createFontStack(latin, unloaded), text: 'late' }),
      (error) => error instanceof GlyphFontError && error.reason === 'FONT_FACE_FORMAT_NOT_LOADED',
    );
    assert.throws(
      () => fromFaces.update({ font: createFontStack(latin, fonts[0]) }),
      (error) => error instanceof GlyphInputError && error.path.join('.') === 'font',
    );
    assert.deepEqual(columns(fromFaces), expected, 'a refused stack leaves the text as it was');
    // Leases on the icon Font: a twin naming the hook Fonts releases the engine's; the face stack one more.
    const iconLeases = () => immutableFontVariantIdentity(fonts[1]).leases;
    const beforeDispose = iconLeases();
    fromFonts.dispose();
    const engineReleased = beforeDispose - iconLeases();
    fromFaces.dispose();
    assert.equal(beforeDispose - iconLeases(), 2 * engineReleased + 1, 'dispose releases the face lease');
    fromSpan.dispose();
    assert.equal(latin.disposed, false, 'a text never disposes the faces it names');
  } finally {
    for (const font of fonts) font.dispose();
    handle.dispose();
    hooks.dispose();
    latin.dispose();
    icons.dispose();
    unloaded.dispose();
  }
});
