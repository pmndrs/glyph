---
type: Plan
title: Joining the shaper VM and the flat engine for 0.3.0
description: What called HarfRust and read-fonts at run time, what answers each now, who covers each part of the public API, and the ordered steps to one runtime with the proof of each.
status: draft
sources:
  - id: shaping
    resource: ../../../packages/glyph/rust/shaper/src/shaping.rs
    title: The one way into the shaping core
  - id: flat-engine
    resource: ../../../packages/glyph/rust/shaper/src/engine/state/flat.rs
    title: The flat paragraph engine
  - id: stand-in
    resource: ../../../packages/glyph/rust/shaper/src/engine/state/flat/stand_in.rs
    title: Where the flat engine answers a root's updates today
  - id: font-baker
    resource: ../../../packages/glyph/rust/font-baker/src/sfnt.rs
    title: What a baked font carries
generated:
  by: process:integration-lane
  at: '2026-12-23T00:00:00Z'
---

# Joining the shaper VM and the flat engine for 0.3.0

Branch `spike/integration-0.3`: the flat engine at `a66025c57` with the VM at `5fd2c5a51` merged in.

## What asked HarfRust or read-fonts at run time

All of it went through `shaping.rs`, except ligature carets.

| Question                                            | Asked by                                         | Answered now by                                                   |
| --------------------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------- |
| Glyphs, clusters, positions, flags                  | main shaping, edit windows, line edges, ellipsis | `program::shape`, with the starts of graphemes as clusters        |
| Which characters a font lacks                       | fallback in both engines, by glyph 0             | the same: glyph 0 in the output                                   |
| Plan for script, language, direction, features      | every shaping call                               | `program::Plan::new`, cached by the same key                      |
| Language tags                                       | plan keys                                        | our own `language_tags`, unchanged; HarfRust only in its test     |
| Feature ranges                                      | styled spans                                     | `Text::ranges`                                                    |
| Whether text may be cut or joined at a place        | line breaks, edit windows, splices               | the three flag bits, same numbers as before                       |
| Whether a legacy `kern` table could match           | edit windows                                     | `Run::kern_table`                                                 |
| Ascender, descender, line gap, em, cap and x height | registration                                     | `Program::facts`                                                  |
| Glyph count                                         | registration                                     | the extents table; a program can name glyphs a font does not have |
| Glyph boxes for marks without anchors               | a callback over the baked extents                | boxes inside the program, for the fonts that need them            |
| Ink bounds                                          | layout and publication                           | the baked extents table, unchanged                                |
| Ligature carets                                     | caret queries, from `GDEF`                       | `Program::ligature_carets`; contour points are resolved at bake   |
| Variation axes                                      | nobody: variable fonts are refused when baking   | `Program::set_position` exists; no API                            |
| Vertical metrics                                    | nobody                                           | `Program::vertical_metrics` exists; no API                        |

Nothing is missing in the VM for what the API offers today.

**Code without a caller since then:** the shaping adapter for HarfRust, its fast path for simple text with the module in
`vendor/harfrust`, `read_font`, the `GDEF` reader, and 32,768 reserved buffer entries. HarfRust stays as a
dev-dependency for one test of language tags.

## The public API: who covers it

"Flat" means drawn from the flat engine; "retained" means only today's engine has it. The VM shapes for both.

