import assert from 'node:assert/strict';
import test from 'node:test';

import { d } from 'typegpu';

import {
  bitmapVertexSnapped,
  snapClipAxis,
  snapDecorationClipAxis,
  TypeGpuBitmapInstance,
  TypeGpuBitmapVertexInput,
} from '../../dist/shaders/typegpu/bitmap-shader.js';
import {
  referenceBitmapAtlasUv,
  referenceBitmapQuadPosition,
  referenceProjectClipPosition,
  referenceSnappedClipPosition,
} from '../../dist/shaders/typegpu/bitmap-reference.js';

const IDENTITY_COLUMN_MAJOR = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
/** A non-trivial column-major projection-like matrix with f32-exact entries only. */
const PROJECTION_COLUMN_MAJOR = [0.5, 0, 0, 0, 0, 1, 0, 0, 0, 0, -0.25, -0.125, 3, -2, 5, 8.5];

const QUAD_POSITIONS = [
  [0, 0],
  [0.25, 0.75],
  [0.5, 0.5],
  [1, 1],
];
const SCREEN_SIZES = [
  [800, 600],
  [1280, 720],
  [1024, 1024],
];

/** Builds one instance value with dyadic-rational fields so both sides see identical f32 inputs. */
function instanceAt(origin, size, uvOrigin, uvSize) {
  return TypeGpuBitmapInstance({
    origin: d.vec2f(origin[0], origin[1]),
    size: d.vec2f(size[0], size[1]),
    uvOrigin: d.vec2f(uvOrigin[0], uvOrigin[1]),
    uvSize: d.vec2f(uvSize[0], uvSize[1]),
    color: d.vec4f(0.75, 0.5, 0.25, 0.5),
    pageIndex: d.u32(2),
  });
}

function vertexInputFor(instance, quadPosition, mvpEntries, screenSize) {
  return TypeGpuBitmapVertexInput({
    quadPosition: d.vec2f(quadPosition[0], quadPosition[1]),
    quadUv: d.vec2f(quadPosition[0], quadPosition[1]),
    instance,
    modelViewProjection: d.mat4x4f(...mvpEntries),
    screenSize: d.vec2f(screenSize[0], screenSize[1]),
  });
}

/** Runs one shipped shader function on the CPU; TypeGPU functions are directly callable outside a shader. */
function evaluate(fn, ...args) {
  return plain(fn(...args));
}

/** Vec and struct instances expose their numbers through a JSON representation. */
function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

/** Component-wise comparison with room for one f32 rounding step in the simulated GPU values. */
function assertClose(actual, expected, message) {
  for (let index = 0; index < expected.length; index += 1) {
    const expectedValue = expected[index];
    assert.ok(
      Math.abs(actual[index] - expectedValue) <= 1e-6 * Math.max(1, Math.abs(expectedValue)),
      `${message ?? 'value'} mismatch at component ${index}: ${actual[index]} vs ${expectedValue}`,
    );
  }
}

test('the pixel-snapped variant rounds device-space landing without moving other channels', () => {
  const instance = instanceAt([3.5, 2.25], [17, 11], [0.125, 0.25], [0.0625, 0.5]);
  for (const mvp of [IDENTITY_COLUMN_MAJOR, PROJECTION_COLUMN_MAJOR]) {
    for (const quadPosition of QUAD_POSITIONS) {
      for (const screenSize of SCREEN_SIZES) {
        const input = vertexInputFor(instance, quadPosition, mvp, screenSize);
        const output = evaluate(bitmapVertexSnapped, input);
        const clip = referenceProjectClipPosition(
          mvp,
          referenceBitmapQuadPosition([3.5, 2.25], [17, 11], quadPosition),
        );

        assertClose(
          plain(output.clipPosition),
          referenceSnappedClipPosition(clip, screenSize),
          `snapping mismatch for screen ${JSON.stringify(screenSize)}, quad ${JSON.stringify(quadPosition)}`,
        );
        assert.deepEqual(
          plain(output.atlasUv),
          plain(referenceBitmapAtlasUv([0.125, 0.25], [0.0625, 0.5], quadPosition)),
          'snapping must not disturb atlas addressing',
        );
      }
    }
  }
});

test('a snapped decoration keeps one whole-pixel distance from its snapped baseline at every sub-pixel position', () => {
  // Pixel rows grow downwards here, as in paragraph space; clip y grows upwards, so a row r is clip 1 - 2r/size.
  const physicalSize = 600;
  const clip = (row) => d.vec2f(Math.fround(1 - (row * 2) / physicalSize), 1);
  const rowOf = (value) => Math.round(((1 - value) * physicalSize) / 2);
  const glyphRow = (row) => rowOf(evaluate(snapClipAxis, clip(row).x, 1, physicalSize));
  // Underline and line-through geometry from the font, in pixels: offset below (+) or above (-) the baseline, thickness.
  for (const [offset, thickness] of [
    [1.9, 0.8],
    [2.3, 1.2],
    [-4.6, 1.5],
    [1.5, 0.4],
  ]) {
    const placements = new Set();
    for (let fraction = 0; fraction < 1; fraction += 1 / 32) {
      const baseline = 40.5 + fraction;
      const top = baseline + offset;
      const [topRow, bottomRow] = [0, 1].map((corner) =>
        rowOf(
          evaluate(snapDecorationClipAxis, clip(top), clip(top + thickness), clip(baseline), corner, 1, physicalSize),
        ),
      );
      // Distance from where a glyph corner on the same baseline lands, and the drawn thickness.
      placements.add(`${topRow - glyphRow(baseline)}/${bottomRow - topRow}`);
    }
    assert.equal(placements.size, 1, `offset ${offset}, thickness ${thickness}: ${[...placements].join(', ')}`);
    const [distance, drawn] = [...placements][0].split('/').map(Number);
    assert.equal(drawn, Math.max(1, Math.floor(thickness + 0.5 - 1 / 256)), 'thickness is whole pixels, at least one');
    assert.ok(Math.abs(distance - offset) <= 0.5, 'the offset is rounded, never dropped');
  }
});
