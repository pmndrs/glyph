---
type: Workspace Package
title: '@pmndrs/glyph-pixi3d-hello-world'
description: Demonstrates one lit Bitmap, MSDF, or Slug text in a PixiJS 3D scene on WebGPU and WebGL2.
resource: ../../../apps/pixi3d-hello-world
workspace_package: '@pmndrs/glyph-pixi3d-hello-world'
documentation_type: reference
tags: [package, example, pixi3d, webgpu, webgl2, vite]
sources:
  - id: manifest
    resource: ../../../apps/pixi3d-hello-world/package.json
    title: Application manifest
  - id: app
    resource: ../../../apps/pixi3d-hello-world/src/main.ts
    title: PixiJS application, lit View3D scene and the text
  - id: integration
    resource: ../../../packages/glyph/src/pixi3d.ts
    title: Public PixiJS 3D integration
  - id: probe
    resource: ../../../apps/pixi3d-hello-world/scripts/live-check.probe.ts
    title: Glyph, draw and pixel checks per raster format
generated:
  by: process:package-concept
  at: '2026-12-15T00:00:00Z'
---

# Package reference: `@pmndrs/glyph-pixi3d-hello-world`

This Vite application is the smallest use of `@pmndrs/glyph/pixi3d`: a PixiJS `Application`, one `View3D` with a
hemisphere fill, a sun and a torus knot, and one text from `glyph.handle('hello:pixi3d', Pixi3DConfig).createText(...)`
added to `view.root`. The text keeps the default lit `Material3D`, so the scene's lights shade it. Its constraints anchor
the paragraph's centre on the node's origin. The application ticker sways the camera and turns the knot; Glyph
publishes text changes at the start of each render, so the app makes no per-frame Glyph call.

The controls edit the message, size in world units, colour, and raster format through `text.update(...)`. `?backend=webgl`
selects WebGL2; the default is WebGPU. The example owns the Inter GLB and its license in `assets/`, baked by the same
command as the TypeGPU hello world; its build emits the license as `font-notices.txt`.

`pixi3d:hello:dev` serves it. `pixi3d:hello:live-check` builds it and runs one Vitexec probe per backend. The probe stops
the ticker, fixes the pose, and for each raster format, with the greeting and then an edited message, requires the
glyph count, exactly one `Mesh3D` under the text, and that drawing the text changes pixels inside its projected ink box
(padded 4 px) and none outside it, against the same frame with the text hidden. A console error, warning, or page error
fails the run; only the GL driver's performance notice about the probe's own readback is ignored. CI runs the check
in the Applications job on SwiftShader, WebGPU and WebGL2, headed on a virtual display.