| Part of the API                                                                  | Today                                                            |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `text`, `replace()`, spans                                                       | flat                                                             |
| `font`: one, a stack, on a span; fallback                                        | flat                                                             |
| Size, line height, letter and word spacing, language, direction, features        | flat; features and languages answered by the VM                  |
| Colour, opacity, outline, shadow, decorations, material                          | flat                                                             |
| `wrap`, exact `width`                                                            | flat                                                             |
| No `width`, `at-most`, any `height`                                              | retained                                                         |
| `maxLines`, `overflow`, `align`, `justify`, indents, spacing, columns, `dropCap` | retained                                                         |
| `flow`: regions, clips, exclusions                                               | retained                                                         |
| `measure()`, `constraints.anchor`                                                | retained                                                         |
| `glyphs()`, `readGlyphs()`, `measureGlyphs()`, `split()`                         | retained                                                         |
| `caret()`, `hitTest()`, `move()`, `boundary()`, `rangeRects()`                   | retained; ligature carets from the VM                            |
| Several texts in a root, `order`, `TextGroup`                                    | retained                                                         |
| One missing glyph for all fonts                                                  | nobody; designed in `flat-missing-glyph.md`                      |
| Three                                                                            | draws flat                                                       |
| TypeGPU, PixiJS 3D                                                               | retained; flat's records need the changes in the record contract |
| Fonts baked ahead of time                                                        | the baker, step 2                                                |
| Fonts baked in a worker at run time                                              | the same baker in Wasm, step 2                                   |
| Fonts baked by earlier versions                                                  | nobody: an error that asks for a new bake                        |
| Variable fonts, Apple tables                                                     | refused by the baker today; the VM shapes both                   |

## Steps

1. **First text.** Done. Inter, Amiri and Noto Sans Devanagari, drawn by Three on WebGPU from the flat engine with the VM.
   Proof: 0 pixels differ from `origin/main`, before and after an edit; the module links neither HarfRust nor read-fonts.
2. **The baker writes programs.** The shaping view of `PMNDRS_font` holds the program, format `glyph-program`, and the
   provenance names the program's version, which is the only one a runtime reads. The shaping fingerprint goes on naming
   the source tables, so an atlas does not depend on the compiler's version. An old file is refused with the advice to
   bake its source again: its tables lack the outlines that boxes for marks are measured from.
   Left to do: a 0.3 guide and a `rebake-fonts` rule for it in `src/node/migrate.ts`, which knows only 0.1 to 0.2; and the
   documents of the old format, `extensions/PMNDRS_font/` (whose copy of the schema goes, the package has the real one),
   `shaping-data-contract.md`, `version-contract.md`.
   Proof: raster bytes unchanged in every fixture; Node suites.
3. **Difficult fonts.** A variable font at its default position, a font with Apple tables, Noto Sans CJK, a colour font's
   outlines, a stack of fallback fonts. Proof: drawn, and each line against HarfBuzz 15.2.0.
4. **Flat answers alone.** The engine's update hands text, styles and constraints to the flat paragraph, and the retained
   pipeline does not run for that root. What flat lacks is an error. Proof: the retained engine's work counters stay
   at zero; pictures as in step 1. From here on speed can be measured, native and Wasm.
5. **Several texts in a root.** Shared lanes in the publisher. Nearly every scene needs it.
6. **`measure()` and the width modes**, then glyph reads, caret, hit test and ranges; with the flat agent, who builds the
   layout features. React, Vue and bounding boxes wait for `measure()`.
7. **TypeGPU and PixiJS 3D** read flat's records, as the record contract lists.
8. **Delete**, each part once its last users have something else:
   - The adapter's lanes (`shaping::Lanes`): when `ShapeArena` can read `Run`.
   - `vendor/harfrust` (37,890 lines) and `vendor/harfrust-parity`. Users: the shaper's tests of language tags and
     `resized_window_tests.rs`; `scripts/generate-language-tag-data.mjs`, which reads its tag table; font-baker's
     `oracle` feature with `generate-shaping-oracle.rs`, for the end-to-end tests of the baker; the VM crate's
     `tests/{program,splice,differential,aat}.rs` and `bench/`; `scripts/{check,test,test-harfrust-fork}.mts` and CI;
     the paragraph contracts in `benches/scripts`. Tests that ask it for glyphs can ask HarfBuzz 15.2.0.
   - The old port in the VM crate (`src/vm`, `src/shape.rs`, about 17,600 lines). Users: the compiler, for Unicode
     properties, categories, vowel constraints and glyph digests; a test in `program/unicode.rs`; the crate's
     differential tests. The tables the compiler needs move first.
   - Retained publishing (about 13,600 lines), then retained layout (about 20,200), as the table above empties. What flat
     borrows moves out first: `LineCursor`, `layout_next_line_integer_facts`, line extents, cluster flags,
     `apply_opacity`, `same_decoration_group` and the sRGB table.
     Order: `vendor/harfrust` and `harfrust-parity` first, with the language tag table moved out and the tests that ask
     HarfRust given frozen HarfBuzz results; then the old port, after the VM's faults; then the retained engine.
     Proof: the suites, the size of the module, net lines.

