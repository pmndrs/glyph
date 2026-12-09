---
type: Log Entry
title: 'PixiJS 3D Slug texel loaders are written in TypeGPU'
generated:
  by: process:docs-new
  at: '2026-12-09T11:45:19Z'
---

The [PixiJS 3D renderer](../packages/glyph.md)'s Slug bit rebuilds each u32 word from the four bytes of a
float-sampled `rgba8unorm` texel. Those loaders were hand-written twice, in WGSL and GLSL, in
[packages/glyph/src/pixi3d/slug-bit.ts](../../../packages/glyph/src/pixi3d/slug-bit.ts), and the generated shader
reached them through raw snippets that named its wrapper's parameter, `glyphSlugLoadHeader(_coords)`. `@typegpu/gl`
renames a parameter whose name GLSL reserves but not the snippet text, so that call would break silently.

The loaders are now `'use gpu'` functions in
[packages/glyph/scripts/support/pixi3d-slug-shader-source.js](../../../packages/glyph/scripts/support/pixi3d-slug-shader-source.js),
bound to `slugHeaderTexelSlot` and `slugBandCurveTexelSlot` directly. They call PixiJS 3D's
`sampleGlyphSlugHeadersDirect` and `sampleGlyphSlugBandCurvesDirect`, which `@pixi/3d` defines for each name in a
bit's `textures`. The generator declares stand-ins with those names and resolves them first in each namespace,
discarding that output, so the generated source calls the samplers by their exact names and never defines them; the
stand-in body is WGSL even in GLSL output. TypeGPU does not formally guarantee this, so
`tests/package/pixi3d-generated-shaders.test.mjs` fails if any generated string or bit header defines a
`sample…Direct` function; with the reservation removed it does. Per-page sizes reach the shader as raw code snippets,
`GLYPH_SLUG_HEADER_SIZE` and `GLYPH_SLUG_BAND_CURVE_SIZE`, which the bit declares next to `GLYPH_SLUG_HEADER_WIDTH`;
GLSL still declares the two samplers ahead of use, since PixiJS 3D emits the header before its texture getters. The
band-curve stride comes from `SLUG_BAND_CURVE_TEXELS` in the built package, so the generator's `--check` catches a
change to it.

`slug-bit.ts` no longer imports a value from `internal/resource.ts`, so the bundled `/pixi3d` graph resolves
`@pixi/3d` before `pixi.js`. The packed-package test now accepts either peer in the error a consumer without them gets.

Checked: `pnpm --filter @pmndrs/glyph check` exits 0; the 47 `tests/package/pixi3d-*.test.mjs` pass;
`benchmark:pixi3d-parity` on WebGPU and WebGL2 prints the same table as `main` with byte-identical images for all 32
scenes and no shader error.
