---
type: Log Entry
title: 'PixiJS 3D with React hello world'
generated:
  by: process:docs-new
  at: '2026-12-22T06:15:19Z'
---

Added [`apps/pixi3d-react-hello-world`](../packages/pixi3d-react-hello-world.md), and the root README's section on PixiJS
3D with React now starts from a whole `<Application>`.

The entry had no example, and the README showed `GlyphProvider` and `Text` without the scene they need. On a throwaway
page in Chromium, `@pixi/react` logged an error without `extend({ View3D })` and a warning without `<pixiView3D>`, while
leaving out a light or a camera position drew no visible text and logged nothing. The README and the example state all
four. The example wraps its
scene in the entry's [`GlyphErrorBoundary`](2026-12-22-pixi3d-react-error-boundary.md). No package source
changed.

Checked: `pixi3d:react-hello:live-check` passes on WebGPU and WebGL2 for Bitmap, MSDF and Slug, from a cold Vite cache
too; on a temporary page that failed the first shaper request, or the first font request, the page's Retry button drew
the text on both backends; the app's type, lint, format, bake and build checks pass; the README sample draws its text on WebGL2.
