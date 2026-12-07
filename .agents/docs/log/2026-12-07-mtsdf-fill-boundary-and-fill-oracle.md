---
type: Log Entry
title: "MTSDF bakes trace the boundary of the fill and are judged against the outline's own fill"
generated:
  by: process:docs-new
  at: '2026-12-07T21:56:27Z'
---

The MSDF kernel is no longer judged against msdfgen, which has the overlap defect it was checked for, and the baker
reduces every outline to the boundary of its fill before measuring distance. The concept is
[MTSDF outline crossings and drawn bounds](../packages/glyph.md#mtsdf-outline-crossings-and-drawn-bounds); this
supersedes the crossing cut described in
[the earlier entry](2026-12-07-mtsdf-crossings-and-drawn-bounds.md).

Judge: `mtsdf-admission/src/ground_truth.rs` compares the filtered field with the non-zero winding fill of the
outline, flattened independently of the kernel (sign more than 0.5 texel from the boundary, true distance within 0.05
texel). `glyph:mtsdf-oracle:check` applies it to the oracle outlines and `glyph:mtsdf-quality:check` to every glyph of
ten repository fonts and fifteen synthetic outlines, against ceilings in `evidence/fill-corpus-v0.json` that
generation refuses to raise. The msdfgen comparison is a report.

Kernel: `mtsdf-core/src/crossing.rs` traces the boundary of the fill (cuts at crossings, self-crossing cubics and
shared collinear stretches; keeps the runs with fill on exactly one side; joins them into loops), `outline.rs` drops
edges that cannot enclose anything, and `distance.rs` measures the nearest edge of that boundary in place of the
per-contour combiner.

Checked at 64 px/em, range 8, the kernel as ported against this change:

| Font                   | Median-defective glyphs   | Median defect area   | Distance-defective glyphs |
| ---------------------- | ------------------------- | -------------------- | ------------------------- |
| Manrope Bold           | 114 to 4 of 733           | 39.77 to 0.84 tx²    | 286 to 0                  |
| Times New Roman Italic | 223 to 212 of 2,484       | 22.86 to 20.61 tx²   | 122 to 0                  |
| Inter Regular          | 22 to 3 of 2,915          | 8.27 to 0.16 tx²     | 232 to 0                  |
| Source Serif 4 Regular | 47 to 22 of 1,453         | 25.97 to 1.86 tx²    | 100 to 0                  |
| Amiri Regular          | 318 to 154 of 6,690       | 66.70 to 10.45 tx²   | 864 to 0                  |
| Noto Sans Devanagari   | 33 to 5 of 948            | 9.80 to 0.38 tx²     | 129 to 0                  |
| DotGothic16            | 1,382 of 9,348, as before | 24.47 tx², as before | 716 to 0                  |
| Fredoka                | 10 to 0 of 333            | 2.94 to 0 tx²        | 78 to 0                   |
| Font Awesome Solid     | 119 to 4 of 1,403         | 36.13 to 0.98 tx²    | 253 to 1                  |
| Dancing Script         | 152 to 151 of 1,013       | 17.23 to 16.98 tx²   | 1 to 0                    |
| CJK showcase subset    | 8 to 7 of 155             | 0.81 to 0.78 tx²     | 7 to 0                    |

The trace leaves no glyph of these fonts as drawn for lack of a decision. Manrope Bold through the built
`mtsdf-baker.wasm` and `glyph bake --msdf --layout-features=tnum` gives cells byte-identical to the native bake for
all 733 glyphs. Native bake CPU time, three runs each: Manrope Bold 2.26 to 2.06 s, Inter 10.57 to 9.77 s, Font
Awesome 17.2 to 15.1 s; Amiri, one run, 50.0 to 47.8 s.

Not fixed: the median of the colour channels is still wrong between two colour-change corners closer than about two
texels (1,728 of 24,258 repository font glyphs, 1,382 of them single samples in DotGothic16), and 21 glyphs gained
such a defect at a corner the trace creates. A measured remedy and its cost are in the concept; it changes how
corners render and was not adopted.

Changed stored values: `MSDF_GENERATOR_VERSION` and the `mtsdf-baker` crate are 0.0.1, so every raster key changes
and a font baked earlier has to be baked again; the oracle hashes of `overlapping-contours` and `self-intersection`;
the fill corpus ceilings; three Font Awesome samples in `reconstruction-quality-v0.json`.

Not done here, and needing the owner: `apps/r3f-hello-world/assets/{inter-latin,font-awesome-world}.font.glb` and
`apps/typegpu-hello-world/assets/inter-latin.font.glb` are still 0.0.0 bakes, and 107 package tests that load them
fail until `pnpm bake` is run in those apps; the `benches/fixtures/rendering/*-mtsdf.font.glb.gz` fixtures no longer
equal a fresh bake; the generator module is 36,462 gzip bytes (90,900 raw) against the budgets of
`glyph:mtsdf-admission-size` (31,000 gzip, 78,000 raw; 30,418 recorded in `evidence/size-v0.json`). None was
regenerated or edited.
