---
type: Decision
title: 'A Unicode subset of a CFF font holds only the outlines of the glyphs it keeps'
description: 'The font baker subsets the CFF or CFF2 outline table of a Unicode subset itself and renumbers its glyphs; a table it cannot subset fails the bake, and there is no whole-face fallback or preparation mode.'
decision_status: Accepted
decided: '2026-12-02'
generated:
  by: process:docs-new
  at: '2026-12-02T00:55:24Z'
---

# A Unicode subset of a CFF font holds only the outlines of the glyphs it keeps

## Decision

- **What a subset holds.** A bake that names Unicode ranges (`--unicodes`, `unicodeRanges`) of a `CFF ` or `CFF2` face
  prepares a font whose outline table has charstrings only for the glyphs the subset keeps: `.notdef`, the glyphs its
  `cmap` maps, the glyphs its `GSUB` reaches from those under the kept layout features, and the base and accent of any
  `seac` composite among them. The artifact (shaping payload, glyph extents, every raster, and the `--outlines`
  payload) and the prepared source cover those glyphs and no others.
- **Glyph numbers.** The kept glyphs are renumbered in source order, as a TrueType subset's are. A face with a legacy
  `kern` table keeps source glyph IDs ([issue 18](../issues-0.2.0/18-subset-drops-legacy-kern.md)); its outline table
  then has an empty charstring for every glyph the subset does not reach.
- **How the table is written.** `font-baker/src/postscript_outlines.rs` moves whole objects. Charstrings are copied; the
  subroutines they call are renumbered and the others dropped, which changes only the operand of each call; the charset
  and FDSelect are rebuilt for the new glyph order; strings keep their numbers and the unused ones become empty;
  DICT entries keep their place and only offsets change. A table with renumbered subroutines is kept only if read-fonts'
  charstring evaluator reports the same path commands, stem hints, hint masks and width for every kept glyph of the
  subset as for its source glyph. When it does not, or a kept charstring uses anything outside the plain Type 2 grammar
  the renumbering reads (arithmetic or storage operators, `blend`, a computed subroutine number, a global subroutine
  calling a local one), subroutines keep their numbers, the unused ones become empty, and no charstring byte changes.
- **No fallback, no mode.** A bake of every code point (no `--unicodes`) copies the source outline table unchanged. A
  Unicode subset whose outline table cannot be read or rewritten fails with `SUBSETTING_FAILED`, the rule a bake
  that asked for `--unicodes` or `--layout-features` already follows when skera cannot serialize its layout tables
  ([layout feature decision](bake-layout-feature-selection.md)). There is no `allowWholeFaceFallback` option and the
  bake report gains no `preparation` mode: a subset bake either packages its range or fails. `LAYOUT_FEATURES_KEPT`
  remains the one warning, for a bake that asked for neither option.
- **No new dependency.** read-fonts (already linked) parses the INDEXes, charset and FDSelect and evaluates
  charstrings; the module owns a DICT entry splitter, the INDEX, charset and FDSelect writers, and the call finder the
  renumbering needs.

## Why

Justin, 2026-12-01: "Why does a CFF subset keep the whole font? We exposed the features; if we ask for an ASCII range we
should package that range."

skera 0.5.1 has no CFF, CFF2 or `kern` subsetter. [Issue 03](../issues-0.2.0/03-cff-unicode-subset.md) made CFF subsets
bake at all by retaining source glyph IDs and copying the whole outline table, and stated that the rasters then held
only the selected glyphs. They did not: every retained glyph ID still had an outline, so each raster baker drew all of
them ([issue 19](../issues-0.2.0/19-cff-subset-packages-whole-font.md) has the measurements). `glyph bake --unicodes
U+3042` on Noto Sans CJK JP prepared 15,981,356 of 16,467,736 bytes with 65,159 glyphs; its Bitmap 16 artifact was
22,561,792 bytes, its Slug artifact 194,911,736 bytes, and its MSDF bake failed with `ARITHMETIC_OVERFLOW`. The same
bakes are now 3,864 prepared bytes, 3 glyphs, and 3,992, 38,500 and 58,664 bytes of artifact.

Alternatives weighed:

- **Fail unless the caller opts in to the whole face** (PR #312, `allowWholeFaceFallback` and
  `preparation: 'subset' | 'whole-face-fallback'`). Honest, but it packages the whole font or nothing, and adds two
  public names for a state a real subset removes.
- **Empty the dropped charstrings and keep glyph IDs.** Correct and simple, and the first step taken here, but one
  kana of Noto Sans CJK JP then still carries 65,159 glyph IDs: about 1 MB of `hmtx`, `vmtx` and glyph extents in the
  shaping payload, 1.3 MB of Bitmap records, and two bytes per unused subroutine (57 kB for the 28,516 subroutines of
  the kanji Font DICT).
- **typst's `subsetter` 0.2.6** (MIT OR Apache-2.0, read from its source). Its README scopes it to PDF embedding and
  says the result will "most likely be unusable in any other contexts"; it exposes whole-font subsetting only, removes
  subroutines by inlining them, and converts CFF2 to TrueType outlines, which would change every CFF2 raster.
- **allsorts 0.17.0** (Apache-2.0, read from its source). A second font parser and shaping engine in the baker, with
  its own whole-font subset and CFF2 converted to CFF.
- **HarfBuzz.** Ruled out: the repository carries no HarfBuzz tool ([decision](remove-harfbuzz-tools.md)).

Renumbering glyphs needs the glyphs skera kept, which skera does not report. They are read back from a subset that
retains glyph IDs (its `cmap` and the closure of its `GSUB`, computed with the read-fonts calls skera uses), and a
second, renumbered subset is accepted only when its glyph count equals that set and every code point maps to the
glyph standing where its source glyph does; otherwise the retained-ID subset is used. A charstring is an external
program, so the one transformation applied to them, the call operands, is checked against the evaluator on every
bake instead of trusted.

Evidence: the Rust tests in `postscript_outlines.rs` and `source_font.rs` (name-keyed, CID-keyed, synthetic CFF2 and
`seac` tables, corrupted tables) and `tests/integration/cff-subset-bake.test.mjs` (size ceilings; placement and
rasters equal to a bake of the whole font and to HarfBuzz's subset). With HarfBuzz 14.4.0 run outside the
repository, `hb-subset` of each prepared subset equals `hb-subset` of the source for the same code points byte for
byte.

## Consequences

- A CFF or CFF2 Unicode subset's glyph IDs are no longer the source's, as was already true of TrueType subsets. Glyph
  IDs read from one bake must not be used with another bake of the same font.
- Preparation runs skera two or three times for such a subset (about 40 ms for Noto Sans CJK JP in the baker Wasm).
- `font-baker.wasm` grows from 1,189,046 to 1,247,707 bytes (gzip -9: 437,027 to 459,530). The shaper is unchanged.
- The Japanese showcase fixture stays the frozen `hb-subset` 13.0.0 file; the statement in
  [remove-harfbuzz-tools](remove-harfbuzz-tools.md) that the baker cannot produce an equivalent subset no longer
  holds: the baker's own subset for the same code points is 37,440 bytes against the fixture's 38,092.
- Supersedes the "Chosen fix" of issue 03 and the approach of PR #312.
- Open: unused strings and Font DICTs keep their numbers (800 to 1,200 bytes over `hb-subset` on the measured
  subsets); a subset of a face with a legacy `kern` table still pays for retained glyph IDs; `--outlines` still
  refuses CFF2.
