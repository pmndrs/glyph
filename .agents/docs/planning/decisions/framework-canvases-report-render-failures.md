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
- **React and Vue report.** Once a Glyph component has mounted a root in a React Three Fiber or Tres canvas, a render of
  that canvas's Scene reports the failure once with `reportError` (the window's `error` event), and drawing goes on. The
  adapters mark the Scene (`frameworkScenes`) where they already join a root to it, and a nested Scene a Text mounts in,
  which `useFrame` may render by itself. The mark covers every root in that
  Scene, and stays: a root whose texts a Suspense boundary hides, or which has no text left, still takes part in the
  canvas's renders.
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
- Three calls the hooks of the Scene it renders and of none nested in it, so a root counts the renders of its own Scene
  and of every Scene that one is nested in. Whichever is rendered throws, or reports in a React or Vue canvas.
- The roots that count one Scene share a single pair of hooks on it, removed with the last of them, so roots that come
  and go in any order leave nothing behind. An application that assigns `scene.onAfterRender` after Glyph hooked that
  Scene removes Glyph's hook, and must call the one it replaces to keep hearing of failures.
- A canvas in which no Glyph component ever mounted a root, only an imperative Three `Text` as a `<primitive>`, is
  unmarked, and its renders throw.
- When the engine runs out of memory for two roots at once, which render finds the failure alternates, so it may be
  thrown or reported again every other frame.
- A Scene conflict (one root in two Scenes) still throws from the traversal that meets it.
