import assert from 'node:assert/strict';
import test from 'node:test';

import * as THREE from 'three/webgpu';

import { msdfSchema } from '../../dist/raster/msdf.js';
import { slugSchema } from '../../dist/raster/slug.js';
import { WriteLog } from '../../dist/raster/internal/written-records.js';
import { commitBufferMutations } from '../../dist/three/internal/host-buffer.js';
import {
  attachMsdfDrawState,
  registerMsdfAtlasUse,
  registerMsdfEffectVariants,
  syncMsdfDraws,
} from '../../dist/three/internal/msdf-draws.js';
import { attachSlugDrawState, registerSlugPageUse, syncSlugDraws } from '../../dist/three/internal/slug-residency.js';

const NONE = new Map();

/** A retained lane of `records` rows that counts the rows read from it one value at a time. */
function lane(id, array, vectorWidth) {
  const read = new Set();
  const counted = new Proxy(array, {
    get(target, key) {
      if (typeof key === 'string' && /^\d+$/.test(key)) read.add(Math.floor(Number(key) / vectorWidth));
      const value = target[key];
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const attribute = new THREE.StorageInstancedBufferAttribute(array, vectorWidth);
  const buffer = {
    codecBufferId: id,
    vectorWidth,
    capacityRecords: array.length / vectorWidth,
    array: counted,
    attribute,
    writes: new WriteLog(),
  };
  // The commit writes through the plain array: only the draws' reads are counted.
  return { buffer, written: { ...buffer, array }, array, read };
}

function write(lanes, start, end) {
  commitBufferMutations({
    operations: [],
    uploads: lanes.map(({ written }) => {
      const bytes = written.vectorWidth * 4;
      return { buffer: written, start: start * bytes, end: end * bytes };
    }),
  });
}

function mesh(start, count) {
  const draw = new THREE.Mesh(new THREE.InstancedBufferGeometry());
  run(draw, start, count);
  return draw;
}

function run(draw, start, count) {
  draw.userData.pmndrsGlyphRunStart = start;
  draw.geometry.instanceCount = count;
}

function msdfDraw(glyphs, colors, start, count) {
  const seen = [];
  const complete = new THREE.NodeMaterial();
  const names = new Map([[complete, 'both']]);
  registerMsdfAtlasUse(complete, { use: (_lane, from, to) => seen.push([from, to]) });
  registerMsdfEffectVariants(complete, ({ outline, shadow }) => {
    const material = new THREE.NodeMaterial();
    names.set(material, outline ? 'outline' : shadow ? 'shadow' : 'none');
    return material;
  });
  const draw = mesh(start, count);
  const buffers = msdfSchema.buffers;
  attachMsdfDrawState(
    draw,
    complete,
    new Map([
      [buffers.effect.id, glyphs.buffer],
      [buffers.effectColor.id, colors.buffer],
    ]),
  );
  return { draw, seen, variant: () => names.get(draw.material) };
}

const rows = (ranges) => new Set(ranges.flatMap(([from, to]) => Array.from({ length: to - from }, (_, i) => from + i)));

for (const count of [1_000, 200_000]) {
  test(`an edit has a draw of ${count} glyphs read the records it wrote and no other`, () => {
    const buffers = msdfSchema.buffers;
    const glyphs = lane(buffers.effect.id, new Float32Array(count * 4), 4);
    const colors = lane(buffers.effectColor.id, new Uint32Array(count * 2), 2);
    const { draw, seen } = msdfDraw(glyphs, colors, 0, count);
    write([glyphs, colors], 0, count);
    syncMsdfDraws([draw], NONE);
    assert.equal(rows(seen).size, count, 'a new draw reads its whole run');
    seen.length = 0;
    colors.read.clear();

    write([glyphs, colors], 500, 512);
    syncMsdfDraws([draw], NONE);
    const wrote = Array.from({ length: 12 }, (_, index) => 500 + index);
    assert.deepEqual([...rows(seen)], wrote);
    assert.deepEqual([...colors.read], wrote);
    seen.length = 0;
    colors.read.clear();

    run(draw, 2, count - 4);
    syncMsdfDraws([draw], NONE);
    run(draw, 0, count);
    syncMsdfDraws([draw], NONE);
    assert.deepEqual(
      [...rows(seen)].sort((a, b) => a - b),
      [0, 1, count - 2, count - 1],
      'a run reads what it gained at its ends',
    );

    const slug = lane(slugSchema.buffers.glyph.id, new Uint32Array(count * 2), 2);
    const material = new THREE.NodeMaterial();
    const admitted = [];
    registerSlugPageUse(material, { use: (_lane, from, to) => admitted.push([from, to]) });
    const slugDraw = mesh(0, count);
    attachSlugDrawState(slugDraw, material, new Map([[slug.buffer.codecBufferId, slug.buffer]]));
    syncSlugDraws([slugDraw]);
    admitted.length = 0;
    write([slug], 500, 512);
    syncSlugDraws([slugDraw]);
    assert.deepEqual([...rows(admitted)], wrote);
  });
}

test('a draw that reads only what was written renders with the graph its whole run needs', () => {
  let seed = 0x2545f491;
  const random = (limit) => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) % limit;
  };
  const capacity = 64;
  const buffers = msdfSchema.buffers;
  const glyphs = lane(buffers.effect.id, new Float32Array(capacity * 4), 4);
  const colors = lane(buffers.effectColor.id, new Uint32Array(capacity * 2), 2);
  const kept = msdfDraw(glyphs, colors, 0, 40);
  const graphs = new Set();
  for (let step = 0; step < 4_000; step += 1) {
    // Several publications can pass before a draw is looked at again, more of them than the log holds.
    for (let writes = random(8); writes > 0; writes -= 1) {
      const start = random(capacity);
      const end = Math.min(capacity, start + 1 + random(12));
      for (let record = start; record < end; record += 1) {
        colors.array[record * 2] = random(30) === 0 ? 0xff000000 : 0x00ffffff;
        colors.array[record * 2 + 1] = random(30) === 0 ? 0x01000000 : 0;
      }
      write([glyphs, colors], start, end);
    }
    if (random(5) === 0) run(kept.draw, random(3) === 0 ? random(20) : 0, random(44));
    syncMsdfDraws([kept.draw], NONE);
    const { pmndrsGlyphRunStart: start } = kept.draw.userData;
    const fresh = msdfDraw(glyphs, colors, start, kept.draw.geometry.instanceCount);
    syncMsdfDraws([fresh.draw], NONE);
    assert.equal(kept.variant(), fresh.variant(), `step ${step}`);
    graphs.add(kept.variant());
  }
  assert.deepEqual([...graphs].sort(), ['both', 'none', 'outline', 'shadow']);
});
