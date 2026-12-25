---
type: Log Entry
title: 'An MSDF outline past the baked range no longer fills the glyph quad'
generated:
  by: process:docs-new
  at: '2026-12-25T02:27:28Z'
---

An MSDF outline whose width passed the reach of the baked distance field minus half a screen pixel covered the whole
glyph quad, at half strength at exactly `size/16` with the default bake. The stored distance saturates there, so the
coverage formula stayed above zero however far a fragment was from the glyph. Outline coverage is now also bounded by a
ramp that is zero at the saturated distance, in the shared TypeGPU math (and so the generated PixiJS 3D shaders) and in
the TSL shader. The [package concept](../packages/glyph.md) states the rule. Parity scenes `msdf-outline-limit` and
`msdf-outline-limit-filtered` hold the renderers to each other at and past the limit.

The saved TypeGPU captures `fx`, `fx-outline`, `fx-both`, `fx-persp` and `devanagari` recorded the filled quads. The
proof accepts the new output because it matches Three; the captures were not retaken.