## Baked files against original fonts

`font-baker/tests/shaping.rs` bakes the 17 test fonts, whole with every feature and as a subset with the usual ones, and
compares the program in the file with HarfBuzz 15.2.0 on the original font (frozen results, no library needed). It is red
in two places:

- Noto Sans CJK: skera 0.5.1 drops a single substitution whose delta wraps at 65,536 (`gsub/single_subst.rs`, line 65:
  the sum is not cut to 16 bits), so `calt` loses the wide Korean space. With that one cast added in a scratch copy, all
  requests of this font are right.
- Inter, one request in Arabic, which the font does not have: the direction fault of the VM.

It leaves out what files do not promise: characters the font lacks, features that are not kept, and in a subset the
figure and punctuation spaces (U+2007, U+2008). Those are as wide as a digit and a point, and a subset without these has
the wrong width, whichever subsetter makes it. Likewise a subset shows the parts of `í` when it lacks the composed letter.

## A question: the compiler in place of the subsetter

Could the compiler take the original font, the wanted characters and features, and write only the rules they reach, with
the new glyph numbers? Yes. Nothing is decided and nothing is written.

**What the compiler has.** Every lookup as sets and maps of glyphs, and `follow`, which finds the glyphs substitutions
lead to. `follow` serves boxes for marks and takes too many: it ignores context, and the features asked for. Ligatures
count as reached by their first glyph alone. The characters and features a bake keeps are not inputs yet.

**What it needs.**

| Part                                                                                            | Lines, about |
| ----------------------------------------------------------------------------------------------- | -----------: |
| Characters and features as inputs                                                               |           40 |
| A closure that asks for all glyphs of a ligature and follows the lookups of kept features only  |           80 |
| Leaving out and renumbering in lookups, kerning, attachment, classes, metrics, boxes and carets |      200–300 |
| The same for Apple's tables, with their state machines                                          |       80–150 |
| The list from new to old glyph numbers as an output, and its use by the baker                   |           60 |
| Gone from `source_font.rs`                                                                      |   about −200 |

So 260 to 430 more lines on balance, as long as raster bakers go on reading a prepared font.

**What skera would still do.** Cut out `glyf`, `loca`, `hmtx`, `cmap` and `post` for the raster bakers and for files that
carry outlines. It would no longer see `GSUB`, `GPOS`, `GDEF`, `kern`, or Apple's tables. If raster bakers read the
original font by the list of glyphs, skera is left with outlines carried in the file, for which a `glyf` cutter with
composites is about 150 lines; skera, its 21,900 lines and its part of `font-baker.wasm` could then go.

**Which workarounds go.** In `source_font.rs`: the copy of `kern`, keeping glyph numbers because of it, finding the kept
glyphs from a first subset (`reachable_glyphs`), and the second subset that is checked against it (`renumbers_to`).
`postscript_outlines.rs` (1,525 lines without tests) stays: skera cannot cut `CFF `, and neither would the compiler. Its
renumbering of subroutines only saves bytes. It goes when raster bakers read the original and files carry no `CFF `.

**What it gains.** No second library's faults in shaping; widths of U+2007 and U+2008 that are right without digits; one
answer to which glyphs are reached; variable fonts and Apple's tables, which skera drops, in subsets.

