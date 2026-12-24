---
type: Workspace Package
title: '@pmndrs/glyph-examples'
description: Demonstrates matching public imperative Three.js and React Three Fiber Glyph lifecycles over shared assets.
resource: ../../../apps/r3f-hello-world
workspace_package: '@pmndrs/glyph-examples'
documentation_type: reference
tags: [package, example, three, react, react-three-fiber, vite]
sources:
  - id: manifest
    resource: ../../../apps/r3f-hello-world/package.json
    title: Example application manifest
  - id: selector
    resource: ../../../apps/r3f-hello-world/src/main.tsx
    title: URL-selected dynamic entry point
  - id: three
    resource: ../../../apps/r3f-hello-world/src/three-example.ts
    title: Public imperative Three.js lifecycle
  - id: r3f
    resource: ../../../apps/r3f-hello-world/src/app.tsx
    title: Public R3F raster-format and nested font-span lifecycle
generated:
  by: openai-codex/gpt-6
  at: '2026-09-16T13:00:04Z'
---

# Package reference: `@pmndrs/glyph-examples`

This private Vite package proves the public imperative Three.js and React Three Fiber integrations side by side. The root
entry reads `?example=three|r3f` and dynamically imports only that integration. Both routes reuse the same baked Inter and
Font Awesome GLBs rather than maintaining separate fixture or loading paths.

The imperative route uses the complete ordinary contract: `await glyph.init()`, `glyph.handle(name, ThreeConfig)`,
`glyph.fontFace(source, { format })`, `await face.load()`, `handle.createText()`, `scene.add(text)`, and per frame
`glyph.shape()` then `renderer.render(scene, camera)`. It draws the R3F route's page: a greeting per raster format with
one visible, an icon `span`, and raycast pill buttons under a `TextGroup`'s labels; `src/hello.ts` holds what both
routes share. The global `shape()` call commits the dirty roots' planned Three `Mesh` batches and
attaches them under the handle root's scene-level draw object (named `@pmndrs/glyph:…`); the `Text` stays the semantic and transform node and owns no draw. The renderer, its canvas, and the camera are therefore application-owned host state,
not inputs to Glyph resource resolution.

The R3F route renders through the root entry of `@react-three/fiber` 10.0.0-alpha.6, which uses `WebGPURenderer` by
default; the app's lint forbids the deprecated `/webgpu` entry and the WebGL-only `/legacy` entry. It imports
components and format hooks from `@pmndrs/glyph/react`, and portable formats from `@pmndrs/glyph`. It uses the module-owned default Three handle unless a `GlyphProvider` selects another immutable handle.
Module-scoped `useBitmap.preload()`, `useMsdf.preload()`, and `useSlug.preload()` calls start the three format loads;
the matching hooks consume those stable operations, suspend only while unresolved, and own their mounted immutable Font
leases. Each hook declares through `glyph.fontFace()` rather than introducing another loader. Three React `Activity`
branches retain the raster-format variants; nested `Text` chooses the matching icon font, and a `TextGroup` batches the
control labels. That authored group owns a draw boundary under the default `auto` batching policy, so the R3F live probe
expects its Slug labels to remain one draw while the three selected Latin/icon paragraphs contribute six additional
resource-partitioned draws.

The checked-in Inter asset covers Basic Latin `U+0020–U+007E`; the Font Awesome asset contains only six globe/earth PUA
scalars. Each GLB embeds Bitmap, MSDF, and Slug resources. The manifest invokes the published baker CLI and verifies
in check mode that regeneration gives the same file, comparing payloads once inflated.

## Commands

```sh
mise exec -- pnpm --filter @pmndrs/glyph-examples dev
mise exec -- pnpm --filter @pmndrs/glyph-examples bake
mise exec -- pnpm --filter @pmndrs/glyph-examples bake:check
mise exec -- pnpm --filter @pmndrs/glyph-examples check
```

The complete check runs typechecking, lint, formatting, deterministic asset verification, a production build, and three
Vitexec browser probes. The R3F probe clicks all three raster-format controls and inspects their committed draws. The Three
probe verifies that the canvas is connected, then clicks each format button and requires only that
format's greeting to be visible, its `commitState()` to be committed, and the publication root to hold the R3F route's
seven draws of 47 instances. Neither probe reads a `Text.error`: render
failures reach the page's `error` event.
The layout-frame probe (`scripts/layout-frame.probe.ts`) proves the R3F scheduler job on a real canvas: a layout callback
runs before the renderer traverses the scene, frame 1 draws the text where that callback placed it, and an imperative
setter draws on `frameloop="demand"`.
