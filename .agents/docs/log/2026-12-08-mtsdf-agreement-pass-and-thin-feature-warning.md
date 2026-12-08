---
type: Log Entry
title: 'MSDF agreement pass, presence check and thin-feature warning'
generated:
  by: process:docs-new
  at: '2026-12-08T15:03:28Z'
---

Three changes to the MSDF baker, all in
[MTSDF outline crossings and drawn bounds](../packages/glyph.md#mtsdf-outline-crossings-and-drawn-bounds). They
follow [the boundary trace](2026-12-07-mtsdf-fill-boundary-and-fill-oracle.md), which left the median wrong between
two colour-change corners closer than about two texels and recorded an unadopted remedy.

Agreement pass: `mtsdf-core/src/error_correction.rs` (`agree_with_fill`) runs after error correction. Where the
filtered median and the filtered true distance disagree in sign, and the exact distance confirms alpha more than
0.35 texel from the boundary, the channels on the wrong side take alpha. The rewrite tried first is one channel of
one texel, then all of them; one is kept only if no sample farther than 0.125 texel from the boundary that was
rightly signed becomes wrongly signed in the cells sharing its texels, and the one that restores most samples wins.
The unconditional form measured on 2026-12-07 left 16 defective glyphs but cut tips and thin joins short: glyphs
losing a thin feature rose from 1,800 to 1,905 and the lost area from 249.7 to 269.8 tx².

Presence check: `mtsdf-admission/src/ground_truth.rs` reports `Agreement::lost`, the fill (or gap) with no rightly
signed sample of the reconstruction within 0.5 texel. The sign check excuses every sample within 0.5 texel of the
boundary, so a hairline dropped or broken into dashes passed it. `lostGlyphs`, `lostAreaTexels` and
`lostMaxExtentTexels` are ceilings in `evidence/fill-corpus-v0.json`. `Agreement::holds` does not require presence:
it is bounded by resolution, and the oracle outlines are held to sign and distance as before.

Warning: `GlyphOutline::unresolved_feature` measures each edge at least a texel long at its middle, and along an edge
whose stroke or gap is under a texel samples the generated field at the feature's centre twice a texel. The baker
counts the glyphs with a centre drawn on the wrong side and returns one `MSDF_THIN_FEATURES` warning naming the
count, the thinnest width, the `emSize` that gives it a texel and the glyph. `RasterBakeArtifact` has an optional
`warnings`; it passes through the direct and segmented Wasm responses, the raster Worker protocol, `composeFontBake`
and `bakeFont`'s report, and `glyph bake` prints it on stderr. A bake that warns exits 0.

Measured at 64 px/em, range 8, every glyph with an outline. Median-defective glyphs and their area; glyphs losing a
thin feature and the area lost:

| Font                   | Defective: ported, traced, now | Defect area (tx²)  | Losing a feature: ported, now | Lost area (tx²) |
| ---------------------- | ------------------------------ | ------------------ | ----------------------------- | --------------- |
| Manrope Bold           | 114, 4, 1                      | 39.77, 0.84, 0.03  | 37, 2                         | 2.69, 0.09      |
| Times New Roman Italic | 223, 212, 16                   | 22.86, 20.61, 1.00 | 251, 233                      | 43.58, 42.25    |
| Inter Regular          | 22, 3, 0                       | 8.27, 0.16, 0      | 64, 44                        | 7.48, 5.14      |
| Source Serif 4 Regular | 47, 22, 1                      | 25.97, 1.86, 0.02  | 21, 4                         | 3.14, 0.63      |
| Amiri Regular          | 318, 154, 25                   | 66.70, 10.45, 0.69 | 1,499, 1,344                  | 196.14, 174.48  |
| Noto Sans Devanagari   | 33, 5, 0                       | 9.80, 0.38, 0      | 62, 12                        | 9.97, 7.39      |
| DotGothic16            | 1,382, 1,382, 0                | 24.47, 24.47, 0    | 0, 0                          | 0, 0            |
| Fredoka                | 10, 0, 0                       | 2.94, 0, 0         | 20, 1                         | 2.20, 0.11      |
| Font Awesome Solid     | 119, 4, 0                      | 36.13, 0.98, 0     | 189, 59                       | 38.55, 5.98     |
| Dancing Script         | 152, 151, 18                   | 17.23, 16.98, 0.45 | 93, 91                        | 11.34, 11.28    |
| CJK showcase subset    | 8, 7, 0                        | 0.81, 0.78, 0      | 16, 16                        | 2.94, 2.77      |

In all: 2,428 defective glyphs as ported, 1,944 traced, 61 now (252.2, 77.5 and 2.19 tx²). Against the trace alone
the pass adds 0.3% to the lost area (249.7 to 250.4 tx², 1,800 to 1,807 glyphs, synthetic outlines included), from
features under a quarter of a texel wide. Alpha and distance defects are unchanged.

What the warning says for these fonts, native: Amiri 907 glyphs, Times New Roman Italic 264, Dancing Script 67, CJK
16, Noto Sans Devanagari 10, Inter 4, Font Awesome 4, Manrope 3, Fredoka 2, Source Serif 4 and DotGothic16 none. Of
the 85 glyphs whose lost region is a texel or longer, 62 are warned about (Amiri 35 of 44, Times 22 of 32, CJK 4 of
4, Devanagari 1 of 1, Dancing Script 0 of 3, Inter 0 of 1). Through the CLI, which prepares the font first, Inter
warns about 4 glyphs and Amiri about 777.

Cost. The feature-minimal generator module is 39,947 gzip bytes (36,462 with the trace, 30,418 before it; budget
31,000 in `measure-mtsdf-admission-size.mjs`, not edited). `mtsdf-baker.wasm` is 226,103 gzip bytes (221,328). The
warning's sampling is 220 ms of a 12.3 s native bake of all of Inter (the `packing` phase of
`glyph:mtsdf-baker-profile`). The pass's own time was not isolated: two profiler runs on this host differed by 60%
with it on and off, in the wrong direction.

Changed stored values: the oracle hashes and ceilings regenerated by `glyph:mtsdf-oracle:generate` and
`glyph:mtsdf-quality:generate`; the `benches/fixtures/rendering/*-mtsdf.font.glb.gz` fixtures and
`showcase-mtsdf-fixtures-v0.json`; the three example-app font assets. `MSDF_GENERATOR_VERSION` stays 0.0.1: no 0.0.1
bake was published, and the fixtures baked by the trace alone are replaced here.

Not done: a runtime bake still discards warnings in the page (the Worker returns them; nothing reads them); no GPU
or browser render of the new fields; the size budget.
