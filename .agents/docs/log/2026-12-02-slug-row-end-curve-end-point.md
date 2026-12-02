---
type: Log Entry
title: 'Slug curves before a row end read their end point'
generated:
  by: process:docs-new
  at: '2026-12-02T02:15:48Z'
---

A Slug glyph could draw with a missing piece or a wedge to its origin. A baked curve is the texel a band reference
names and the first half of the texel after it, and no curve starts on the last texel of a 4,096-texel curve row; where
a contour continued past that texel the packer left it zero, so the curve before it read (0, 0) as its end point. The
[CFF subset work](2026-12-02-cff-subset-outline-table.md) saw it in baked texels. `v0.1.0` has the same packer and reads
the next texel the same way, so shipped 0.1.0 artifacts and the 0.1.0 runtime both have it. Every reader showed it
identically, because Three, TypeGPU and PixiJS 3D all resolve curves through `SlugBandResidency`.

Drawn curves that read a zero end point, in the committed full-font bakes: Inter 16, Font Awesome 11, Source Serif 7,
Dancing Script 19 (among them `M` and `W`), Noto Sans CJK showcase 3, Noto Sans Devanagari 8, DotGothic16 147 and
Amiri 59, one of which does end at (0, 0). The three app assets
(`inter-latin` twice, `font-awesome-world`) fit in one or two rows and have none. Eight affected Inter glyphs
(`ò я Ё „ ư Ў Ṇ ḝ`) at 200 px differed from their MSDF rendering in 6,416 whole pixels, in Three and in PixiJS 3D on
WebGPU and WebGL2 alike; direct TypeGPU measured the same 6,416.

The packer (`rust/slug-core/src/packer.rs`) now writes the point the two curves share into that texel, and the decoder
(`src/raster/internal/slug-decoder.ts`) copies it back from the next texel for older bakes, once per glyph, so they draw
correctly without a rebake. The format keeps version 0: the texel was unused, and a 0.1.0 runtime reads a new bake
correctly. One 0.1.0 case cannot be told apart and decodes as continued: a contour that ends at exactly (0, 0) on a
row's last texel with another contour of the glyph after it. No committed fixture has one; current bakes set the unused
half of that end texel so it is never zero. The [package concept](../packages/glyph.md), the
[raster data contract](../planning/raster-data-contract.md), the
[extension README](../planning/extensions/PMNDRS_font_slug/README.md) and the
[changelog](../../../packages/glyph/CHANGELOG.md) say so.

The eight `benches/fixtures/rendering/*-slug.font.glb.gz` fixtures and `showcase-slug-fixtures-v0.json` are rebaked.
Each keeps its uncompressed length and differs only in last-column curve texels: 61 bytes in 17 texels (Inter), 73 in
21 (Font Awesome), 27 in 8 (Source Serif), 76 in 19 (Dancing Script), 12 in 3 (Noto CJK showcase), 24 in 8
(Devanagari), 594 in 153 (DotGothic16) and 231 in 62 (Amiri, where one shared point is (0, 0) and 4 texels are marked
contour ends). The `autoresearch/slug-adaptive-bands-001` bakes are frozen experiment outputs and are not rebaked; the
decoder repairs them on load. No render reference moved.

With the fix the same glyphs differ from MSDF in 1 pixel at 200 px, on the rebaked fixtures and on the old ones through
the decoder, and in 0 at 96 px on the rebaked ones. `benchmark:v1-bitmap` (TSL and TypeGPU shaders, WebGPU and WebGL2),
`benchmark:typegpu-parity` and `benchmark:pixi3d-parity` now fail above 16 such pixels; with the decoder repair disabled
on the old fixture they failed at 655 (v1, 96 px) and 6,416.

Not changed: a curve page is sized from a worst-case estimate (two texels per curve) rounded up to a power-of-two row
count, so 49% to 69% of each committed page is zero rows (Inter uses 20 rows of 64, 1,441,792 of 3,416,368 uncompressed
artifact bytes), and the smallest page is one 32,768-byte row. Sizing the page to the rows written would change every
artifact's bytes and page height, so it is left for its own change.
