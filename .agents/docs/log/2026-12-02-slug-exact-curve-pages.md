---
type: Log Entry
title: 'Slug curve pages hold the rows they write'
generated:
  by: process:docs-new
  at: '2026-12-02T03:01:04Z'
---

A Slug curve page was sized from a worst-case estimate (two texels per curve and one per contour) rounded up to a
power-of-two row count, so 49% to 69% of every committed page was zero rows and the smallest page was one
32,768-byte row ([row-end change](2026-12-02-slug-row-end-curve-end-point.md) left it for its own change). The packer
(`rust/slug-core/src/packer.rs`) now lays out the page's curves once without writing them, sizes the page with the same
`grid` rule as the header and reference grids (4,096 texels wide and as many rows as it writes, or a single row as wide
as its texels), then writes them with the same row-end step. The estimate still assigns glyphs to pages, so no glyph
moves to another page.

Nothing read the shape. The [raster data contract](../planning/raster-data-contract.md) and schema never required a
power of two; the validator and decoder accept any declared size that holds every glyph's span; `SlugBandResidency`
reads baked texels by linear index and every 0.2 renderer (Three TSL, `/three/typegpu`, direct TypeGPU, PixiJS 3D)
uploads only resident band curves; the benches CPU reference addresses linearly. The 0.1.0 runtime uploaded the page as
a nearest-sampled RGBA16F texture of its declared size, addressed as `(index % width, index / width)`, and already
uploaded exactly sized header and reference grids the same way. Its validator and decoder, bundled from `v0.1.0`
sources, accepted all eleven rebaked artifacts and a one-glyph bake (99 × 1) and resolved the same curves as the
current decoder; its GPU upload was not run. The format keeps version 0, and the contract, the
[extension README](../planning/extensions/PMNDRS_font_slug/README.md), the [package concept](../packages/glyph.md) and
the [Slug audit](../planning/slug-audit.md) say so.

Rebaked, with uncompressed and gzip bytes before and after and decoded curves identical (every old page is the new page
followed by zero rows; records, headers and references are byte-identical):

| Artifact                                   | Curve page          | Raw before |  Raw after | gzip before | gzip after |
| ------------------------------------------ | ------------------- | ---------: | ---------: | ----------: | ---------: |
| `inter-slug.font.glb.gz`                   | 4096×64 → 4096×20   |  3,416,368 |  1,974,572 |     601,114 |    597,971 |
| `amiri-slug.font.glb.gz`                   | 4096×128 → 4096×65  |  7,526,384 |  5,462,000 |   1,764,632 |  1,761,994 |
| `dot-gothic-16-slug.font.glb.gz`           | 4096×512 → 4096×166 | 22,198,464 | 10,860,732 |   3,386,220 |  3,373,319 |
| `dancing-script-slug.font.glb.gz`          | 4096×64 → 4096×21   |  2,884,260 |  1,475,236 |     462,915 |    460,869 |
| `font-awesome-free-6.7.2-slug.font.glb.gz` | 4096×64 → 4096×24   |  2,943,176 |  1,632,456 |     657,018 |    654,739 |
| `noto-sans-cjk-showcase-slug.font.glb.gz`  | 4096×8 → 4096×4     |    407,068 |    275,996 |     139,466 |    138,870 |
| `noto-sans-devanagari-slug.font.glb.gz`    | 4096×32 → 4096×10   |  1,613,576 |    892,676 |     296,376 |    294,552 |
| `source-serif-4-slug.font.glb.gz`          | 4096×32 → 4096×12   |  1,807,468 |  1,152,108 |     376,858 |    374,868 |
| apps `inter-latin.font.glb` (×2)           | 4096×2 → 3444×1     |  2,466,260 |  2,428,276 |     562,898 |    562,686 |
| apps `font-awesome-world.font.glb`         | 4096×1 → 623×1      |    203,492 |    175,704 |      69,411 |     69,272 |

`showcase-slug-fixtures-v0.json` records the new hashes. App gzip sizes are `gzip -9` of the uncompressed file. The
autoresearch bakes are frozen experiment outputs and keep their power-of-two pages.

Decoding the Slug raster in Node, 31 interleaved rounds, median: Inter 0.192 → 0.130 ms, DotGothic16 1.002 → 0.680 ms;
retained decoded bytes 3,255,016 → 1,813,224 and 21,911,248 → 10,573,520. The CPU side of a first frame (residency for
95 glyphs) did not change (0.076 → 0.074 ms, 0.113 → 0.109 ms).

Rendering did not move. `benchmark:typegpu-parity` (52 images) and `benchmark:pixi3d-parity` (96 images, WebGPU and
WebGL2) wrote byte-identical PNGs from the old and the rebaked fixtures, `slug-row-end` scenes included, and
`benchmark:v1-bitmap` with and without `--typegpu` passed unchanged. No render reference or layout oracle was
re-captured. The packer tests cover empty, one-curve, full-row, one-curve-past-a-row and row-end-skip pages; the
validator tests accept exactly sized, single-row and over-tall pages and reject one too small for its spans, one-texel
rows and a size the KTX2 image does not have; the Slug baker test pads a fresh Inter bake back to 64 rows and decodes
the same data.
