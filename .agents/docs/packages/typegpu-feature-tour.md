---
type: Workspace Package
title: '@pmndrs/glyph-typegpu-feature-tour'
description: Twelve-panel feature tour of the TypeGPU integration, verified on WebGPU.
resource: ../../../apps/typegpu-feature-tour
workspace_package: '@pmndrs/glyph-typegpu-feature-tour'
documentation_type: reference
tags: [package, example, typegpu, webgpu, vite]
sources:
  - id: manifest
    resource: ../../../apps/typegpu-feature-tour/package.json
    title: Application manifest
  - id: app
    resource: ../../../apps/typegpu-feature-tour/src/main.ts
    title: Caller-owned pass, rectangle pipeline and every text
  - id: probe
    resource: ../../../apps/typegpu-feature-tour/scripts/live-check.probe.ts
    title: Offscreen capture feeding the shared checks
  - id: shared
    resource: ../../../apps/typegpu-feature-tour/../feature-tour-shared/src/verify.ts
    title: Shared checks
generated:
  by: process:package-concept
  at: '2026-12-12T22:00:00Z'
---

# Package reference: `@pmndrs/glyph-typegpu-feature-tour`

The app draws all twelve panels of `@pmndrs/glyph-feature-tour-shared`. One render pass records the app's own instanced-rectangle pipeline (panel
backgrounds, selection, caret), then the default text root, then a second root created with `glyphInfo: true` whose
position and colour callbacks read the glyph index and a seconds uniform supplied through `with(bindGroup)`.

Every text is one `createText` call from a shared `TextSpec`; the rich panel's two texts pass `formatSegments(...)` as
their `text` and the flow panel passes its spec's `flow`. Moving labels are `update({ position })` writes; the reflow paragraph and the Bitmap counter are layout updates every
frame. `record(pass)` draws into any pass whose target is the layout, so the probe renders into a texture of one pixel
per layout unit and reads it back.

`typegpu:tour:dev` serves it; `typegpu:tour:live-check` builds it and runs `verifyTour`, failing on any uncaptured
WebGPU error.
