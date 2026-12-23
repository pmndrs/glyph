---
type: Log Entry
title: 'One React core for /react and /pixi3d/react'
generated:
  by: process:docs-new
  at: '2026-12-22T22:36:45Z'
---

`/react` and `/pixi3d/react` each had their own font hooks, provider FontFaces, boundaries and retain counting, and the
copies had drifted. They now share `src/internal/react/`, which imports neither a renderer nor a React binding, so
`/pixi3d/react` still pulls in no Three module. No public name changed.

A React application that imports `Text` downloads 978 gzip bytes less, and one that imports only `useFont` 2,757 less.
The whole `/pixi3d/react` entry grew by 83. The [package page](../packages/glyph.md) names the modules.
