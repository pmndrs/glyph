---
type: Log Entry
title: 'Errors of a first mount and of a nested Scene reach the application'
generated:
  by: process:docs-new
  at: '2026-12-22T23:13:51Z'
---

A `Text`, `TextGroup`, `Shape` or `Svg` whose first props were invalid threw while the framework constructed its object.
React attributes that error to a component above a boundary that mounts in the same commit, so `GlyphErrorBoundary` never
saw it and the canvas unmounted; TresJS lost it as an unhandled rejection. The components now run the constructor's own
validation while they render, so the error reaches the boundary or an `onErrorCaptured` inside the canvas once.

A failure found while rendering a Scene nested in the rendered one, where React Three Fiber's `createPortal` puts its
children, was never thrown or reported: Three calls the hooks of the outer Scene only. It is now reported as an uncaught
error when the task that rendered it ends.

An `Svg` with a path too dense to draw released none of the outlines encoded before it, and now does. The Vue `Text`, `TextGroup` and a refused `Shape` threw an invalid value again on every render; each now throws once per
value. A Vue `Svg` whose
next source is invalid keeps its drawing. The [Vue guide](../guides/vue.md) and [package page](../packages/glyph.md)
describe the adapters.

In React Three Fiber, a text hidden by a Suspense boundary could not be shown again: `/react` held the default root and a
provider's `fontFaces` in layout effects, which React ends when it hides a tree. It holds them in passive effects now, as
`/pixi3d/react` does.
