import { d, tgpu } from 'typegpu';
import { expect, test } from 'vitest';

import { glyphExampleCodec, glyphExampleSchema, glyphExampleShaderContract } from '@pmndrs/glyph-example-raster';
import { glyphExampleTslVariant } from '@pmndrs/glyph-example-raster/tsl';
import {
  glyphExampleTypeGpuVariant,
  glyphExampleFragment,
  glyphExampleVertex,
  TypeGpuGlyphExampleFragmentInput,
  TypeGpuGlyphExampleVertexInput,
} from '@pmndrs/glyph-example-raster/typegpu';

import { glyphExampleRendererLanguageFixtures } from './renderer-language-fixture.js';

test('renderer languages share one exact portable shader contract', () => {
  expect(glyphExampleRendererLanguageFixtures.map((variant) => variant.language)).toEqual([
    'typegpu',
    'tsl',
    'wgsl',
    'glsl',
  ]);
  for (const variant of glyphExampleRendererLanguageFixtures) {
    expect(variant.formatId).toBe(glyphExampleShaderContract.formatId);
    expect(variant.geometry).toBe(glyphExampleShaderContract.geometry);
    expect(variant.buffers).toBe(glyphExampleShaderContract.buffers);
    expect(variant.resources).toBe(glyphExampleShaderContract.resources);
    expect(variant.outputs).toBe(glyphExampleShaderContract.outputs);
  }
});

test('the TypeGPU realization matches the same contract and resolves to WGSL', () => {
  expect(glyphExampleTslVariant.language).toBe('tsl');
  expect(glyphExampleTypeGpuVariant).toMatchObject({
    language: 'typegpu',
    formatId: glyphExampleTslVariant.formatId,
    geometry: glyphExampleTslVariant.geometry,
    buffers: glyphExampleTslVariant.buffers,
  });
  expect(glyphExampleShaderContract).toMatchObject({
    formatId: glyphExampleCodec.raster.id,
    geometry: glyphExampleSchema.render?.geometry,
    buffers: {
      origin: { id: glyphExampleSchema.buffers.origin.id, vectorWidth: glyphExampleSchema.buffers.origin.lanes.length },
      size: { id: glyphExampleSchema.buffers.size.id, vectorWidth: glyphExampleSchema.buffers.size.lanes.length },
      color: { id: glyphExampleSchema.buffers.color.id, vectorWidth: glyphExampleSchema.buffers.color.lanes.length },
    },
  });
  expect(tgpu.resolve([glyphExampleVertex])).toContain('fn glyphExampleVertex(');
  expect(tgpu.resolve([glyphExampleFragment])).toContain('fn glyphExampleFragment(');
  const output = glyphExampleVertex(
    TypeGpuGlyphExampleVertexInput({
      quadPosition: d.vec2f(0.25, 0.75),
      quadUv: d.vec2f(0.25, 0.75),
      instance: { origin: d.vec2f(10, 20), size: d.vec2f(30, 40), color: d.vec4f(1, 0.5, 0.25, 1) },
    }),
  );
  expect([...output.position]).toEqual([17.5, -50, 0]);
  expect([...output.quadUv]).toEqual([0.25, 0.75]);
  const fragment = glyphExampleFragment(
    TypeGpuGlyphExampleFragmentInput({ color: d.vec4f(1, 0.5, 0.25, 1), quadUv: d.vec2f(0.25, 0.75) }),
  );
  expect([...fragment]).toEqual([1, 0.5, 0.25, 0]);
  const corner = glyphExampleFragment(
    TypeGpuGlyphExampleFragmentInput({ color: d.vec4f(1, 0.5, 0.25, 1), quadUv: d.vec2f(0, 0) }),
  );
  expect([...corner]).toEqual([1, 0.5, 0.25, 1]);
});
