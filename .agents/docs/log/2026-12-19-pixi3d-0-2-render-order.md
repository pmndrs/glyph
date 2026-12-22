---
type: Log Entry
title: 'PixiJS 3D 0.2 support and per-text render order'
generated:
  by: process:docs-new
  at: '2026-12-19T04:51:37Z'
---

`@pmndrs/glyph/pixi3d` now targets `@pixi/3d` 0.2.0 (npm, 2026-12-19) and `pixi.js` 8.24.0
([glyph](../packages/glyph.md), PixiJS 3D integration). The optional peers are `@pixi/3d` `>=0.2.0 <0.3` and `pixi.js`
`>=8.24.0 <9`. The catalog pins both, and `minimumReleaseAgeExclude` admits them (and `js-yaml@4.3.2`), since pnpm
otherwise refuses a package released that day. Paths below are in the installed 0.2.0.

**What 0.2.0 changed that Glyph reads.**

- It removed `camera.uLightTileTransform` with no replacement. 0.1 gave the physical viewport only through that
  uniform, and both Slug dilation and pixel snapping read it. WGSL failed to compile on 0.2 (`struct member
uLightTileTransform not found`). The camera now gives `uFrameSize`, the image in logical pixels
  (`dist/core/shader/bits/cameraBit.mjs:16`), and no physical size.
- `ShaderBit.level` is typed. `leveledBit` sets it directly.
- It added `Mesh3D.renderOrder`. Blended meshes sort by order and then by distance
  (`dist/pipes/mesh/draw/transparentSortUtils.mjs:23-71`). Opaque and masked meshes ignore it, and every blended mesh
  draws before a `BatchedMesh3D`'s blended slots.
- Ties are still unstable: `remove` moves the last entry into the hole (`dist/pipes/mesh/batch/SortedMesh3DView.mjs:223-242`),
  and the next forced sort starts from that list (`:314`).
- 0.2 also brings texture arrays, geometry `extraBits`, the `ShadedRenderPass` rename, `instanceIndex` and
  `vertexIndex`, automatic `<texture>UV` names, and a parent's `on*` handler running after its children's. Glyph uses
  none of them.
- `@pixi/react` 9.0.0 still declares the optional peer `@pixi/3d ^0.1.0`, and no later release exists, so
  `pnpm peers check` reports it unmet. Its `/3d` entry imports `View3D`, `Container3D` and `Camera3D`, which 0.2 keeps.

**Viewport.**

- Slug dilates by half a pixel of `uFrameSize`. At a resolution of 1 or more a logical pixel covers at least one
  physical pixel, so coverage is unchanged.
- Snapping uses `uFrameSize` times a material field, `glyphPixelRatio`. The mesh pool sets it on every material with
  a snap bit, and the publication system's `prerender` sets it to the resolution of the renderer about to render.
- A `View3D` or render-texture camera whose resolution differs from the renderer's still snaps on the renderer's grid.
  A physical frame-size uniform from PixiJS 3D would remove both the field and this limit.

**Order.**

- A text's meshes sit at its origin and tie. `#commitDraws` in `src/pixi3d/internal/renderer.ts` now numbers each
  text's `renderOrder` 0, 1, 2… in span order. That is CSS paint order: decoration under, glyphs per resource and page,
  then line-through.
- No ordering workaround existed before. The order was documented as PixiJS 3D's.
- This matches Three's rule (order base plus draw index, `src/three/internal/draw-realizer.ts`), with base 0 because
  `Pixi3DText` has no `renderOrder`.
- The order is global, as in Three. Meshes of different texts sort by order before distance, so a far text's
  line-through can draw over a nearer text's glyphs.

**Evidence** (scratch logs and screenshots in `glyph-scratch/pixi3d-020/`, not committed):

- `benchmark:pixi3d-parity` passes every scene on WebGPU and WebGL2 against Three, including the new decorated scene
  for each format (WebGL Bitmap 18 px, inside its 2% budget).
- Its `ordering` check, on both backends:
  - with each text's meshes numbered, the text's pixels differ from the text alone by 0, 0, 0, 0 while three blended
    siblings at exactly its distance leave one by one;
  - with every order 0, they differ by 0, 525, 699, 699 for Bitmap, 0, 369, 369, 396 for MSDF and 0, 366, 480, 480
    for Slug;
  - moving the line-through under the glyphs removes 358 to 437 red pixels, and moving the underline over them adds
    98 to 124 blue ones.
- `resolution` matches Three's snapping into a 2× target with 0 of 127,186 lit pixels over 8/255, against 74,166 on
  the logical grid.
- The package tests `pixi3d-render-order.test.mjs` and `pixi3d-publication.test.mjs` hold the numbering and the pixel
  ratio.
- The hello-world and feature-tour live checks pass on both backends.
- PixiJS 3D 0.2 logs a console warning, "Shadow auto-fit box spans a large scene", on the parity page.

**Not rechecked on 0.2:**

- the WebGPU second-`Application` loss;
- the parity page's skipped first culling frame, kept for a 0.1 WebGPU stale frame.

A `TextGroup` is still not built. 0.2 removes the order obstacle and allows texture arrays, so the
[0.1 analysis](./2026-12-14-pixi3d-no-text-group.md) needs revisiting before one is.
