---
type: Log Entry
title: 'Raise the typegpu peer floor to 0.12.10'
generated:
  by: process:docs-new
  at: '2026-12-11T17:28:16Z'
---

The README and the renderer integration guide call `root.createCommandEncoder()` since the TypeGPU 0.12.12 documentation
pass, but that call is stable only from `typegpu` 0.12.10 and the peer range started at 0.12.5.

The optional `typegpu` range is now `>=0.12.10 <0.13` and `@typegpu/gl` `>=0.12.9 <0.13`, in `@pmndrs/glyph` and (for
`typegpu`) the example raster package. Each `@typegpu/gl` release requires one exact `typegpu` version, and 0.12.9 is the
one that requires 0.12.10, so the two floors move together; `@typegpu/three` stays at 0.12.1. The floors are stated in
[the Glyph package concept](../packages/glyph.md), the changelog, the 0.2 migration guide and the release notes. The
installed-package benchmark consumer installs the workspace's `typegpu` 0.12.12 in place of 0.12.5.

`glyph:peer-check` passes on the new floors (`typegpu` 0.12.10, `@typegpu/gl` 0.12.9, `@typegpu/three` 0.12.1): 236
tests, with the type checks of the Slug shaders and the example package. It passed on the old floors before this change
as well, so no shipped shader needed the higher floor; the documented frame code did.
