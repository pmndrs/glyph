---
type: Log Entry
title: 'Feature tours for PixiJS 3D and TypeGPU'
generated:
  by: process:docs-new
  at: '2026-12-12T21:41:50Z'
---

Two example applications exercise more than a hello world: a twelve-panel
[PixiJS 3D feature tour](../packages/pixi3d-feature-tour.md) and a ten-panel
[TypeGPU feature tour](../packages/typegpu-feature-tour.md). Before them the TypeGPU integration had one 149-line
example and the PixiJS 3D integration had none; richer features were drawn only by the benchmark parity pages.

Both tours draw the panels of one renderer-neutral package,
[feature-tour-shared](../packages/feature-tour-shared.md), and pass the one `verifyTour` it exports: raster formats,
justification and alignment, columns, overflow, paint effects, Arabic and Devanagari, a caret and selection editor,
per-frame reflow, moving labels and a per-glyph shader. The PixiJS 3D tour adds rich spans with decorations, a drop cap
and a flow region, and runs on WebGPU and WebGL2. The workflows are `pixi3d:tour:dev`, `pixi3d:tour:live-check`,
`typegpu:tour:dev` and `typegpu:tour:live-check`; the live checks run with each app's `test`.

Eleven deliberate breakages of the TypeGPU tour (clip made visible, justify made start, one column, no outline, 80%
opacity, text drawn 3 px right or down, a flat wave, frozen labels, no caret, a frozen reflow) each failed the check
at the text they broke.

Writing the tours showed three things about the integrations. `@pmndrs/glyph/typegpu` takes plain strings: no spans,
decorations or flow regions, so a drop cap, whose size comes from a span, is body size there. `span(font)` takes a
`Font`, and an application that loads fonts with `glyph.fontFace()` holds a `FontFace`, so the tours do not change
typeface inside a paragraph. On WebGL2 the first PixiJS 3D frame after a renderer resize differed from the second by
1/255 in one channel of one pixel where a Slug label overlaps an MSDF one; the probe draws one frame after its resize.
