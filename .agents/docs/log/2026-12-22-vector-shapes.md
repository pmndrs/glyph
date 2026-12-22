---
type: Log Entry
title: 'Vector shapes and SVG drawings'
generated:
  by: process:docs-new
  at: '2026-12-22T04:09:58Z'
---

- Glyph draws vector paths and SVG documents through optional entry points
  ([decision](../planning/decisions/shapes-as-optional-entries.md), [glyph](../packages/glyph.md#vector-shapes)).
- `slugRender` takes a page's packing and precomputed pixel size as options, so fills reuse it inside a condition. Text
  pages pass neither and compile as before.

Checked by `benchmark:shapes` on WebGPU and WebGL2 with 600 random drawings against Canvas 2D: 593 agree. In three of the
others Canvas leaves holes in its own strokes, one turn lies on the miter limit, and in three edges cross inside a pixel.
