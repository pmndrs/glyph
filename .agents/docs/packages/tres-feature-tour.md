---
type: Workspace Package
title: '@pmndrs/glyph-tres-feature-tour'
description: Twelve-panel feature tour of the Vue adapter in TresJS, verified on WebGPU and WebGL2.
resource: ../../../apps/tres-feature-tour
workspace_package: '@pmndrs/glyph-tres-feature-tour'
documentation_type: reference
tags: [package, example, vue, tresjs, three, webgpu, webgl2, vite]
sources:
  - id: manifest
    resource: ../../../apps/tres-feature-tour/package.json
    title: Application manifest
  - id: app
    resource: ../../../apps/tres-feature-tour/src/App.vue
    title: TresCanvas, renderer factory and page provider
  - id: tour
    resource: ../../../apps/tres-feature-tour/src/Tour.vue
    title: Every panel as Text components, the editor state and the marks
  - id: text
    resource: ../../../apps/tres-feature-tour/src/SpecText.vue
    title: One shared TextSpec as a Text component
  - id: probe
    resource: ../../../apps/tres-feature-tour/scripts/live-check.probe.ts
    title: Mounted-tour capture feeding the shared checks
  - id: shared
    resource: ../../../apps/tres-feature-tour/../feature-tour-shared/src/three.ts
    title: Display-referred page output and the wave material
generated:
  by: process:package-concept
  at: '2026-12-14T12:00:00Z'
---

# Package reference: `@pmndrs/glyph-tres-feature-tour`

The app draws all twelve panels of `@pmndrs/glyph-feature-tour-shared` through `@pmndrs/glyph/vue` in one
`TresCanvas` whose `renderer` factory returns a `WebGPURenderer`, with a `TresOrthographicCamera` of one world unit
per layout pixel. `SpecText.vue` turns a shared `TextSpec` into a `<Text>` (`text-style`, `layout`, `constraints`,
`flow`, `material`), with rich runs as nested `<Text>` children; fonts come from the `useBitmap`, `useMsdf` and
`useSlug` composables, and the texts mount once every font ref is set. The 48 moving labels are children of one
`<TextGroup>`. All animation renders from one `seconds` ref advanced in `useLoop().onBeforeRender`.

The editing field's string is a ref: the shared editor queries the mounted `Text` and its `replace` writes the ref.
The caret and selection are planes placed before each render from the text's own rectangles. Texts enter the shared
registry from a `watchEffect` over each component's exposed `instance`.

The page is display-referred as in the React tour, with one difference in the glue: `TresCanvas` applies its own
`toneMapping` (ACES by default) and `outputColorSpace` after the renderer factory returns, so `PAGE_OUTPUT` is bound
as canvas props, not set in the factory. The background is a `TresColor` attached to the scene, since the canvas's
`clear-color` is converted to linear.

`tres:tour:dev` serves it; `?backend=webgl` passes `forceWebGL`. `tres:tour:live-check` builds it and runs
`verifyMountedTour` once per backend: the probe stops the loop, and each capture sets the time, awaits `nextTick`,
sizes the renderer to the layout at pixel ratio 1 if Tres has resized it, and renders the scene once.
