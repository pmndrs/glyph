---
type: Log Entry
title: 'PixiJS 3D shader bits declare their pass level'
generated:
  by: process:docs-new
  at: '2026-12-07T19:49:18Z'
---

The shader bits of the [PixiJS 3D renderer](../packages/glyph.md) declare the pass level they are needed at, so the
level passes of the `@pixi/3d` release after 0.1.0 follow text. Nothing changes on 0.1.0, the pinned release.

Cause: `@pixi/3d` `main` draws a pass that declares a level with each material's bits at or under that level
([pixijs/3d#41](https://github.com/pixijs/3d/pull/41)): outline and wireframe at `'shape'`, shadow at `'cutout'`. A bit
with no `level` counts as `'color'` and is left out. Glyph's bits place every vertex, so a text whose material joined
such a pass drew each glyph as the unplaced unit quad at the text's origin.

Change: Bitmap, MSDF, Slug `setup` (and so the single `createGlyphSlugBit`) and both pixel-snap bits declare
`level: 'shape'`; Slug `coverage`, whose alpha is the glyph's ink, declares `level: 'cutout'`, as PixiJS 3D's own
vertex-colour bit does. Decoration paint declares none: its corners are its geometry's own positions. The 0.1.0
`ShaderBit` type has no `level`, so the bits get it through `leveledBit` in
[packages/glyph/src/pixi3d/internal/bit-level.ts](https://github.com/pmndrs/glyph/blob/068695ceef10c2fc28e80c6658f41d11f849f1ea/packages/glyph/src/pixi3d/internal/bit-level.ts), which can
be inlined once the catalog pins a release that declares the field. No exported name or type changed.

Checked on `@pixi/3d` 0.1.0: `pnpm --filter @pmndrs/glyph check` exits 0, and `benchmark:pixi3d-parity` prints the same
table as `main` on WebGPU and WebGL2 (tolerance 8/255). `tests/package/pixi3d-shader-bit-level.test.mjs` realizes
paragraph, single-character, snapped and decorated text in all three formats and holds every bit that assigns a vertex
position on a drawn material to `'shape'`.

Checked on `0.1.0-dev.78f973b` (`main` with #41 and #81) by pointing the `pixi3d` catalog at it, not committed: `tsc`,
the `pixi3d-*` package tests and `benchmark:pixi3d-parity` pass, the parity table again equal to `main`'s on 0.1.0.
A throwaway page drew Inter at 64 and 96 px in the 832×600 orthographic view through a solid `MeshPass` the text
material joined, in headless Chrome 158 on WebGPU and WebGL2, for attribute-backed and native-record meshes:

- at `'shape'`, the pass covers the glyph quads (MSDF 32,325 px, Slug 23,405, Bitmap 24,604 on WebGPU), whose bounds
  enclose the ink's by the cell padding; with the levels removed it covers 2 px, one unit quad per text;
- at `'cutout'` over an `alphaMode: 'mask'` material, the pass covers exactly the pixels the colour draw lights (MSDF
  8,354, Slug 8,360, Bitmap 8,310, snapped Bitmap 8,252); with `coverage` unmarked, Slug covers its quads instead.

Not covered: the peer range stays `>=0.1.0 <0.2` and the catalog on 0.1.0, since the next release has no version yet.
The shadow pass was not exercised: text meshes are created with `castShadow: false`.
