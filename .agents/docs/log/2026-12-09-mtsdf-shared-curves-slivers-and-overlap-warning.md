---
type: Log Entry
title: 'Follow shared curve stretches and slivers in the MSDF trace, warn when an overlap is not followed'
generated:
  by: process:docs-new
  at: '2026-12-09T12:18:41Z'
---

Five additions to `trace_fill_boundary` in `mtsdf-core/src/crossing.rs` and one warning, described in
[MTSDF outline crossings and drawn bounds](../packages/glyph.md#mtsdf-outline-crossings-and-drawn-bounds). They
follow [the fitted values and the trade](2026-12-09-mtsdf-fitted-values-and-trade.md), which left no glyph of eleven
static fonts with a wrongly signed region. The question was whether overlapping contours are handled in full; the
trace gave up on two curves that lie on one another and said nothing when it gave up.

- `shared_stretch`: two curves that share a stretch are parts of one curve, so each end of one is looked for on the
  other and the stretch is cut at those ends.
- A vertex of one edge that another touches without crossing cuts the touched edge.
- `merge_cuts`: cuts within em/2²⁴ of one another take one point.
- `same_stretch`: runs between the same two points that lie along each other to em/2²⁰ are one run.
- `is_sliver`: a loop whose mean width is under em/2¹⁴ is dropped.
- `GlyphOutline::bounds_its_fill` and the `MSDF_UNRESOLVED_OVERLAP` bake warning name the glyphs the trace still
  cannot follow.

The first was found by reading the code. The other four were found by measuring six variable fonts at their default
instance, where 5 of 11,362 glyphs fell back and 3 stored a distance 1.5 texels off; each has a test in `crossing.rs`
that fails without it. After them five of the six fonts are clean and no glyph of the six falls back. M PLUS 1 keeps
36 glyphs with a wrongly signed region under half a texel at 64 px/em, where the baker warns about 1,204 of its
glyphs, and 12 distance errors of 0.051 to 0.065 texel whose cause is not known.

The eleven static fonts measure as before, row for row. Font Awesome's baked fixture changed and was regenerated;
the other render fixtures are byte-identical. The corpus tool gained an `untracedGlyphs` column, held at 0 by the
checked-in ceilings. The generator module grew from 41,270 to 45,650 gzip bytes.

Not done: M PLUS 1 at a larger bake, the GPU comparison against Slug, and a head-to-head against upstream msdfgen.
