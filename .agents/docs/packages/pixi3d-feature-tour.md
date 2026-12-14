---
type: Workspace Package
title: '@pmndrs/glyph-pixi3d-feature-tour'
description: Twelve-panel feature tour of the PixiJS 3D integration, verified on WebGPU and WebGL2.
resource: ../../../apps/pixi3d-feature-tour
workspace_package: '@pmndrs/glyph-pixi3d-feature-tour'
documentation_type: reference
tags: [package, example, pixi3d, webgpu, webgl2, vite]
sources:
  - id: manifest
    resource: ../../../apps/pixi3d-feature-tour/package.json
    title: Application manifest
  - id: app
    resource: ../../../apps/pixi3d-feature-tour/src/main.ts
    title: PixiJS application, two View3D scenes and every text
  - id: probe
    resource: ../../../apps/pixi3d-feature-tour/scripts/live-check.probe.ts
    title: Canvas capture feeding the shared checks
  - id: shared
    resource: ../../../apps/pixi3d-feature-tour/../feature-tour-shared/src/verify.ts
    title: Shared checks
generated:
  by: process:package-concept
  at: '2026-12-12T22:00:00Z'
---

# Package reference: `@pmndrs/glyph-pixi3d-feature-tour`

The app draws all twelve panels of `@pmndrs/glyph-feature-tour-shared` through `@pmndrs/glyph/pixi3d`. An orthographic
`View3D` with `background: null` covers the page with one world unit per layout pixel; 2D `Graphics` below it draw the
panel backgrounds, the selection and the caret. The moving labels are nodes of a second `View3D` with a perspective
camera placed over their panel. Text uses an unlit `FlatMaterial` through one shared `Pixi3DTextMaterial`.

Every text is one `createText` call from a shared `TextSpec`. Beyond the plain specs it draws the shared rich runs
through `formatSegments` (`txt` and `span`: colour, size, letter spacing, opacity, underline, line-through), a drop cap
whose size comes from its span, the shared `flow` region with a polygon exclusion, and a `glyphInfo` handle whose
material appends a shader bit reading `aGlyphInfo` on both backends.

`pixi3d:tour:dev` serves it; `?backend=webgl` selects WebGL2. `pixi3d:tour:live-check` builds it and runs `verifyTour`
once per backend, reading the canvas in the task that drew it. The probe draws one frame after resizing the renderer:
on WebGL2 the first frame after a resize differed from the second by 1/255 in one channel of one pixel where a Slug
label overlaps an MSDF one.
