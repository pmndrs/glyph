---
type: Decision
title: 'Render-time failures are reported, not thrown'
description: 'A failure Glyph finds while rendering is reported once as an uncaught error by every integration; no render or draw throws it.'
decision_status: Accepted
decided: '2026-12-22'
generated:
  by: process:docs-new
  at: '2026-12-22T21:30:24Z'
---

# Render-time failures are reported, not thrown

## Decision

No render or draw throws a failure Glyph found while rendering. Every integration reports it once with `reportError`
(the window's `error` event), and drawing goes on. This replaces the "Where" of
[render-time-errors-throw.md](render-time-errors-throw.md); the rest of that decision stands: no `onError`, no
per-text error reads, once per failure, and a message that quotes the text.

- **Three, R3F, Vue.** Reported by the root Scene's outermost `onAfterRender`, after the frame was drawn.
- **TypeGPU.** Reported by the root's next `draw()`, after it recorded the siblings.
- **PixiJS 3D.** Reported by the automatic publication, as before.
- **Shapes.** A `defineShapeMaterial` factory that throws is reported once, and the shapes that use it draw nothing.
- **A call throws.** An explicit `glyph.shape()` or `glyph.prepare()`, a setter and a read still throw to their caller.
- **No `reportError`.** Where the host has none (Node), the failure is thrown from a microtask, which is as uncaught.

## Why

- The engine restarts itself after a trap and the next frame redraws every text, but the throw ended the loop that
  would have drawn it. With the engine trapped during a frame in Chrome, Firefox and WebKit, React Three Fiber 10
  alpha.6 unmounted the canvas and TresJS 5.12 scheduled no further frame. PixiJS 3D, which reported, kept drawing.
- One refused paragraph or one exception from an `onLayout` did the same to the whole canvas.
- A frame loop is seldom written by the application, so "catch it around `renderer.render()`" had no place to go in
  R3F, and needed a replaced render function in TresJS.
- The browser treats an exception from an event listener the same way: reported, and the dispatch goes on.

## Consequences

- An application that wrapped `renderer.render()` or `draw()` in `try` for these failures listens to the window's
  `error` event instead. Error reporters already do.
- `GlyphErrorBoundary` and `onErrorCaptured` never received these failures and still do not.
- A Scene conflict (one root in two Scenes) still throws from the traversal that meets it.
- Tests render through `tests/support/three-render.mjs`, which throws what a render reported, so an unexpected failure
  still fails a test.
