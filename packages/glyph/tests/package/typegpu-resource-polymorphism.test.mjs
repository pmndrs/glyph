import assert from 'node:assert/strict';
import test from 'node:test';

import tgpu, { d } from 'typegpu';

import {
  msdfAtlasSizeAccessor,
  msdfFragment,
  msdfPixelRangeAccessor,
  msdfSampleSlot,
} from '../../dist/shaders/typegpu/index.js';

test('MTSDF resources can be supplied through slots and accessors', () => {
  const sample = tgpu.fn([d.vec2f, d.u32], d.vec4f)`(coordinate, layer) {
    return vec4f(coordinate, f32(layer), 1.0);
  }`;
  const configured = msdfFragment
    .with(msdfSampleSlot, sample)
    .with(msdfAtlasSizeAccessor, d.vec2f(64, 32))
    .with(msdfPixelRangeAccessor, d.f32(4));
  const source = tgpu.resolve([configured]);
  assert.match(source, /fn item\(/);
  assert.doesNotMatch(source, /texture_2d|textureSample/);
});
