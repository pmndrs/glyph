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
children, was never thrown or reported: Three calls the hooks of the outer Scene only. It now leaves the render
as any other failure does: a root counts the renders of every Scene its own is nested in, so plain Three throws and a
React or Vue canvas reports. The roots that count a Scene share one pair of hooks on it. Each used to add its own, and one
added over another stayed for the life of the Scene when roots left in any other order than last in, first out.

An `Svg` with a path too dense to draw released none of the outlines encoded before it, and now does.

The Vue `Text`, `TextGroup` and a refused `Shape` threw an invalid value again on every render; each now throws once per
value: `TextGroup` and `Shape` take their props in a `watch`, as `Svg` does, and `Text`, whose content only a render can
read, compares what it refused. A Vue `Svg` whose next source is invalid keeps its drawing, and an update refused
because the engine had stopped is applied by the next render after `glyph.init()`. The [Vue guide](../guides/vue.md) and
[package page](../packages/glyph.md) describe the adapters.

In React Three Fiber, a text hidden by a Suspense boundary could not be shown again, and neither could a `GlyphProvider` with
`fontFaces` inside an `Activity`: `/react` held the default root and the faces in layout effects, which React ends when it
hides a tree. An `Activity` also replaced a text on the default root or with a hook's font on every show, and a tree removed
while hidden leaked its hook fonts. `/react` now holds all of these and a text's own font leases in an insertion effect, which lasts until the component
unmounts under Fiber 9.7.0 and 10.0.0-alpha.6. `/pixi3d/react` holds in layout and passive effects.

React can hold a finished render back for up to 300 ms when it has just shown a Suspense fallback. A canvas waiting that way
lost a provider's or hook's font when the last text using it left another canvas. A mounting component now keeps the font
from its render on. If React abandons that render, the font stays until its next user leaves; `useFont.clear`
releases a hook's, and collecting the table a provider's.

A PixiJS `Text` whose fonts loaded while React waited to replay its render skipped a `use` the first pass had made. React
then reported an error it had recovered from, and a text that names two fonts was built before the second had loaded and
failed. `Text` now replays the same loads.
