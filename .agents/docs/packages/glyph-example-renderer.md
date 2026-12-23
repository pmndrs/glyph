---
type: Workspace Package
title: '@pmndrs/glyph-example-renderer'
description: Proves that a renderer is made by overriding parts of an existing GlyphConfig, through public entry points only.
resource: ../../../packages/glyph-example-renderer
workspace_package: '@pmndrs/glyph-example-renderer'
documentation_type: reference
tags: [package, glyph-config, codec, integration-proof, typegpu]
sources:
  - id: manifest
    resource: ../../../packages/glyph-example-renderer/package.json
    title: Package manifest
  - id: glyph-config
    resource: ../../../packages/glyph-example-renderer/src/config.ts
    title: The override
  - id: program
    resource: ../../../packages/glyph-example-renderer/src/program.ts
    title: The program that draws the added raster format
  - id: boundary-tests
    resource: ../../../packages/glyph-example-renderer/tests/package-boundary.test.ts
    title: Published-entry-point boundary proof
  - id: acceptance-tests
    resource: ../../../packages/glyph-example-renderer/tests/example-render.test.ts
    title: Draws, failure, disposal and a one-part override
generated:
  by: process:renderer-refactor
  at: '2026-12-23T00:00:00Z'
---

# Package reference: `@pmndrs/glyph-example-renderer`

`defineExampleConfig(options)` takes the options of `defineTypeGpuConfig` and returns that config with one more raster
format, `glyphExample`. It overrides three things and inherits the rest: text objects, buffers, writes, transforms, order,
draw merging, decorations and the bitmap, MSDF and Slug formats.

- `fonts` adds the format and makes it the default.
- `encode` appends the format's codec program to those of the base config.
- `device.resource` creates the program that draws the format, and calls the part it replaces for every other format.

The source imports only `@pmndrs/glyph`, `/core`, `/typegpu`, and the example raster package with its `/typegpu` shaders.
A test holds it to that.

The application opens and submits its own pass and calls `handle.draw(pass, viewport)`, as with any TypeGPU handle.

The tests run the real engine and the real device parts over a root that records uploads and draws. They cover the drawn
geometry and lanes, idle frames, an upload that fails, release of every buffer, and an engine that overrides `write` alone.
`benchmark:render-technique-typegpu` draws on a real device and compares a retained reflow with a cold start.
