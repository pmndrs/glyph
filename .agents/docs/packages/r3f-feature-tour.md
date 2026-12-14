---
type: Workspace Package
title: '@pmndrs/glyph-r3f-feature-tour'
description: Twelve-panel feature tour of the React adapter in React Three Fiber, verified on WebGPU and WebGL2.
resource: ../../../apps/r3f-feature-tour
workspace_package: '@pmndrs/glyph-r3f-feature-tour'
documentation_type: reference
tags: [package, example, react, r3f, three, webgpu, webgl2, vite]
sources:
  - id: manifest
    resource: ../../../apps/r3f-feature-tour/package.json
    title: Application manifest
  - id: app
    resource: ../../../apps/r3f-feature-tour/src/main.tsx
    title: Canvas, page handle and per-glyph handle
  - id: tour
    resource: ../../../apps/r3f-feature-tour/src/tour.tsx
    title: Every panel as Text elements, the editor state and the marks
  - id: probe
    resource: ../../../apps/r3f-feature-tour/scripts/live-check.probe.ts
    title: Mounted-tour capture feeding the shared checks
  - id: shared
    resource: ../../../apps/r3f-feature-tour/../feature-tour-shared/src/three.ts
    title: Display-referred page output and the wave material
generated:
  by: process:package-concept
  at: '2026-12-14T12:00:00Z'
---

# Package reference: `@pmndrs/glyph-r3f-feature-tour`

The app draws all twelve panels of `@pmndrs/glyph-feature-tour-shared` through `@pmndrs/glyph/react` in one R3F
`Canvas` with an orthographic camera of one world unit per layout pixel. Every text is a `<Text>` element built from a
shared `TextSpec`: fonts come from `useBitmap`, `useMsdf` and `useSlug` under Suspense, the 48 moving labels are
children of one `<TextGroup>`, rich runs are nested `<Text style>` children, and the flow panel passes `flow`. All
animation renders from one `seconds` state that `useFrame` advances.

The editing field's string is React state. The shared editor queries the mounted `Text` and its `replace` commits the
new string with `flushSync`, because the adapter re-applies its props on every commit and would overwrite an
imperative `replace()`. The caret and selection are planes placed in `useFrame`, after the commit, from the text's own
rectangles. Texts enter the shared registry through ref callbacks, and the tour is published to the probe once
`textCount(layout)` of them are mounted.

The page is display-referred: the renderer takes `PAGE_OUTPUT` (no output colour transform, no tone mapping) and the
page handle is `defineThreeConfig({ material: pageTextMaterial })`. With Three's default sRGB output only
`effects/opacity` fails (red 162 against a display-space blend of 111), because Three blends in linear light. The
per-glyph panel is mounted under a second `GlyphProvider` whose handle sets `glyphInfo: true`.

`r3f:tour:dev` serves it; `?backend=webgl` passes `forceWebGL`. `r3f:tour:live-check` builds it and runs
`verifyMountedTour` once per backend: the probe requires the backend it asked for, sets the frame loop to `never`, the
DPR to 1 and the size to the layout, and each capture commits a time with `flushSync` and calls `advance` once.
