---
type: Workspace Package
title: '@pmndrs/glyph-tres-hello-world'
description: Demonstrates the public Vue adapter rendering Bitmap, MSDF, and Slug text inside a TresJS canvas.
resource: ../../../apps/tres-hello-world
workspace_package: '@pmndrs/glyph-tres-hello-world'
documentation_type: reference
tags: [package, example, vue, tresjs, vite]
sources:
  - id: manifest
    resource: ../../../apps/tres-hello-world/package.json
    title: Hello-world manifest
  - id: app
    resource: ../../../apps/tres-hello-world/src/App.vue
    title: TresCanvas with a WebGPU renderer and HTML controls
  - id: scene
    resource: ../../../apps/tres-hello-world/src/Scene.vue
    title: Public Vue Text, nested span, TextGroup, format composables, and shimmer text material
  - id: backdrop
    resource: ../../../apps/tres-hello-world/src/Backdrop.vue
    title: TSL sky plane, lit icosahedrons, and orbiting point lights behind the text
  - id: probe
    resource: ../../../apps/tres-hello-world/scripts/live-check.probe.ts
    title: Browser probe over committed draws
generated:
  by: anthropic/claude-fable-5-1
  at: '2026-09-10T00:00:00Z'
---

# Package reference: `@pmndrs/glyph-tres-hello-world`

This private Vite application proves the public `@pmndrs/glyph/vue` adapter inside a TresJS `<TresCanvas>`. It reuses
the checked Inter and Font Awesome GLBs owned by `@pmndrs/glyph-examples` rather than baking its own assets.

`App.vue` creates Three's `WebGPURenderer` through the `renderer` prop, keeps TresJS in `always` render mode because the
backdrop animates every frame, and renders an HTML field for the greeting text. `Scene.vue` runs
inside the canvas: it places a perspective camera at the distance where one world unit at z = 0 is one CSS pixel of the
Tres `sizes`, loads the Latin and icon fonts through `useBitmap`, `useMsdf`, and `useSlug`, renders one keyed greeting
`<Text>` whose nested `<Text>` binds the globe glyph to the icon font, and batches three Slug labels in a `<TextGroup>`. Under each label a pill mesh takes the pointer and selects a format.
The greeting and the labels share one `defineTextMaterial` that composes over each format's canonical shader and sweeps
only a band of the active accent color across the glyphs in screen space. The label group's default `auto` batching owns a
separate draw boundary even when the Slug greeting shares its material and Latin font. The scene publishes its Scene
and greeting paragraph to a module the browser probe reads.

`Backdrop.vue` sits behind the text at negative z. Its sky is one unlit `MeshBasicNodeMaterial` plane whose `colorNode`
is a TSL graph over `mx_fractal_noise_float` and the renderer-updated `time` uniform, scaled to overfill the frustum at
its depth. Five `MeshStandardNodeMaterial` icosahedrons are lit by an ambient light and two orbiting point lights with
`decay` 0, one bound to the active format's accent color; a `useLoop` callback rotates the shapes and moves the lights.
Glyph text materials are unlit, so the lights affect only the shapes. Node materials are constructed in script and
passed through `material` props because the Tres catalogue types only the classes exported by `three`.

The Vite `source` condition resolves the adapter from `packages/glyph/src`, so adapter edits reload the hello world
without a package build.
The production build emits `font-notices.txt` from the Inter and Font Awesome licenses under the root `benches/fixtures/fonts` directory.

## Commands

```sh
mise exec -- pnpm --filter @pmndrs/glyph-tres-hello-world dev
mise exec -- pnpm --filter @pmndrs/glyph-tres-hello-world check
```

The check runs `vue-tsgo` template type checking against the repository TypeScript 7 compiler, lint, formatting, a
production build, and one Vitexec browser probe. The probe clicks each format button and requires the greeting to
commit with ten Latin glyphs and one icon across two resource-partitioned draws, next to the label group's single
batched draw. It requires all three label paragraphs to commit and the three draws to contain 1, 10 and 14 records,
then requires the `backdrop` group to be mounted. Backdrop meshes carry no glyph run metadata, so they
never count toward those draws. For each format it also renders each glyph draw's frame with and without that draw and
requires the pixels to differ. CI runs `live:check` in the Applications job, on WebGPU over SwiftShader, headed on a virtual display.
