import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { glyph, type FontFace } from '@pmndrs/glyph';
import { bakeFont } from '@pmndrs/glyph/bake';
import { rasterBake } from '@pmndrs/glyph/baker';
import { defineGlyphConfig } from '@pmndrs/glyph/core';
import { afterAll, beforeAll, expect, test } from 'vitest';

import glyphExampleBaker from '@pmndrs/glyph-example-raster/baker';
import { glyphExample } from '@pmndrs/glyph-example-raster';
import { defineExampleConfig, type ExampleHandle } from '../src/index.js';
import { RecordingRoot, type RecordedDraw } from './recording-root.js';

const source = new URL('../../../benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf', import.meta.url);
const shaperWasm = new URL('../../glyph/dist/text-shaper.wasm', import.meta.url);
const viewport = { width: 1000, height: 1000 };

let directory: string;
let font: FontFace<ReturnType<typeof glyphExample>>;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'glyph-example-renderer-'));
  const output = join(directory, 'inter.font.glb');
  await bakeFont({
    input: source,
    output,
    font: { fontFaceIndex: 0 },
    rasters: [rasterBake(glyphExampleBaker, { packaging: { artifact: 'embedded' }, options: { paletteSeed: 7 } })],
  });
  await glyph.init({ wasm: await readFile(shaperWasm) });
  font = glyph.fontFace(new Blob([new Uint8Array(await readFile(output))], { type: 'model/gltf-binary' }), {
    format: glyphExample({ paletteSeed: 7 }),
  });
  await font.load();
});

afterAll(async () => {
  font.dispose();
  await rm(directory, { recursive: true, force: true });
});

/** What the handle draws now. */
function drawn(root: RecordingRoot, handle: ExampleHandle): readonly RecordedDraw[] {
  root.draws.length = 0;
  handle.draw(root.pass, viewport);
  return [...root.draws];
}

function glyphCount(draws: readonly RecordedDraw[]): number {
  return draws.reduce((count, draw) => count + draw.instanceCount, 0);
}

test('draws the supplied geometry once per glyph, from the lanes of its own format', () => {
  const root = new RecordingRoot();
  const handle = glyph.handle('example:draws', defineExampleConfig(root.options));
  try {
    const text = handle.createText({ font, text: 'Glyph', style: { fontSize: 48 }, position: [12, 24] });
    glyph.shape();
    const [draw, ...others] = drawn(root, handle);
    expect(others).toEqual([]);
    expect(draw).toMatchObject({ indexCount: 6, instanceCount: 5, firstInstance: 0 });
    const [position, uv, origin, size, color] = draw!.vertexBuffers;
    expect([...new Float32Array(position!.bytes.buffer)]).toEqual([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]);
    expect([...new Float32Array(uv!.bytes.buffer)]).toEqual([0, 0, 1, 0, 1, 1, 0, 1]);
    expect([...new Uint16Array(draw!.indexBuffer.bytes.buffer)]).toEqual([0, 1, 2, 0, 2, 3]);
    const left = [...new Float32Array(origin!.bytes.buffer, 0, 10)].filter((_value, index) => index % 2 === 0);
    expect(left).toEqual([...left].sort((a, b) => a - b));
    expect(new Set(left).size).toBe(5);
    expect(new Float32Array(size!.bytes.buffer)[0]).toBeGreaterThan(0);
    expect(new Float32Array(color!.bytes.buffer)[3]).toBeGreaterThan(0);

    const uploaded = root.uploadedBytes;
    glyph.shape();
    expect(glyphCount(drawn(root, handle))).toBe(5);
    expect(root.uploadedBytes).toBe(uploaded);

    text.update({ text: 'Glyph!' });
    glyph.shape();
    expect(glyphCount(drawn(root, handle))).toBe(6);

    text.dispose();
    glyph.shape();
    expect(drawn(root, handle)).toEqual([]);
  } finally {
    handle.dispose();
  }
  expect(root.buffers.size).toBe(0);
});

test('a failed update is thrown, and the next change of the text draws all of it again', () => {
  const root = new RecordingRoot();
  const handle = glyph.handle('example:failure', defineExampleConfig(root.options));
  try {
    const text = handle.createText({ font, text: 'Glyph', style: { fontSize: 48 } });
    glyph.shape();
    text.update({ text: 'Failed update' });
    root.failNextUpload = true;
    expect(() => glyph.shape()).toThrow('injected upload failure');
    expect(drawn(root, handle)).toEqual([]);
    text.update({ text: 'Glyphs' });
    glyph.shape();
    expect(glyphCount(drawn(root, handle))).toBe(6);
  } finally {
    handle.dispose();
  }
  expect(root.buffers.size).toBe(0);
});

test('an engine that differs in one part overrides that part alone', () => {
  const root = new RecordingRoot();
  const base = defineExampleConfig(root.options);
  let written = 0;
  const config = defineGlyphConfig({
    ...base,
    device: {
      ...base.device,
      write: (host, buffer, byteOffset, bytes) => {
        written += bytes.byteLength;
        base.device.write(host, buffer, byteOffset, bytes);
      },
    },
  });
  const handle = glyph.handle('example:one-part', config);
  try {
    handle.createText({ font, text: 'Glyph', style: { fontSize: 48 } });
    const before = root.uploadedBytes;
    glyph.shape();
    expect(written).toBeGreaterThan(0);
    // The rest is the geometry of the format, which is a resource and not a buffer write.
    expect(root.uploadedBytes - before - written).toBe(12 * 4 + 8 * 4 + 6 * 2);
    expect(glyphCount(drawn(root, handle))).toBe(5);
  } finally {
    handle.dispose();
  }
});
