---
type: Log Entry
title: 'Three root keeps publishing after an abandoned render'
generated:
  by: process:docs-new
  at: '2026-12-02T01:32:09Z'
---

A Three root tells the outermost render of its Scene from a shadow, reflection or pass render nested in it by counting
`Scene.onBeforeRender`/`onAfterRender` pairs ([render-time failures decision](../planning/decisions/render-time-errors-throw.md)).
Three r185/r186 call `onAfterRender` last and outside any `finally`, so a render that throws after `onBeforeRender` left
the count above zero for good: every later traversal was read as nested, edited text stayed `pending`, and failures were
never thrown. The R3F test renderer's `advanceFrames` does this twice per call, because its `WebGPURenderer.render` has
no device.

The first counted `onBeforeRender` of a task now queues a microtask that returns the count to zero. A render is a
synchronous call and a microtask cannot run inside one, so the reset never ends a nesting in progress and no count
outlives the task that raised it. Renders made later in the same synchronous run as an abandoned one are still read as
nested until that run returns. `tests/integration/frame-layout-phase.test.mjs` covers four abandoned sequences and
`react-adapter-behavior.test.mjs` the test-renderer one. See [the package concept](../packages/glyph.md).
