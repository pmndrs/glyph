---
type: Log Entry
title: 'A React or Vue canvas reports render-time failures'
generated:
  by: process:docs-new
  at: '2026-12-22T21:30:24Z'
---

A render of a root that a React Three Fiber or Tres canvas holds now reports a failure once with `reportError` instead of
throwing it into the framework's loop
([decision](../planning/decisions/framework-canvases-report-render-failures.md)). An engine that trapped during a frame
restarted itself, but the throw unmounted the React Three Fiber canvas and ended the TresJS loop. Plain Three and TypeGPU
throw as before. A `defineShapeMaterial` factory that throws is reported instead of leaving the Scene's traversal, and a
Vue Text mounted before `glyph.init()` succeeded joins its canvas when the root arrives. The
[package page](../packages/glyph.md) and [Vue guide](../guides/vue.md) describe the behaviour.
