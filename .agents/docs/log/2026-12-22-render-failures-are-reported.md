---
type: Log Entry
title: 'Render-time failures are reported, not thrown'
generated:
  by: process:docs-new
  at: '2026-12-22T21:30:24Z'
---

A failure found while rendering is now reported once with `reportError` by Three, React, Vue and TypeGPU, as PixiJS 3D
already did, instead of being thrown from the render
([decision](../planning/decisions/render-failures-are-reported.md)). An engine that trapped during a frame restarted
itself, but the throw unmounted the React Three Fiber canvas and ended the TresJS loop, so nothing was drawn again.
`RenderFailures.report()` and `reportUncaught()` in `src/render-failures.ts` are the one path for every integration. A
`defineShapeMaterial` factory that throws no longer throws from the Scene's traversal either. The
[package page](../packages/glyph.md), [failure inventory](../planning/failure-inventory.md) and
[Vue guide](../guides/vue.md) describe the new behaviour.
