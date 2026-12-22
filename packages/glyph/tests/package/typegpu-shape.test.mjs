/** The TypeGPU shape maths run on the CPU, where a stroke's coverage and box can be checked against its geometry. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { path } from '@pmndrs/glyph/shape';
import tgpu, { d } from 'typegpu';
import { glOptions } from '@typegpu/gl';

import { encodeStroke } from '../../dist/shape/encode.js';
import { SHAPE_CAP_ROUND, SHAPE_HIDDEN, SHAPE_JOIN_MITER } from '../../dist/shape/state.js';
import {
  shapeCorner,
  shapeCoverage,
  shapeStrokeCoverage,
  TypeGpuShapeRecord,
} from '../../dist/shaders/typegpu/shape.js';
import {
  slugBandCurveTexelSlot,
  slugBandCurveWidthAccessor,
  slugHeaderTexelSlot,
  slugHeaderWidthAccessor,
} from '../../dist/shaders/typegpu/slug/slug-texture.js';

function records(source) {
  const words = encodeStroke(path(source));
  const texel = (index) => d.vec4f(...words.subarray(index * 4, index * 4 + 4));
  return Array.from({ length: words.length / 20 }, (_, record) => ({
    first: texel(record * 5),
    second: texel(record * 5 + 1),
    third: texel(record * 5 + 2),
    own: texel(record * 5 + 3),
    others: texel(record * 5 + 4),
  }));
}

/** What the segments of a stroke cover together of the pixel centred on a path point, at one pixel per path unit. */
function covered(source, x, y, { width = 4, from = 0, to = 1, flags = SHAPE_JOIN_MITER, dash = [0, 0, 0, 4] } = {}) {
  const line = d.vec4f(width / 2, from, to, flags);
  return records(source).map(
    (record) => shapeStrokeCoverage(d.vec2f(x, y), d.vec2f(1, 0), d.vec2f(0, 1), record, line, d.vec4f(...dash)).x,
  );
}
const sum = (values) => values.reduce((total, value) => total + value, 0);
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-4, `${actual} is not ${expected}`);

test('a stroke covers its width, its trimmed length, its caps and its dashes', () => {
  const line = 'M0 0H20';
  near(sum(covered(line, 10, 0)), 1);
  near(sum(covered(line, 10, 2)), 0.5);
  near(sum(covered(line, 10, 3)), 0);
  near(sum(covered(line, -1, 0)), 0);
  near(sum(covered(line, -1, 0, { flags: SHAPE_CAP_ROUND })), 1);
  near(sum(covered(line, 5, 0, { from: 0.5 })), 0);
  near(sum(covered(line, 10, 0, { from: 0.5 })), 0.5);
  const dash = [4, 4, 0, 4];
  near(sum(covered(line, 2, 0, { dash })), 1);
  near(sum(covered(line, 6, 0, { dash })), 0);
  near(sum(covered(line, 0, 0, { width: 0.1, flags: 0 })), 0.05);
});

test('the segments of a corner share its pixels out instead of painting them twice', () => {
  const corner = 'M0 20V0H20';
  for (const [x, y] of [
    [0.5, 0.25],
    [1, 0.5],
    [-1, 0],
    [0, -1],
    [5, 0],
    [0, 5],
  ]) {
    const parts = covered(corner, x, y);
    near(sum(parts), 1);
    near(Math.max(...parts), 1);
  }
});

test('the quad holds the ink and its fringe, and collapses when nothing of it is drawn', () => {
  const [record] = records('M0 0H20');
  const pixels = d.mat4x4f(d.vec4f(0.02, 0, 0, 0), d.vec4f(0, 0.02, 0, 0), d.vec4f(0, 0, 1, 0), d.vec4f(0, 0, 0, 1));
  const corner = (x, y, line) =>
    shapeCorner(d.vec2f(x, y), true, record, line, d.vec4f(0, 0, 0, 4), pixels, d.vec2f(100, 100));
  const low = corner(0, 0, d.vec4f(2, 0, 1, 0));
  const high = corner(1, 1, d.vec4f(2, 0, 1, 0));
  assert.ok(low.x <= -2.5 && low.y <= -2.5 && high.x >= 22.5 && high.y >= 2.5);
  assert.ok(low.x > -4 && high.x < 24);
  for (const line of [d.vec4f(2, 0, 1, SHAPE_HIDDEN), d.vec4f(0, 0, 1, 0), d.vec4f(2, 0.5, 0.5, 0)]) {
    assert.deepEqual([...corner(1, 1, line)], [...corner(0, 0, line)]);
  }
});

test('the coverage resolves for both backends without a builtin GLSL lacks', () => {
  // The test runner compiles no `'use gpu'` source, so this loader is written in WGSL; both outputs only name it.
  const texel = tgpu.fn([d.vec2i], d.vec4u)`(coords) { return vec4u(0); }`;
  const coverage = tgpu
    .fn(
      [d.vec2f, d.bool, TypeGpuShapeRecord, d.vec4f, d.vec4f],
      d.vec2f,
    )(shapeCoverage)
    .with(slugHeaderWidthAccessor, d.u32(1024))
    .with(slugBandCurveWidthAccessor, d.u32(1024))
    .with(slugHeaderTexelSlot, texel)
    .with(slugBandCurveTexelSlot, texel);
  assert.match(tgpu.resolve([coverage]), /dpdx\(/);
  assert.doesNotMatch(tgpu.resolve([coverage], glOptions()), /unpack2x16|dpdx\(|dpdy\(|saturate\(/);
});
