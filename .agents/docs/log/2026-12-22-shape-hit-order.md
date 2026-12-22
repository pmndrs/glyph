---
type: Log Entry
title: 'The top shape is hit first'
generated:
  by: process:docs-new
  at: '2026-12-22T17:37:36Z'
---

Where shapes of a `ShapeGroup` or `Svg` overlap in one plane, a ray now reports the one painted last first; it used to
report the bottom one. Hits are sorted by distance alone, and React Three Fiber and TresJS cast at each object by itself,
so the order is carried in the distance: 1e-10 of it for each shape painted before. See
[vector shapes](../packages/glyph.md#vector-shapes).

Checked with mouse clicks in Chrome through both frameworks: an icon on a background gets the click, a hole in it passes
the click on.