**Rules that skera 0.5.1 loses without a word.** Cursive attachment with a covered glyph that has no anchors, context rules
with a glyph class past the last rule set, references to variations that are not there, and `BASE`. No fixture and none of 237 system
fonts has them. Seven small fonts with text and HarfBuzz's answers are kept for the test of this change
(`glyph-scratch/skera/rules/LOST-RULES.md`). A compiler that reads the original never meets them.

**Who reads `GSUB`, `GPOS`, `GDEF`, `kern` and `BASE` once HarfRust is gone.** Only the compiler, the list of a font's features
(`layout_features.rs`, which already reads the original) and the closure. `shaping_fingerprint` hashes them, to bind rasters
to a font; it would hash the program's source tables of the original or the kept glyphs instead. The runtime, the raster bakers and
the outline view do not read them.

**What it saves.**

| Where                                            | Bytes                                                                                                         |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| Baked files                                      | none: they carry the program and, if asked, `head`, `maxp` and the outlines, never the layout tables          |
| The prepared font, which only bakers see         | its layout tables; whole, they are 109 of Inter's 412 kB, 92 of Amiri's 431 and 225 of Noto Sans CJK's 16,468 |
| `font-baker.wasm`, skera's layout code           | 136 kB raw, about 40 kB Brotli by itself                                                                      |
| `font-baker.wasm`, the rest of skera, if it goes | 215 kB raw, about 62 kB Brotli by itself, less the `glyf` cutter that replaces it                             |

The sizes are of functions sorted by name in a build with names, 2,437 kB. read-fonts' layout code (144 kB) stays, because the compiler
uses it. The 260 to 430 lines above come back out of the first 40 kB.

**How the kept glyphs are found.** Start with `.notdef`, the glyphs of the kept characters, and those of their variation
sequences. Add what the substitutions of the kept features and all scripts make of them, until nothing is added: read-fonts has this as
`Gsub::closure_glyphs`, which `reachable_glyphs` already calls on the subset. Called on the original with the kept features it needs no
first subset. Then add the parts of composites, `seac` accents and colour layers, for drawing only. The `follow` of the
compiler is no longer needed for this.

**What newer skera costs.** 0.10.0 cuts the wide Korean space right, but makes the browser's baker 80 kB Brotli larger
(355,817 to 436,205 bytes). 0.5.1 with the missing cast costs 0.3 kB. Neither can cut `GSUB` of the whole Noto Sans CJK, so a
bake of every character still takes the source font.

**Widths of spaces.** The VM reads the widths of a digit and a point while it shapes (`spaces()` in `machine.rs`), so a
subset without them needs both widths written by a compiler that sees the original font.

**Risk: medium.** A closure that is too small loses a glyph, which is worse than a lost rule, and context makes this easy
to get wrong. Taking too many is safe and costs atlas space. Numbers may differ from skera's, so rasters of subset
fonts would change once; whole fonts keep theirs. The check above covers it, at every step.

**Advice.** For 0.3 skera stays; the owner chooses which version. Do this after the old
port is deleted, when the compiler has one output and not two; first with the numbers skera gives, which moves
shaping to the original font alone, then with our own.

## Rules while both engines are here

- The `flat` Cargo feature is the only switch, and goes with the retained engine.
- A reference file that changes is explained by its cause, one by one.
- Random edits against a fresh layout run on the VM, since both engines shape with it.

## Scenes where flat answers alone

Seven texts on one canvas: Latin, Arabic right to left, Devanagari, a stack of six fonts with mixed scripts, Japanese, rich
spans with decorations, small caps, and marks with missing glyphs; outline and shadow in MSDF. Then five edits: text, two
widths, size and colour, and an emptied text. Slug, MSDF and bitmap on WebGPU and WebGL2 give 36 pictures, and each one is
byte for byte that of the retained engine in the same module. Each setting flat lacks fails with its name; `anchor` fails as
`measure()`, which it needs.

Not covered: variable fonts, which the baker refuses, and colour fonts, which the renderers do not draw.

## Sizes

