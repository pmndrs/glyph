---
type: Log Entry
title: 'PixiJS 3D 0.2.1: one mesh per font, restored devices and the shims that remain'
generated:
  by: process:docs-new
  at: '2026-12-22T01:08:50Z'
---

The workspace now develops on `@pixi/3d` 0.2.1 with `pixi.js` 8.24.0. The [glyph package](../packages/glyph.md) peer
stays `>=0.2.0 <0.3`: the full `benchmark:pixi3d-parity` run, its context-loss check included, gives the same table on
0.2.0 as on 0.2.1. 0.2.1's one fix restores environment, mip-chain and compute GPU objects after a reset; Glyph's
buffers and textures keep their data on the CPU and PixiJS uploads them again on either version.

Each workaround left from the 0.1 beta was either removed or kept for a measured reason:

- **Removed `leveledBit`.** `ShaderBit.level` is typed in 0.2, so each bit declares `level` inline and
  `src/pixi3d/internal/bit-level.ts` is gone.
- **Removed the culling check's discarded first frame and the lighting check's warning.** The first frame after a scene
  is mounted equals the unculled frame in every pixel on both backends. The lighting check bounds its light's shadow
  to the page; before, its 1664 × 1200 slab made PixiJS 3D warn that the fitted box spanned about 2,051 units, 2 per
  texel of a 1024 map. Texts are not counted in that box, since they cast no shadow.
- **Kept the vertex attribute `stride`.** Geometry3D counts vertices from the first stride it finds and does not
  derive one from the format; without it `vertexCount` is 0.
- **Kept `glyphPixelRatio`.** A material gets only `camera.uFrameSize`, in logical pixels. Two renderers of different
  resolutions now each snap on their own grid (0 pixels over Three). A `View3D` of another resolution, a render texture
  of another resolution, and a renderer created before the entry was imported still snap on the wrong grid; the
  package concept gives the measured pixel counts.
- **Kept the feature tour's settling frame.** Without it the WebGL2 run of `pixi3d:tour:live-check` failed twice in
  two runs with two frames of one time differing.

A Bitmap or MSDF font's atlas pages are now the layers of one `texture_2d_array<f32>`, so a span draws one mesh per
font rather than one per page. On the parity page msdf-labels goes from 600 meshes to 200, msdf-effects from 60 to 10,
bitmap-sizes from 16 to 10, and every scene stays within its budget on WebGPU and WebGL2. msdf-effects' 13 pixels over
the tolerance drop to 0, because overlapping outlines and shadows from different pages now layer in text order. Other
MSDF frames change by at most 1/255 where fringes from two pages overlap. The PixiJS 3D entry grows by 47 gzip bytes
over the 0.2.0 port, the inline levels included.

[Benchmarks](../packages/benchmarks.md) `benchmark:pixi3d-parity` gains two checks: `applications` (a second
`Application` created before and after the page's, then destroyed) and `context` (a lost WebGL2 context or WebGPU
device, then the first frame after restore). Both pass with 0 differing pixels for every format, plain and decorated.
The applications check found a PixiJS 3D bug: once an Application that drew a material is destroyed, another
Application drawing the same material fails its next render. Glyph texts of one handle share materials; the
[follow-up](2026-12-22-pixi3d-shared-handle-applications.md) renews them when a renderer is destroyed.
