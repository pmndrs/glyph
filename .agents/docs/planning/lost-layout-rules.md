---
type: Research
title: Layout rules the font baker loses
description: The layout rules skera 0.5.1 drops when it subsets a font, one small font for each as a future test, and how a warning about an unprepared font could reach an application.
tags: [font-baker, subsetting, shaping, tests]
generated:
  by: process:docs-new
  at: '2026-12-24T02:00:00Z'
---

# Layout rules the font baker loses

skera 0.5.1 loses these rules when it subsets a font; skera 0.10.0 keeps all of them. The copy in `vendor/skera` keeps
them too, all but the last two rows. It refuses a font with the last rule, and one whose GDEF, GSUB or GPOS has a part
that cannot be read: a default bake keeps such a font whole with `LAYOUT_FEATURES_KEPT`, and one that names ranges or
features fails.
`packages/glyph/rust/font-baker/tests/source_against_prepared.rs` checks each. A compiler that reads the source font
instead of the subset never meets them.

Each row has a font in [`lost-layout-rules/`](lost-layout-rules/): ASCII and é of Inter with one handwritten table.
As a test, compile the font, shape the text, and expect the "source" column. The columns are HarfBuzz 15.2.0's output,
`glyph=cluster@x,y+advance` in font units. `make.py` writes the fonts and `run.mjs` prints the comparison.

| Font                        | Rule                                                                                                                                | Text | Source                    | After skera 0.5.1         | Now     |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ---- | ------------------------- | ------------------------- | ------- |
| `cursive-null-record`       | GPOS 3: a covered glyph has neither anchor. Its record goes but it stays in the coverage, so later glyphs get a neighbour's anchors | `AC` | `1=0+600, 3=1@0,350+1496` | `1=0+1413, 3=1+1496`      | kept    |
| the same font               | and a pair that must not join does                                                                                                  | `AB` | `1=0+1413, 2=1+1340`      | `1=0+600, 2=1@0,350+1340` | kept    |
| `context-class-past-sets`   | GSUB 5 format 2: a glyph class is past the last rule set. The whole GSUB goes                                                       | `A`  | `26=0+1288`               | `1=0+1413`                | kept    |
| `chain-class-past-sets`     | GSUB 6 format 2: the same                                                                                                           | `A`  | `26=0+1288`               | `1=0+1413`                | kept    |
| `value-dangling-variation`  | A GPOS value record has a VariationIndex in a font without variations. The whole GPOS goes                                          | `A`  | `1=0+1563`                | `1=0+1413`                | kept    |
| `anchor-dangling-variation` | A GPOS anchor of format 3: the same                                                                                                 | `AC` | `1=0+600, 3=1@0,350+1496` | `1=0+1413, 3=1+1496`      | kept    |
| `base-reference-glyph`      | A BASE coordinate of format 2 names a glyph outside the subset (é, in a subset of U+0020-007E). BASE goes                           | none | BASE present              | no BASE                   | no BASE |
| `single-pos-long-coverage`  | GPOS 1 format 2 covers more glyphs than it has values. The bake keeps the whole font, or fails if a range or feature was asked for  | `A`  | `1=0+1563`                | no subset                 | refused |

A whole table went because `subset()` drops a table on any error its serializer did not record itself. It still does so
with BASE, which nothing here reads, so no bake fails for it.

None of these occurs in the repository's fixture fonts or in the system fonts of macOS, 385 files checked on 2026-12-24, and
the copy refuses none of them for its rules. The list is what the changes from 0.5.1 to 0.10.0 and their tests name, each
reproduced here. It is no proof that nothing else is lost. The two faults that did occur in a real font, Noto Sans CJK,
are corrected in the vendored copy, with a third found by reading: see `vendor/skera/GLYPH-FORK.md`.

## A later step: no subset of rules

Not decided. The program compiler could read the source font and tell which glyphs the program can reach from the
characters asked for. The bake would then keep these outlines and drop the font's own GSUB, GPOS and GDEF. That would
replace the subsetting of rules, and with it this page's faults, and the rule for what shaping takes apart or puts together
(`keep_what_shaping_draws` in the font baker's `source_font.rs`), which keeps a few glyphs too many.

## The lost warning

A bake that keeps a font it could not prepare says `LAYOUT_FEATURES_KEPT`. The Node host reports it. In a browser the
Worker sends it to the main thread, where `runtime-bake.ts` returns the font's bytes alone, so no application sees it.
Raster bakers' warnings end there too.

Nothing is decided: this would add to the public API. The route, about 12 lines:

- an optional `onWarning` on `RuntimeFontBakeRequest`, called by the Worker host for each warning of a result;
- `FontLoader` passes its own `onWarning`;
- the list is kept with the cached font, since a cache hit sends an empty one today and a second visit would be silent.
