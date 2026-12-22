---
type: Log Entry
title: 'Vector shapes in TypeGPU and PixiJS 3D'
generated:
  by: process:docs-new
  at: '2026-12-22T04:55:59Z'
---

- `/three/typegpu/shape`, `/typegpu/shape` and `/pixi3d/shape` draw the shapes `/three/shape` does, from one TypeGPU
  shader ([glyph](../packages/glyph.md#vector-shapes)). PixiJS 3D ships its resolved WGSL and GLSL.
- The TypeGPU Slug functions take a page's packing and pixel size as options, as the TSL ones do. The generated text
  shaders did not change.
- A PixiJS 3D drawing is one mesh because that renderer does not keep the order of blended meshes at equal distance.

Checked by `benchmark:shapes` with 111 pictures per backend at the TSL thresholds: Three with either shader and
PixiJS 3D on WebGPU and WebGL2, plain TypeGPU on WebGPU. Every picture passes and none is further from its reference than
TSL's furthest.
