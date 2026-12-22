---
type: Decision
title: 'A React or Vue canvas reports render-time failures'
description: 'While a React Three Fiber or Tres canvas holds a root, its renders report failures as uncaught errors; every other Three render and TypeGPU draw throws them.'
decision_status: Accepted
decided: '2026-12-22'
generated:
  by: process:docs-new
  at: '2026-12-22T21:30:24Z'
---

# A React or Vue canvas reports render-time failures

## Decision

Whoever owns the frame loop decides how a failure found while rendering leaves it.

- **Three and TypeGPU throw**, once, as [render-time-errors-throw.md](render-time-errors-throw.md) says. The
  application calls `renderer.render()` or `draw()` and can catch it; Three throws from a render itself.
- **React and Vue report.** While a React Three Fiber or Tres canvas has a mounted Text of a root, that root's renders
  report the failure once with `reportError` (the window's `error` event), and drawing goes on. The adapters count
  the canvases that hold a root (`ThreeRootHost.frameworkCanvases`) where they already join it to the canvas.
- **PixiJS 3D reports** its automatic publication, as before.
- **A shape material factory that throws is reported** in every Three scene, once, and its shapes draw nothing. It is
  called inside the Scene's traversal, where a throw leaves Three drawing into its internal output target.

Explicit `glyph.shape()` and `glyph.prepare()` calls, setters and reads throw to their caller everywhere.

## Why

- The framework makes the `renderer.render()` call, so the application has no place to catch. React Three Fiber 10
  alpha.6 catches the throw in its render job and unmounts the canvas; TresJS 5.12 catches nothing and schedules no
  further frame. The engine restarts itself after a trap, but nothing was left to draw the recovered text. Observed in
  Chrome, Firefox and WebKit.
- Three's own loop survives: `setAnimationLoop` requests the next frame before it runs the callback.
- Catching in the adapters would mean wrapping the application's renderer or replacing the framework's render step. That
  would swallow errors that are not Glyph's and conflict with custom render pipelines.

## Consequences

- `GlyphErrorBoundary` and `onErrorCaptured` do not receive these failures, as before.
- A Scene conflict (one root in two Scenes) still throws from the traversal that meets it.
