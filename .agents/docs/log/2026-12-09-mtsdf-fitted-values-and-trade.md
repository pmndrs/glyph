---
type: Log Entry
title: 'MSDF agreement pass: fitted values and the trade between a tip and a hole'
generated:
  by: process:docs-new
  at: '2026-12-09T00:58:42Z'
---

Two additions to `agree_with_fill` in `mtsdf-core/src/error_correction.rs`, described in
[MTSDF outline crossings and drawn bounds](../packages/glyph.md#mtsdf-outline-crossings-and-drawn-bounds). They
follow [the guarded pass](2026-12-08-mtsdf-agreement-pass-and-thin-feature-warning.md), which left 86 glyphs of
eleven fonts with a wrongly signed region at 64 px/em. The goal is none at the size a font is baked at.

Fitted values. Where the stored true distance bends inside a cell (read from the twist and slope of its four alpha
texels) every sample is measured that no texel settles by being farther from the boundary than from the sample;
elsewhere only samples where median and alpha disagree, as before. Where no alpha rewrite helps, one wrong channel
of one texel takes the texel's median, its value mirrored about 0.5, or 96 or 160, or all of a texel's wrong
channels take 64, 96, 160 or 192. Both are held to the rules alpha rewrites are held to. The whole-texel values draw
a tip about a texel across that lies between texel centres and is therefore in no channel, alpha included (eleven
Amiri glyphs, 5482 to 5492).

The trade. With fitted values alone three glyphs still failed at larger sizes, which is how it was found: Times New
Roman Italic's club (U+2663, glyph 389) has no defect at 96 px/em and a hole 1.4 texels tall in its stem at 128 and
at 192; its crossed j (glyph 2364) and Amiri's U+FDFA (glyph 954) had specks at 96. In each, two notch tips sit
within two texels. The texel between them needs one channel low to draw the tip on its left and the same channel
high to keep the stroke on its right closed, and every rewrite that closed the hole turned one to four samples
between 0.125 and 0.35 texel from the boundary, which the guard refuses. Where no rewrite passes the guard, the
pass now takes the one that restores the most samples farther than 0.35 texel from the boundary and turns none that
far wrong, at the least cost nearer the boundary. The hole closes and the tip, under 0.35 texel from the boundary,
moves. Samples wrong beyond 0.35 texel only fall in number, so the pass ends as before.

Measured on every glyph with an outline, eleven fonts, 27,475 glyphs, on the oracle's 8×8 grid:

| px/em | Wrongly signed, guarded pass | With fitted values | With the trade | Losing a thin feature, fitted values then the trade |
| ----: | ---------------------------: | -----------------: | -------------: | --------------------------------------------------- |
|    64 |                           86 |                 44 |              0 | 1,497 (178.2 tx²), 1,173 (124.4 tx²)                |
|    96 |                           12 |                  2 |              0 | 848, 692 (53.6 tx²)                                 |
|   128 |                            2 |                  1 |              0 | 461, 369 (24.1 tx²)                                 |

No glyph has a larger wrongly signed area than before at any of the three sizes. Against the guarded pass at 64
(1,797 glyphs losing a thin feature, 247.8 tx²), nine glyphs lose more thin-feature area, 0.33 tx² at most, three
of them newly; 1,047 lose less. Alpha defects (28 in Amiri, 4 in Times New Roman Italic, 0.125 texel) and the one
distance defect in Font Awesome are unchanged: the pass never writes alpha.

The pass samples on the grid the oracle measures on. On an 11×11 grid, which shares no sample with it, the eleven
fonts have 420 glyphs with a wrongly signed sample, 3.95 tx², at most 0.46 texel across (505 and 7.55 tx², 0.91
texel, with the guarded pass; 2,129 and 71.9 tx² with the trace alone). 371 of the 420 are single samples in
DotGothic16; the other ten fonts have 49 glyphs and 0.78 tx². Zero is the oracle grid's count; the area and the
extent are what carry between grids.

Two unit tests changed with the rule. A stroke nearer the boundary than the tolerance, in a cell otherwise drawn
inside far outside the fill, is now given up (`a_stroke_under_the_tolerance_gives_way_to_a_hole_beyond_it`); one
beyond the tolerance is kept (`a_stroke_beyond_the_tolerance_is_never_erased`); and no rewrite puts a sample beyond
the tolerance on the wrong side (`a_rewrite_never_puts_samples_beyond_the_tolerance_on_the_wrong_side`). The trade
and the fitted values have no known-answer test of their own: a field that needs them has to come from a real
outline, and the corpus ceilings are what hold them.

Cost: the feature-minimal generator is 41,270 gzip bytes (40,245 before), budget raised from 40,500 to 41,500 on
the owner's word that size is not the constraint for this fix; `mtsdf-baker.wasm` is 228,228 gzip bytes (227,281).
Measuring the eleven fonts at 64 takes 197 s on three threads, inside the 175 to 198 s of the guarded pass.

Evidence regenerated: `native-oracle-v0.json`, `fill-corpus-v0.json` (ceilings only fell), `size-v0.json`, and the
MSDF render fixtures under `benches/fixtures/rendering`. Prepared Inter now warns about 22 glyphs (29). Manrope
Bold and Times New Roman Italic are local copies outside the repository, and the 96, 128 and 11×11 figures are
from one run on 2026-12-08 and are in no committed evidence. Not redone: the GPU comparison against Slug.
