---
type: Log Entry
title: 'MTSDF bakes cut outline crossings and frame glyf outlines where they are drawn'
generated:
  by: process:docs-new
  at: '2026-12-07T18:14:52Z'
---

MSDF glyphs whose outline crosses itself or whose contours overlap baked with holes and notches inside the fill, and
static TrueType glyphs whose `hmtx` left side bearing differs from their `glyf` xMin were clipped by their atlas cell.
Both are fixed in the baker; the concept is
[MTSDF outline crossings and drawn bounds](../packages/glyph.md#mtsdf-outline-crossings-and-drawn-bounds).

Cause of the holes: the kernel measures distance to every edge, and a strand that continues through the fill after a
crossing is an edge inside the glyph. msdfgen 1.13 behaves the same. Cause of the clipping: Skrifa draws a `glyf`
outline shifted by `lsb - xMin` and reports the stored box for a font without `gvar`.

Change: `mtsdf-core/src/crossing.rs` cuts the outline at every crossing between filled flanks and keeps the loops that
lie inside the fill for the winding count only; `distance.rs` measures a shared vertex identically from every edge
type; `mtsdf-fontations` moves a static `glyf` box by the offset the outline is drawn at.

Checked, native bakes at 64 px/em, range 8, defects more than half a texel from the outline:

| Font                   | Defective glyphs    | Defect area        |
| ---------------------- | ------------------- | ------------------ |
| Manrope Bold           | 106 to 2 of 674     | 35.33 to 0.11 tx²  |
| Inter Regular          | 25 to 4 of 2,833    | 8.46 to 0.15 tx²   |
| Source Serif 4 Regular | 40 to 24 of 908     | 17.92 to 1.02 tx²  |
| Noto Sans Devanagari   | 5 to 1 of 267       | 2.19 to 0.23 tx²   |
| Amiri Regular          | 203 to 167 of 1,679 | 53.25 to 34.22 tx² |

Manrope Bold through the built Wasm baker and `glyph bake --msdf` gives the same result with cells byte-identical to
the native bake. Clipped fill: a synthetic font stored at xMin 100 with a bearing of 0, 247 to 0 tx² over 9 glyphs;
Times New Roman Italic, 2,862 to 0 tx² over 22 glyphs. Bake CPU time over three runs: Manrope Bold 3.15 to 3.27 s,
Inter 15.54 to 15.51 s.

Not done here, and needing the owner: the `overlapping-contours` oracle hash in
`tests/fixtures/mtsdf-oracle-cases.mjs` and `rust/mtsdf-admission/evidence/native-oracle-v0.json` no longer matches,
the `benches/fixtures/rendering/*-mtsdf.font.glb.gz` fixtures no longer equal a fresh bake, and the generator module
is 46,343 gzip bytes against the 31,000-byte budget of `glyph:mtsdf-admission-size` (30,418 recorded in
`rust/mtsdf-admission/evidence/size-v0.json`). None was regenerated. `MSDF_GENERATOR_VERSION` is unchanged.
