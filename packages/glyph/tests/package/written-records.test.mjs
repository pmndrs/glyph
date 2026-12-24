import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import * as THREE from 'three/webgpu';

import { glyph, msdf, slug } from '@pmndrs/glyph';
import { defineThreeConfig } from '@pmndrs/glyph/three';
import { defineTypeGpuConfig } from '@pmndrs/glyph/typegpu';
import { SlugBandResidency } from '../../dist/raster/internal/slug-residency.js';
import { EffectsInUse, WriteLog } from '../../dist/raster/internal/written-records.js';
import { recordingDevice } from '../support/typegpu-recording-device.mjs';

const fixture = (name) => readFile(new URL(`../../../../benches/fixtures/rendering/${name}.font.glb`, import.meta.url));
await glyph.init();

/** Counts the rows read since the last call, and the rows written meanwhile to the lane that they were read from. */
function countRows(reader) {
  const written = new Map();
  let lane;
  let read = 0;
  let stride = 0;
  const { add, since } = WriteLog.prototype;
  WriteLog.prototype.add = function (ranges) {
    written.set(this, [...(written.get(this) ?? []), ...ranges]);
    return add.call(this, ranges);
  };
  // A reader asks the log of its lane what was written, and then reads that.
  WriteLog.prototype.since = function (seen) {
    lane = this;
    return since.call(this, seen);
  };
  const { use } = reader.prototype;
  let source;
  reader.prototype.use = function (records, start, end, width) {
    source = lane;
    stride = width;
    read += end - start;
    return use.call(this, records, start, end, width);
  };
  return {
    take() {
      const rows = (written.get(source) ?? []).reduce((sum, { start, end }) => sum + (end - start) / (stride * 4), 0);
      const counted = { read, written: rows };
      written.clear();
      source = undefined;
      read = 0;
      return counted;
    },
    restore() {
      Object.assign(WriteLog.prototype, { add, since });
      reader.prototype.use = use;
    },
  };
}

/** No stretch of it comes twice, so that rows moved to another place differ from the ones they replace. */
const words = 'the quick brown fox jumps over a lazy dog while seven grey herons watch'.split(' ');
const prose = Array.from({ length: 900 }, (_, at) => words[(at * at * 7 + (at >> 3)) % words.length]).join(' ');
let rooms = 0;
const renderers = {
  Three: () => {
    const root = glyph.handle(`three:written-records-${rooms++}`, defineThreeConfig())('root');
    const scene = new THREE.Scene();
    return {
      create(options) {
        const text = root.createText(options);
        scene.add(text);
        return text;
      },
      publish: () => scene.updateMatrixWorld(true),
      dispose: () => root.dispose(),
    };
  },
  TypeGPU: () => {
    const { root } = recordingDevice();
    const handle = glyph.handle('typegpu:written-records', defineTypeGpuConfig({ root, format: 'rgba8unorm' }));
    return {
      create: (options) => handle.createText(options),
      publish: () => glyph.shape(),
      dispose: () => handle.dispose(),
    };
  },
};

for (const [name, open] of Object.entries(renderers)) {
  for (const [format, file, reader] of [
    [msdf, 'inter-mtsdf', EffectsInUse],
    [slug, 'inter-slug', SlugBandResidency],
  ]) {
    test(`replace() has ${name} read the ${file} rows it wrote and no other`, async () => {
      const font = glyph.fontFace(new Blob([await fixture(file)]), { format });
      await font.load();
      const renderer = open();
      const rows = countRows(reader);
      try {
        const text = renderer.create({
          font,
          text: prose,
          style: { fontSize: 16 },
          constraints: { width: { mode: 'exact', size: 600 } },
        });
        renderer.publish();
        const glyphs = text.glyphs().glyphIds.length;
        assert.ok(rows.take().read >= 3_000 && glyphs >= 3_000, 'a new text is read whole');
        let least = Infinity;
        for (const [start, end, insert] of [
          [2_000, 2_000, 'x'],
          [2_000, 2_001, ''],
          [900, 900, 'word '],
          [900, 905, ''],
          [3_500, 3_501, 'y'],
        ]) {
          text.replace(start, end, insert);
          renderer.publish();
          const { read, written } = rows.take();
          assert.ok(read <= written, `${insert || 'a deletion'}: read ${read} of ${written} written rows`);
          least = Math.min(least, read || Infinity);
        }
        assert.ok(least < 200, `the cheapest edit read ${least} rows`);
      } finally {
        rows.restore();
        renderer.dispose();
        font.dispose();
      }
    });
  }
}