Production build at `b5fe84faa`, in bytes. The last two are experiments: branches that only the retained engine takes were
cut out by hand.

| Module                                                                                  |       Raw |  Brotli |
| --------------------------------------------------------------------------------------- | --------: | ------: |
| Before: the retained engine with HarfRust                                               | 1,335,790 | 424,166 |
| The retained engine with the VM                                                         | 1,139,411 | 377,269 |
| Now: both engines with the VM                                                           | 1,282,497 | 426,108 |
| Flat and the VM behind today's host path, 54 exports, those for reads answer "not here" |   770,998 | 247,963 |
| Flat and the VM alone: fonts, codecs, one text, edits, publication; 19 exports          |   560,215 | 177,302 |

The VM saves 46,897 bytes of Brotli, and flat adds 48,839, which is why the module is a little larger than before. No code of
HarfRust or read-fonts is linked.

### What the core consists of

Each part is compressed by itself, so the sum, 174,553, is not that of the module. Code is sorted by function name, and a
function that was inlined counts where it went.

| Part                                                     |     Raw | Brotli |
| -------------------------------------------------------- | ------: | -----: |
| VM: shaping                                              | 104,668 | 38,951 |
| VM: loading a font                                       |  44,617 | 16,995 |
| Flat: styles, fallback, edits, lines                     |  93,710 | 34,262 |
| Flat: placement, publication, draws, decorations         |  48,471 | 19,160 |
| Unicode code: direction, scripts, line breaks, graphemes |  47,221 | 18,779 |
| Tables, nearly all of them Unicode data                  | 139,639 | 21,841 |
| Shaping adapter, language tags, registration             |  21,513 |  7,997 |
| Codecs                                                   |  21,510 |  6,891 |
| Transport and host calls                                 |  19,101 |  6,998 |
| Allocator, sorting, drops, other                         |  12,231 |  2,679 |

### What the missing parts may cost

"Today" is the code of the retained engine for the same job, compressed by itself. The estimate for flat is a judgement, not a
measurement: it assumes that flat reuses its own lines and records.

| Missing part                                                    | Today, Brotli | Estimate for flat |
| --------------------------------------------------------------- | ------------: | ----------------: |
| A narrow reader of updates and batches, straight into flat      |        26,320 |       6,000–9,000 |
| Several texts in a root, order                                  |    in no part |       3,000–5,000 |
| `measure()`, `anchor`, intrinsic widths                         |        10,811 |       4,000–8,000 |
| `align`, `justify`, `maxLines`, `overflow`, indents, `dropCap`  |    over 4,400 |       4,000–6,000 |
| Columns, regions, exclusions                                    |        22,999 |      8,000–15,000 |
| Caret, hit test, movement, word and sentence boundaries, ranges |        19,183 |     12,000–19,000 |
| Glyph reads and copies                                          |    over 5,687 |       4,000–8,000 |
| **Sum**                                                         |               | **41,000–70,000** |

With the core that is 218 to 247 kB, so **200 kB does not hold** without cuts of 18 to 47 kB.

### What could shrink

| Candidate                                                          | Brotli in it today                                                           |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| Unicode tables as run lengths, expanded at load                    | saves about 6,000; costs 128 kB of memory and 0.3 ms (`flat-engine-size.md`) |
| `unicode-bidi`, replaced by a resolver over our own lanes          | 7,575                                                                        |
| Variable fonts in the VM, which the baker refuses today            | 4,421                                                                        |
| State machines of Apple's tables, likewise                         | 4,145                                                                        |
| Checking a codec at run time, instead of when the package is built | 3,710                                                                        |
| Doubled ideographs moved into fonts, `b8735ada0`                   | saves 1,900                                                                  |
| What drops retained state, gone with the retained engine           | 1,127                                                                        |

The whole list is at most 29 kB, and leaving out variable fonts or Apple's tables would take back what the VM was built for. The
other way is a second module for reads, loaded when a text is first asked for a caret: 12 to 19 kB would leave the startup module.
