import assert from 'node:assert/strict';
import test from 'node:test';

import {
  bitmapGlsl,
  bitmapWgsl,
  createGlyphSlugBit,
  createGlyphSlugBits,
  glyphBitmapBit,
  glyphMsdfBit,
  msdfFragmentGlsl,
  msdfGlsl,
  msdfWgsl,
  slugFragmentGlsl,
  slugGlsl,
  slugWgsl,
} from '@pmndrs/glyph/pixi3d';

import { shapeFragmentGlsl, shapeGlsl, shapeWgsl } from '../../dist/pixi3d/generated/shape-shaders.js';
import { readJavaScriptModuleClosure } from '../support/javascript-module-closure.mjs';

test('generated Bitmap helpers cover both Pixi3D backends', () => {
  assert.match(bitmapWgsl, /fn glyphBitmapQuadPosition\(/);
  assert.match(bitmapWgsl, /fn glyphBitmapAtlasUv\(/);
  assert.match(bitmapWgsl, /fn glyphBitmapPaintCoverageOpacity\(/);
  assert.match(bitmapGlsl, /vec3 glyphBitmapQuadPosition\(/);
  assert.match(bitmapGlsl, /vec2 glyphBitmapAtlasUv\(/);
  assert.match(bitmapGlsl, /vec2 glyphBitmapPaintCoverageOpacity\(/);
  assert.equal(glyphBitmapBit.gpu?.header, bitmapWgsl);
  assert.equal(glyphBitmapBit.gl?.header, bitmapGlsl);
});

test('generated MTSDF helpers cover both Pixi3D backends', () => {
  assert.match(msdfWgsl, /fn glyphMsdfPosition\(/);
  assert.match(msdfWgsl, /fn glyphMsdfClampedCoordinates\(/);
  assert.match(msdfWgsl, /fn glyphMsdfRender\(/);
  assert.match(msdfGlsl, /vec3 glyphMsdfPosition\(/);
  assert.match(msdfFragmentGlsl, /vec4 glyphMsdfClampedCoordinates\(/);
  assert.match(msdfFragmentGlsl, /vec4 glyphMsdfRender\(/);
  assert.equal(glyphMsdfBit.gpu?.header, msdfWgsl);
  assert.equal(glyphMsdfBit.gl?.header, msdfGlsl);
  assert.equal(glyphMsdfBit.gl?.fragment?.header, msdfFragmentGlsl);
});

test('GLSL shared by both stages takes no derivatives and defines nothing the fragment header redefines', () => {
  const names = (source) =>
    [...source.matchAll(/^(?:struct\s+(\w+)|[\w<>]+\s+(\w+)\s*\()/gmu)].map((m) => m[1] ?? m[2]);
  for (const [shared, fragment] of [
    [msdfGlsl, msdfFragmentGlsl],
    [slugGlsl, slugFragmentGlsl],
    [shapeGlsl, shapeFragmentGlsl],
  ]) {
    // GLSL ES 3.0 rejects a derivative anywhere in a vertex shader, and PixiJS 3D puts `gl.header` in both stages.
    assert.doesNotMatch(shared, /\b(?:dFdx|dFdy|fwidth)\(/);
    const all = [...names(shared), ...names(fragment)];
    assert.equal(new Set(all).size, all.length);
  }
});

test('the Slug bit publishes stable coverageAt helpers for composed material bits', () => {
  const bit = createTestSlugBit();
  assert.match(bit.gpu?.header ?? '', /fn glyphSlugCoverageAt\(/);
  assert.match(bit.gl?.fragment?.header ?? '', /float glyphSlugCoverageAt\(/);
  assert.match(bit.gpu?.fragment?.material ?? '', /glyphSlugCoverageAt\(/);
  assert.match(bit.gl?.fragment?.material ?? '', /glyphSlugCoverageAt\(/);
});

test('split Slug bits evaluate a material-warped coordinate exactly once', () => {
  const { setup, coverage } = createTestSlugBits();
  assert.match(setup.gpu?.fragment?.material ?? '', /var glyphSlugCoordinate/);
  assert.doesNotMatch(setup.gpu?.fragment?.material ?? '', /glyphSlugCoverageAt\(/);
  assert.match(coverage.gpu?.fragment?.material ?? '', /glyphSlugCoverageAt\(\s*glyphSlugCoordinate/);
  assert.equal((coverage.gpu?.fragment?.material ?? '').match(/glyphSlugCoverageAt\(/gu)?.length, 1);
  assert.match(setup.gl?.fragment?.material ?? '', /vec2 glyphSlugCoordinate/);
  assert.doesNotMatch(setup.gl?.fragment?.material ?? '', /glyphSlugCoverageAt\(/);
  assert.match(coverage.gl?.fragment?.material ?? '', /glyphSlugCoverageAt\(\s*glyphSlugCoordinate/);
  assert.equal((coverage.gl?.fragment?.material ?? '').match(/glyphSlugCoverageAt\(/gu)?.length, 1);
});

test('generated Slug helpers rebuild their u32 words from the samplers PixiJS 3D defines', () => {
  for (const source of [slugWgsl, slugFragmentGlsl]) {
    assert.match(source, /sampleGlyphSlugHeadersDirect\(uv\)/);
    assert.match(source, /sampleGlyphSlugBandCurvesDirect\(uv\)/);
    assert.match(source, /\/ GLYPH_SLUG_HEADER_SIZE\)/);
    assert.match(source, /\/ GLYPH_SLUG_BAND_CURVE_SIZE\)/);
    assert.match(source, /GLYPH_SLUG_HEADER_WIDTH/);
    assert.match(source, /\(\(\(bytes\.x \| \(bytes\.y << 8u\)\) \| \(bytes\.z << 16u\)\) \| \(bytes\.w << 24u\)\)/);
    // Half floats are decoded arithmetically on both backends; WebGL2 has no unpack2x16float spelling.
    assert.doesNotMatch(source, /(?<![A-Za-z_])unpack2x16float\(/);
  }
  assert.match(
    slugWgsl,
    /fn glyphSlugRender\(starts: vec4u, counts: vec2u, bandTransform: vec4f, renderCoordinate: vec2f\) -> f32/,
  );
  assert.match(
    slugFragmentGlsl,
    /float glyphSlugRender\(uvec4 starts, uvec2 counts, vec4 bandTransform, vec2 renderCoordinate\)/,
  );
  const bit = createTestSlugBit();
  const wgslHeader = bit.gpu?.header ?? '';
  const glslHeader = bit.gl?.fragment?.header ?? '';
  assert.match(wgslHeader, /const GLYPH_SLUG_HEADER_WIDTH: u32 = 8u;/);
  assert.match(wgslHeader, /const GLYPH_SLUG_HEADER_SIZE: vec2<f32> = vec2<f32>\(8\.0, 4\.0\);/);
  assert.match(wgslHeader, /const GLYPH_SLUG_BAND_CURVE_SIZE: vec2<f32> = vec2<f32>\(3072\.0, 1\.0\);/);
  assert.match(glslHeader, /const uint GLYPH_SLUG_HEADER_WIDTH = 8u;/);
  assert.match(glslHeader, /const vec2 GLYPH_SLUG_HEADER_SIZE = vec2\(8\.0, 4\.0\);/);
  assert.match(glslHeader, /const vec2 GLYPH_SLUG_BAND_CURVE_SIZE = vec2\(3072\.0, 1\.0\);/);
  // PixiJS 3D emits the header before its texture getters, so GLSL declares them first.
  assert.match(glslHeader, /^vec4 sampleGlyphSlugHeadersDirect\(vec2 uv\);$/m);
  assert.match(glslHeader, /^vec4 sampleGlyphSlugBandCurvesDirect\(vec2 uv\);$/m);
});

test('no generated shader defines a PixiJS 3D texture sampler', async () => {
  // The generator resolves stand-ins for `sample<Texture>Direct` first and discards them, so the generated source calls
  // PixiJS 3D's samplers by name. A definition here would collide with PixiJS 3D's own, and in GLSL it would be WGSL.
  const generated = await import(new URL('../../dist/pixi3d/generated/shaders.js', import.meta.url).href);
  const { setup } = createTestSlugBits();
  const sources = [
    ...Object.entries(generated),
    ...Object.entries({ shapeWgsl, shapeGlsl, shapeFragmentGlsl }),
    ['Slug WGSL header', setup.gpu?.header],
    ['Slug GLSL header', setup.gl?.fragment?.header],
  ];
  assert.ok(sources.length > 2);
  for (const [name, source] of sources) {
    assert.equal(typeof source, 'string', name);
    assert.doesNotMatch(source, /\bfn\s+sample\w*Direct\s*\(/u, name);
    assert.doesNotMatch(source, /\bsample\w*Direct\s*\([^)]*\)\s*(?:->\s*\w+\s*)?\{/u, name);
  }
});

function createTestSlugBit() {
  return createGlyphSlugBit(testSlugPage());
}

function createTestSlugBits() {
  return createGlyphSlugBits(testSlugPage());
}

function testSlugPage() {
  return {
    headerSize: [8, 4],
    bandCurveSize: [3072, 1],
  };
}

test('the shipped entry has no TypeGPU runtime import', async () => {
  const shipped = await readJavaScriptModuleClosure([new URL('../../dist/pixi3d.js', import.meta.url)]);
  for (const specifier of shipped.staticImports) {
    assert.doesNotMatch(specifier, /^(?:typegpu|@typegpu\/)/);
  }
  assert.ok(
    shipped.paths.every((path) => !path.includes('/dist/shaders/')),
    'the PixiJS 3D entry ships resolved shader strings, not the TypeGPU shader library',
  );
  assert.doesNotMatch(shipped.source, /__TYPEGPU_META__|use gpu/);
});
