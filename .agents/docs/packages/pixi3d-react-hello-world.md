---
type: Workspace Package
title: '@pmndrs/glyph-pixi3d-react-hello-world'
description: Demonstrates one lit Bitmap, MSDF, or Slug text as a @pixi/react component in a PixiJS 3D scene on WebGPU and WebGL2.
resource: ../../../apps/pixi3d-react-hello-world
workspace_package: '@pmndrs/glyph-pixi3d-react-hello-world'
documentation_type: reference
tags: [package, example, pixi3d, react, webgpu, webgl2, vite]
sources:
  - id: manifest
    resource: ../../../apps/pixi3d-react-hello-world/package.json
    title: Application manifest
  - id: scene
    resource: ../../../apps/pixi3d-react-hello-world/src/scene.tsx
    title: View3D scene, font table and the text
  - id: app
    resource: ../../../apps/pixi3d-react-hello-world/src/app.tsx
    title: PixiJS Application and page controls
  - id: integration
    resource: ../../../packages/glyph/src/pixi3d/react.ts
    title: Public @pixi/react integration
  - id: probe
    resource: ../../../apps/pixi3d-react-hello-world/scripts/live-check.probe.ts
    title: Glyph, draw and pixel checks per raster format
generated:
  by: process:package-concept
  at: '2026-12-22T00:00:00Z'
---

# Package reference: `@pmndrs/glyph-pixi3d-react-hello-world`

This Vite application is the scene of [`@pmndrs/glyph-pixi3d-hello-world`](pixi3d-hello-world.md) written with
`@pixi/react` and `@pmndrs/glyph/pixi3d/react`, under StrictMode and the React Compiler. It shows the setup the entry
leaves to the application: `extend()` for the PixiJS classes used as elements, a `<pixiView3D>` around the text, a light
for the default lit material, and a camera moved off the origin. Glyph's own initialization and font loads are the
provider's and the text's. A `GlyphErrorBoundary` around the view hands a failure to the page, whose
Retry button calls `reset`. That retries a failed initialization and, since the provider is inside, a failed font load.

One `GlyphProvider` names a font per raster format from a module-level table, and the controls edit the props of one
`Text`, whose retained `Pixi3DText` stays the same through every edit. `useTick` sways the camera and turns the knot.
`?backend=webgl` selects WebGL2; the default is WebGPU. The example owns the same Inter GLB and license as the PixiJS 3D
hello world; its build emits the license as `font-notices.txt`.

`pixi3d:react-hello:dev` serves it. `pixi3d:react-hello:live-check` builds it and runs one Vitexec probe per backend. The
probe stops the ticker, fixes the camera and drives the page's own controls. It waits for the commit that shows each edit, requires the font's raster format to be the chosen one, then makes the
PixiJS 3D hello world's checks: the glyph count, exactly one `Mesh3D` under the text, and changed pixels inside its
projected ink box (padded 4 px) and none outside it. A replaced text, console error, warning, or page error fails the
run.
