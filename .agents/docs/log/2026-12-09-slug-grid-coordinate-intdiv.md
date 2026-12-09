---
type: Log Entry
title: 'Slug texel addressing divides as integers in the TypeGPU shaders'
generated:
  by: process:docs-new
  at: '2026-12-09T11:33:31Z'
---

`gridCoordinate` in
[packages/glyph/src/shaders/typegpu/slug/slug-texture.ts](../../../packages/glyph/src/shaders/typegpu/slug/slug-texture.ts),
which turns a Slug header or band-curve index into a texel coordinate for the [TypeGPU, Three/TypeGPU and PixiJS 3D
renderers](../packages/glyph.md), divided two `u32` values with `/`. TypeGPU resolves that as a float division
truncated back to an integer, `i32(f32(index) / f32(width))`, not as the unsigned division the comment promised. It is
exact while the index is below 2^24, which every page reaches today, so nothing rendered differently. It now calls
`std.intdiv`, which emits `index / width` on `u32` in WGSL and `uint` in GLSL, as the TSL graph's `uint` division
already did.

Checked: `pnpm --filter @pmndrs/glyph check` exits 0 with the regenerated `src/pixi3d/generated/shaders.ts`;
`benchmark:pixi3d-parity` (WebGPU and WebGL2) and `benchmark:typegpu-parity` print the same tables as `main` apart
from GPU time, and every saved image is byte-identical to `main`'s (96 and 52). The TypeGPU scenes compile different
WGSL (`--shader-hash` digest changed), as intended. The Three/TypeGPU Slug path was not rendered.
