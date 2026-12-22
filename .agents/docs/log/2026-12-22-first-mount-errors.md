---
type: Log Entry
title: 'An invalid prop on first mount reaches the error boundary'
generated:
  by: process:docs-new
  at: '2026-12-22T23:13:51Z'
---

A `Text`, `TextGroup`, `Shape` or `Svg` whose first props were invalid threw while the framework constructed its object.
React attributes that error to a component above a boundary that mounts in the same commit, so `GlyphErrorBoundary` never
saw it and the canvas unmounted; TresJS lost it as an unhandled rejection. The components now run the constructor's own
validation while they render, so the error reaches the boundary or an `onErrorCaptured` inside the canvas once.

An `Svg` with a path too dense to draw released none of the outlines encoded before it, and now does. A Vue `Svg` whose
next source is invalid keeps its drawing. The [Vue guide](../guides/vue.md) and [package page](../packages/glyph.md)
describe the adapters.
