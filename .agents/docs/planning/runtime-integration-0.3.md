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
  - id: flat-root
    resource: ../../../packages/glyph/rust/shaper/src/engine/state/flat/root.rs
    title: How a root of the flat engine reads its updates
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
| `measure()`                                                                      | flat; an inspection view at the same time is retained            |
| `constraints.anchor`                                                             | retained                                                         |
| `glyphs()`, `readGlyphs()`, `measureGlyphs()`, `split()`                         | retained                                                         |
| `caret()`, `hitTest()`, `move()`, `boundary()`, `rangeRects()`                   | retained; ligature carets from the VM                            |
| Several texts in a root, `order`, `TextGroup`                                    | flat                                                             |
| One missing glyph for all fonts                                                  | nobody; designed in `flat-missing-glyph.md`                      |
| Three                                                                            | draws flat                                                       |
| TypeGPU, PixiJS 3D                                                               | retained; flat's records need the changes in the record contract |
| Fonts baked ahead of time                                                        | the baker, step 2                                                |
| Fonts baked in a worker at run time                                              | the same baker in Wasm, step 2                                   |
| Fonts baked by earlier versions                                                  | nobody: an error that asks for a new bake                        |
| Variable fonts, Apple tables                                                     | refused by the baker today; the VM shapes both                   |

### What flat still refuses

In a root of its own flat passes nothing on: a missing option or call is an error with its name.

| Option                                                     | Works     | Missing                                                      |
| ---------------------------------------------------------- | --------- | ------------------------------------------------------------ |
| `constraints.width`                                        | `exact`   | `at-most`, no width                                          |
| `constraints.height`                                       | none      | `exact`, `at-most`                                           |
| `align`                                                    | `start`   | `center`, `end`, `justify` with `lastLine`; along the height |
| `overflow`                                                 | `visible` | `clip`, `ellipsis`                                           |
| `maxLines`, `firstLineIndent`, `spaceBefore`, `spaceAfter` | unset     | set                                                          |
| `columns`, `dropCap`, `flow`, inline objects               | unset     | set                                                          |

Calls: `caret`, `hitTest`, `move`, `boundary`, `rangeRects`; `glyphs`, `readGlyphs`, glyph origins, `split`. An update that asks
for `measurement` or `layout-inspection`, and a preparation that asks for `layout-inspection`, fail as `semanticViews`.

Three pieces of work: the lines (the first table's upper half), in the flat agent's line plan; the calls, whose costs are
written down before their code; then columns, flow, drop caps and inline objects.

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
4. **Flat answers alone.** `flat/root.rs` reads a root's updates and preparations off the wire and applies them to its flat
   paragraph; the retained engine does not know that root. The edited range is the one the host states, no text is compared,
   and there is one copy of the text and of the styles. The host moves the ranges of spans, so every edit resolves the
   styles again. What flat lacks is an error. After an error in a preparation the paragraph is empty and draws nothing until
   its host states it anew; a failed update loses the root until its reset, as before. Proof:
   `a_flat_root_follows_the_wire`; pictures as in step 1. From here on speed can be measured, native and Wasm.
5. **Several texts in a root.** Done, but for texts that mix fonts: they are more draws than today until each font has its
   table.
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
     Order: `vendor/harfrust` and `harfrust-parity` first (the shaper crate no longer uses HarfRust, not even in tests), with the tests that ask
     HarfRust given frozen HarfBuzz results; then the old port, after the VM's faults; then the retained engine.
     Proof: the suites, the size of the module, net lines.

## Tests that are red on purpose

| Test                                                                                     | Cause                                                      | Green with                                         |
| ---------------------------------------------------------------------------------------- | ---------------------------------------------------------- | -------------------------------------------------- |
| `layout_oracle`, 163 of 164 quick cases, 610 of 611 in full                              | mostly flags at glyphs, see below; 54 not in the table yet | new references, recorded once every cause is known |
| VM crate: `differential::other_fonts` (23 texts of Noto Sans CJK, one of Dancing Script) | the old port against the fork                              | goes with the old port                             |

At 7622ac513, 163 of the 164 quick cases differ, and 610 of all 611. The flat branch had 109 before it took that merge, so 54
are new. Their causes are being named on `spike/named` and are not in the table yet. Between the two builds these lanes differ:
the smallest and largest width (one float step in the cases looked at), words of `wire.publication`, and
`gpu.session_placement` with `placement_slot`. No references are recorded until each has a cause.

Not run on ba9660376, because that red test ended the script: the VM crate and its oracle, the 11 small crates, the HarfRust
fork, the MTSDF kernel check and the baker's end-to-end tests. They run first, before the next change of code.

The 110 cases counted before that merge, by cause:

| Cases | Cause                                                                                                                                  |
| ----: | -------------------------------------------------------------------------------------------------------------------------------------- |
|    48 | HarfRust misses marks "unsafe to concatenate"; HarfBuzz 15.2.0 agrees with the VM at every one                                         |
|    47 | also marks where the VM is more careful than HarfBuzz, among them `mech-turned-leaf` (two glyphs: one like HarfBuzz, one more careful) |
|    12 | characters without a glyph, where the VM leaves out marks that HarfBuzz sets; nothing is drawn there                                   |
|     3 | `feature-fallback-three-fonts`, `label-mixed-bidi-256-start`, `para-mixed-bidi-start`: digits decide the direction of a run            |

Only `para-mixed-bidi-start` draws something else, and no reference is recorded for it while it is worse.

`para-mixed-bidi-start`: "? 100%" is shaped with script `Hebr`. Digits decide the direction of such a run, so "? " cut from
them would be turned around. The VM flags that cut as unsafe, HarfBuzz 15.2.0 does not. The retained engine then drops the line
break between them, since it corrects unsafe breaks only where all of the text runs left to right. Flat shapes both sides anew.

## Baked files against original fonts

`font-baker/tests/shaping.rs` bakes the 17 test fonts, whole with every feature and as a subset with the usual ones, and
compares the program in the file with HarfBuzz 15.2.0 on the original font (frozen results, no library needed). It is red
for one font, Noto Sans CJK, in 13 requests: skera 0.5.1 drops a single substitution whose delta wraps at 65,536
(`gsub/single_subst.rs`, line 65: the sum is not cut to 16 bits), so `calt` loses the wide Korean space. With that one cast
added in a scratch copy, all requests of this font are right.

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
(`lost-layout-rules.md`, on `fix/skera-delta`). A compiler that reads the original never meets them.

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

### What the cuts have saved

Measured on the whole module with both engines, one after the other.

| Cut                                                                                                |       Raw |  Brotli | Saves |
| -------------------------------------------------------------------------------------------------- | --------: | ------: | ----: |
| Before                                                                                             | 1,275,405 | 423,946 |       |
| The codec check left the engine, and one walk finds what a program reads                           | 1,270,625 | 422,684 | 1,262 |
| The VM's doubled ideographs in the fonts that have them (`8e381f05e`), and what was merged with it | 1,267,652 | 420,410 | 2,274 |
| Languages in the font                                                                              | 1,260,349 | 416,846 | 3,564 |

**A part compressed by itself does not say what its removal saves.** The codec check was estimated at 3,700 that way and saved
965: two thirds of it was the analysis of dependencies, which stays. The language table was estimated at 3,293 and saved 5,001,
of which the matcher in the VM takes back 1,437. So the estimates below are measured by removal where that is possible.

**The codec check.** No public call takes the bytes of a codec. Every codec, ours or an app's, is a descriptor that `compileCodec`
turns into bytes, and that refuses a broken one with an error that names the fault. So our own and those of an app need not be
told apart. 900,000 random descriptors gave the same answer in the engine and in the compiler but for numbers in fields that an
operation does not read, which the compiler now refuses too.

**Languages.** The compiler writes the rules of HarfBuzz 15.2.0 that lead to the systems a font has, and the VM reads them. The
programs of ten test fonts change by −11 bytes to 2.5 kB: −11 for Fredoka, 250 for Inter, 312 for Source Serif, 357 for Dancing
Script, 955 for Amiri, 2,519 for Noto Sans CJK, which has the rules for all Chinese languages. Systems whose lookups equal the
default ones after the subset are left out. The CJK showcase font keeps 2,531: its five systems have different `locl` lookups.
Names of languages are read in small and capital letters. Two differences from HarfBuzz are on purpose: retired names such as
`zh-min` and `no-bok` are known with a region or script behind them too, where HarfBuzz takes `zh-min-nan-tw` for
Minangkabau; and for a language of three letters with another behind it (`hak-yue-tw`), which does not exist, not every rule is
kept.

### Compiling for size

The module is compiled for speed throughout (`opt-level` 3). Instructions per piece of work, in Node and with flat alone,
in thousands; the host's JavaScript is counted too, so the engine's own share grows by more than it says. The last column is
the retained engine at level 3, with the VM.

|                                       |   all 3 |  VM `s` | VM 3, rest `s` | all `s` | all `z` | retained |
| ------------------------------------- | ------: | ------: | -------------: | ------: | ------: | -------: |
| Both engines, Brotli                  | 422,981 | 416,505 |        387,011 | 381,660 | 363,112 |          |
| Flat behind today's host path, Brotli | 247,963 | 241,858 |                | 229,193 | 221,921 |          |
| Flat core, by parts, Brotli           | 180,923 | 174,576 |                | 168,488 | 163,678 |          |
| First layout, Latin                   | 113,079 |    −0 % |           +2 % |    +2 % |    +8 % |  120,594 |
| First layout, Arabic                  | 123,925 |    +1 % |           +3 % |    +4 % |   +12 % |  136,135 |
| First layout, CJK                     | 124,257 |    −0 % |           +3 % |    +3 % |   +10 % |  123,219 |
| Width changed, Latin                  |   2,244 |    −0 % |           +4 % |    +4 % |   +11 % |    6,084 |
| Width changed, Arabic                 |   5,898 |    −1 % |          +12 % |   +16 % |   +46 % |   10,412 |
| Edit, Latin                           |   8,714 |    +4 % |          +11 % |   +16 % |   +60 % |   14,344 |
| Edit, Arabic                          |  16,310 |   +11 % |           +6 % |   +20 % |   +63 % |   25,370 |
| Edit, CJK                             |   5,289 |    +0 % |          +14 % |   +15 % |   +56 % |   19,527 |

Instructions are not time. D-242 had measured 22 to 98 % for the old shaper at size levels, in time.

- `s` for everything saves 12,400 of the flat core, and stays below the retained engine in every row but the first layout of
  CJK. That row counts storage which flat alone still reserves for the retained engine.
- `s` for the VM crate alone needs no work and saves half of that, 6,300. It costs nothing where width changes and up to 11 % on edits.
- `z` is out: an Arabic edit becomes slower than today.
- Cargo sets the level for a crate. At `s` the crates `unicode-*` grow the module by 600, so what is a crate already offers nothing else.
  Loading fonts (17,002 by itself), reading codecs and transport run once, but would have to move into crates first. By the
  figures for the whole VM crate, that would save about 2,000 for loading: a guess.

- `rust/unicode` at `s` makes the core 816 larger, so it stays at 3.

**Proposed:** nothing now. Once the missing parts are in,
choose between `s` for the VM and `s` for all by time in Node and Chromium, if the module is over 200 kB without it.

### What the core consists of

Each part is compressed by itself, so the sum, 180,923, is not that of the module. Code is sorted by function name, and a
function that was inlined counts where it went.

| Part                                                           |     Raw | Brotli |
| -------------------------------------------------------------- | ------: | -----: |
| VM: shaping                                                    | 104,668 | 38,961 |
| VM: loading a font                                             |  44,617 | 17,002 |
| Flat: styles, fallback, edits, lines                           |  93,710 | 34,262 |
| Flat: placement, publication, draws, decorations               |  48,471 | 19,160 |
| Unicode code: direction, scripts, line breaks, graphemes       |  47,221 | 18,779 |
| Tables                                                         | 153,420 | 28,181 |
| Calling the VM, registering fonts, bindings, stacks and codecs |  21,513 |  7,997 |
| Codecs: checking, decoding, running                            |  21,510 |  6,891 |
| Transport and host calls                                       |  19,101 |  7,011 |
| Allocator, sorting, drops, other                               |  12,231 |  2,679 |

### The tables, one by one

As they were before `rust/unicode`. Of these seven only the file of that crate is left, 27,103 raw, and sRGB. See below.

| Table                                    |    Raw | Brotli | Who reads it                                    | Who else knows it                                           |
| ---------------------------------------- | -----: | -----: | ----------------------------------------------- | ----------------------------------------------------------- |
| Scripts and script extensions            | 37,370 |  4,299 | flat, to cut runs                               | nobody                                                      |
| Line break classes                       | 31,008 |  3,795 | line breaks                                     | nobody: browsers have no line break API                     |
| Bidi classes and brackets                | 19,296 |  1,768 | direction                                       | the VM mirrors brackets, from a table of its own            |
| Graphemes, words, sentences, emoji       | 36,048 |  3,420 | graphemes: the VM's clusters; the rest: reads   | `Intl.Segmenter`, by the browser's Unicode version          |
| Joint table of the four above, for speed | 11,016 |  3,278 | the fast path                                   | follows from the four, so it can be worked out at load      |
| Language tags                            |  5,117 |  3,293 | the adapter, to choose a font's language system | the baker: a font needs only the tags of the systems it has |
| The VM's `unicode.bin`                   | 15,879 |  6,521 | shaping: marks, digits, joining, compositions   | partly the four above; the lab works on a smaller form      |
| sRGB to linear                           |  1,024 |    963 | colours                                         | arithmetic at load, if the result stays equal               |

**Measured**, Brotli, data without the code that unpacks it. The five tables of layout and segmentation and the VM's file
take 23,081 today.

| Form                                                                                                                                            |    Raw | Brotli |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | -----: | -----: |
| Each property as run lengths, the VM's file as it is with `b8735ada0`                                                                           | 38,339 | 12,120 |
| One file for all: a column for scripts and their extensions, one for the ten other properties together, with 347 different rows; mirrors, pairs | 28,319 |  9,878 |

**Built** as `rust/unicode`: layout, segmentation, the VM and its compiler read one table, which is unpacked when something first
asks. The core lost 10,278 of Brotli and 109,268 raw. One generator (`scripts/generate-unicode-data.mjs`) replaces six files. Time to unpack
is still to be measured in Node and Chromium. The bakers now carry the columns of layout too.

Against the old tables every character has the same answers in layout and segmentation. The dense path decides the script of 38
more characters by itself. In shaping two answers changed, both to those of HarfBuzz 15.2.0: U+10ED9 to U+10EEE join, and U+1F1AE,
U+1F7DA, U+1F7DB and U+1F7F1 to U+1F7FF are no pictographs.
The VM follows Unicode 18, as HarfBuzz 15.2.0 does, and layout
follows 17, so they keep columns of their own. Words and sentences are about 1,500 of it.

**Only the scripts of the loaded fonts.** For Latin, Greek, Cyrillic, Arabic and Hebrew alone, line breaks, bidi and
segmentation would take 3,325 instead of 5,847 as separate files. But lines of text without a font would then break elsewhere
than with one, and loading a font would change them. Not proposed.

**The browser.** It can answer for words and sentences, not for line breaks or direction. Its answers differ: Unicode versions
follow the browser's release, engines may cut Thai, Khmer and Chinese words with different dictionaries, and may change rules
of UAX #29. Graphemes must stay ours in any case, since the shaped clusters are made of them, and a caret between another
engine's graphemes could stand inside a glyph. The gain is about 1,500 of tables and, by judgement, under 2,000 of code. Text would
no longer be the same everywhere, so this is not proposed either.

### What the missing parts may cost

"Today" is the code of the retained engine for the same job, compressed by itself, and its lines without tests. The estimate for
flat is a judgement, not a measurement.

| Missing part                                                    | Lines | Today, Brotli | Flat has already                                                    | Estimate for flat |
| --------------------------------------------------------------- | ----: | ------------: | ------------------------------------------------------------------- | ----------------: |
| Several texts in a root, order                                  | 4,035 |    in no part | owners in every record; one publisher holds one text                |       3,000–5,000 |
| `measure()`, `anchor`, widths that depend on the text           |   670 |        10,811 | line widths and heights; it must lay out without publishing         |       4,000–8,000 |
| `align`, `justify`, `maxLines`, `overflow`, indents, `dropCap`  |   469 |    over 4,400 | hung spaces, line ends shaped anew, segments that move by their row |       4,000–6,000 |
| Columns, regions, exclusions                                    | 3,112 |        22,999 | lines that stop at a width; it knows one box                        |      8,000–15,000 |
| Caret, hit test, movement, word and sentence boundaries, ranges | 3,535 |        19,183 | clusters, levels and visual order                                   |     12,000–19,000 |
| Glyph reads and copies                                          |   373 |    over 5,687 | the published records                                               |       4,000–8,000 |
| **Sum**                                                         |       |               |                                                                     | **35,000–61,000** |

The lines of `justify` and `align` in `line_composition.rs` are not counted, since other jobs share that file. The changes that
TypeGPU and PixiJS 3D need for flat's records (`flat-record-contract.md`) are in JavaScript and add nothing to this module.

### What the reader of updates cost

It is built, `flat/root.rs`, and costs **10,071** where 6,000 to 9,000 were estimated: 157,354 for flat with the calls that only
the measurement uses, 167,425 with the reader in their place and every branch into the retained engine cut by hand. The
retained engine's own path took 26,320. Largest by raw bytes: preparing a paragraph with its styles 13,440, making and
resetting a root 7,900, reading and checking the wire about 6,900, and 5,500 of a sort that `validate_root_mutations` uses
to put styles in order. The sort is the one part that may still shrink, once the retained engine no longer shares it.

### Several texts in a root: the design

Built in 65003c6ac, 805f024eb, b922a53a9 and 73cd164d6, but for point 3, the tables per font resource. What the retained engine does today, measured with Bitmap in Three: 200 labels, and 1,000, are **one draw** over 9
buffers; 200 labels that each mix two fonts are 2 draws over 18. One publisher per text would make that hundreds of draws and
thousands of buffers, so the texts of a root share their buffers.

1. **Buffers belong to the root.** A text keeps its lanes and its own rows from 0, as now. The root gives it a block of rows
   and a block of placement slots, and the publisher writes its dirty rows at `block + row`. Ids are counted by the root, one
   buffer per column of a table, and a block keeps its place while its text fits, so no other text is touched by an edit.
2. **Placement: one buffer per root.** A record names `slot base + slot`. The base is part of `FlatOwner`, whose change already
   rewrites a text's records. Slot blocks double when they are full, so that ordinary typing never moves the base.
3. **A table per font resource, with rows of its own.** Then one draw can run over all texts, whatever fonts lie between. Zero
   rows per further font were the other way. They are out on paper: two fonts double a text's records and four fonts take
   four times as much, where 1.25 times today's is the limit, and three of four instances would draw nothing. With own rows a
   text takes its glyphs plus the slack of its pages, 128 rows for 112.
   A segment has one font, so it knows its table, and `Segment.record_start` counts rows of that table. What is one number per
   text today becomes one per table: `record_end`, `live_records`, the dirty rows and a block in the root. An edit looks for
   room between the neighbours of the same table, and shifts rows of that table only. The publisher writes table by table
   already. The risk is the search for the neighbour: a symbol font with two glyphs in a long text has none nearby, so a
   table's segments must be found without a walk over the text. To prove first: edits within 5 % of today's flat.
4. **One draw covers several texts** when layer, table, material and clip are the same, and the transform too if the program
   draws transforms apart (PixiJS 3D's codecs; records for Three and TypeGPU name their transform). Only a stretch of
   another material between them ends it.
5. **Order across texts, as today:** of two texts of one font, material and clip the later one in the host's order is on top,
   also after edits, additions and removals. Between fonts nothing is promised, here or in 0.2.0: each font is one draw, and
   the one that comes first in the order is drawn first. Texts that must be ordered across fonts belong in different roots.
   Draws go under-decorations, glyphs, over-decorations, each layer from buffers of its own, with zeros after the last row
   of a text. A shared buffer holds the texts by what their first draw reads, then by the host's order, so labels that take
   two fonts by turns are two draws, as today. A block out of its place ends the draw; more than two such places and one more
   for every 64 texts lay all blocks out again. Inside a text, stretches of one font and
   material become one draw where that flag is set, as the retained engine does; without it each stretch keeps its draw.
6. **Room.** A block that is too small moves to the end and its old rows are written as zeros; the last one grows where it
   is. All blocks are laid out again when the buffer is full or its rows exceed twice the blocks' plus 1,024. The new buffer
   has room for a quarter more than all texts but the longest. That one frame writes every record of the root.
   A block never shrinks, and each added or removed text makes all texts be looked at: 18 M instructions of the frame at
   1,000 labels, against 34 to 50 M today. Good enough for now.
7. **Counts of 32 bits.** `PrimitiveRecord.record_count` is `u32`, so a flat draw is as long as its text. The retained engine
   still cuts at 65,535 (`draw_spans.rs`) until it goes.
8. **Errors are thrown.** The other texts take their change; the host throws the error that names the text and its cause, as it
   does today. The failed text draws nothing until its author changes it. Nothing is restated or rolled back by itself.
   Seen through Three with one of three changed labels refused: the other two are committed in the same frame, the render
   throws once and names the text and the cause, and a mended text is drawn in the next frame. This is what 0.2.0 does, so
   the migration guide has nothing to say. The engine's own call does stop half way, at the failed text; the host then
   prepares the texts after it one by one. Only a failed publication loses the root, as today: the host states all of it anew.
9. **The wire** stays: records of one text follow each other, sorted by text. The reader takes one stretch per text.

To measure: 1, 200 and 1,000 labels in one font and in two; first layout, one text, all texts, one removed, and the frame that
lays all blocks out again; native and Wasm; draws, buffers, bytes sent; buffer memory of a long text in two and in four
fonts; the size by removal. To test: each publication against a fresh root's, text by text; labels added and removed one by
one, with the ids of removed texts used again; one failing text among good ones.
Limits: draws as today, one changed text no slower than today, memory at most 1.25 times today's, 3,000–5,000 B.

**Target for one changed text: at most 2 kB out of Wasm, wherever it stands in the root.** Today it depends on the place, as
the glyph records behind the text move and are sent again. In a root of 1,000 labels, one letter more or less:

| Changed label      | Bytes out of Wasm today |
| ------------------ | ----------------------: |
| First, same length |                     820 |
| First              |                 355,684 |
| Middle             |                 178,408 |
| Last               |                   1,448 |

Flat sends 1,736 bytes for a changed label, 1,124 for a recoloured one, 1,624 for an added one and 2,104 for a removed one,
wherever it stands. The limit is kept but for the last, which writes zeros. Dirt is marked by pages of 8 rows and a block has
16 at least. With pages of 16 a recoloured label sent 1,636. Blocks of 8 would send 852 kB for all labels changed instead of
1,153, but a label of nine letters outgrows its block and sends 2,812. The size in Wasm is the same for all three.
All labels changed are 1,153 kB against 383 kB today, all recoloured 1,025 against 129, since dirt is known for all columns
together. **Open: dirty rows per column,** which also is the one row of the next table where flat is behind.

**Only texts that changed are looked at.** The first version walked over all texts and spent 1.2 M instructions on that in a
root of 1,000. The root says which texts changed; while they fit where they are, nothing else is placed, and the draws are
bound again only if one of them draws something else. A test runs a publisher that is told against one that looks at all.

**PixiJS 3D** builds the mesh of a draw anew when any byte of it changes, today and with flat. Its codecs draw transforms
apart, so 1,000 labels stay 1,000 meshes, and a changed label builds one. Today each label behind it is built too, as its
records move: all 1,000 for the first, 500 for the middle one. In million instructions of the frame: first 1,409 today, 143
with flat; middle 785 and 132; last 133 and 125. One letter in a text of 22,000 builds its whole mesh: 1,825 today, 1,872 with
flat, whose slack rows are in the mesh. A text has at most 65,536 units, so the 32-bit count makes no mesh longer.
**This is the largest single cost we know of, in both engines: about twenty times the rest of the edit.** It is for the
refactor of the renderers, not for this step. The place: `src/pixi3d/internal/renderer.ts`, where `#prepareDraws` keeps a mesh
only if `reusable` finds nothing written to its rows, and `mesh.ts`, where `createRasterMeshes` expands every glyph again
(`realizePage`, `expandedGeometry`). Writing only the vertices of the patched rows would do.

### The bar for labels

What a frame costs today (0.2.0), through the public API with JavaScript, in million instructions of the whole Node process;
Three with Inter Bitmap 16, median of 100 frames, of 30 for the rows with all of 1,000:

| Change, then publish  | 1 label |   200 |  1,000 | Calls into Wasm        |
| --------------------- | ------: | ----: | -----: | ---------------------- |
| Set all               |    1.86 | 35.73 | 179.36 | 6                      |
| Set all, measure all  |    1.51 | 41.59 | 210.19 | one more for each text |
| Colour all            |    0.62 | 21.43 | 115.46 | 6                      |
| One changed           |    1.05 |  3.70 |  20.57 | 6                      |
| One changed, measured |    1.16 |  3.87 |  20.18 | 4                      |
| One coloured          |    0.40 |  0.76 |   2.89 | 6                      |
| One added             |    1.61 |  7.46 |  33.95 | 6                      |
| One removed           |    0.04 |  9.91 |  49.76 | 3                      |
| Nothing               |    0.01 |  0.42 |   2.09 | 0                      |

Two runs agree within 4 %, the smallest rows aside. A measurement right after a change is one call. An added or removed
label is taken back between the frames, uncounted; the row of one label then leaves an empty root when it is removed.

Flat at 805f024eb, counted the same way:

| Change, then publish  |   200 | 0.2.0 |  1,000 |  0.2.0 |
| --------------------- | ----: | ----: | -----: | -----: |
| Set all               | 22.21 | 35.73 | 106.59 | 179.36 |
| Colour all            | 20.30 | 21.43 |  99.62 | 115.46 |
| One changed           |  0.91 |  3.70 |   2.97 |  20.57 |
| One coloured          |  0.83 |  0.76 |   2.66 |   2.89 |
| Set all, measure all  | 30.09 | 41.59 | 147.61 | 210.19 |
| One changed, measured |  0.99 |  3.87 |   2.76 |  20.18 |
| One added             |  4.94 |  7.46 |  18.81 |  33.95 |
| One removed           |  4.72 |  9.91 |  17.68 |  49.76 |

The two measured rows are from 5f8d5f545. Rows of one label differ by a factor of two and more from run to run,
with the state of the JavaScript compiler; after 2,000 frames to warm up, one changed label is 0.59 M against 0.63 M. A
changed label that keeps its length moves nothing today, and is close: 2.11 M against 2.21 M of 1,000. The frame that lays all
blocks out again: 500 labels added one by one to 1,000, then 1,000 removed, have as dearest frames 191 and 211 M with flat,
247 and 409 M today.

Size by comparing modules before and after: 6,350 B Brotli, over the 3,000 to 5,000 estimated.

### The bar for typing in a long text

One letter into the middle of 21,600 glyphs through the public `replace`, the workload of 2026-11-22, counted in million
instructions of the whole Node process, median of 100 steps:

| Stage                           | bcc5b8644 (November) | 0.2.0 |
| ------------------------------- | -------------------: | ----: |
| `replace`, `measure()`, publish |                120.3 |  93.9 |
| `replace`, publish              |                120.3 |  92.2 |

**The bar is real English with the letters spread over the whole text**, at the middle value with the 90 % value beside it. The
text is set anew each time, without a measurement; 22,000 letters, 100 places, million instructions of the whole process:

| Text                                                | Flat, 50 % | Flat, 90 % | 0.2.0, 50 % | 0.2.0, 90 % |
| --------------------------------------------------- | ---------: | ---------: | ----------: | ----------: |
| **Real English, Inter**                             |        8.4 |       13.8 |       117.2 |       135.3 |
| The same without any quote or apostrophe            |       12.3 |       23.3 |       113.9 |       127.8 |
| Real English, Source Serif                          |        5.2 |        7.2 |       117.3 |       181.8 |
| Many hard lines, Inter                              |        6.1 |        8.1 |        95.2 |       136.6 |
| One sentence again and again, Inter: the worst case |       79.9 |       82.3 |       106.9 |           – |

What decides is how far the next place is where a shaped window may end. In Inter those are mostly marks such as a full stop
beside a quote; the repeated sentence has none, so all of the text is shaped again. Real Arabic, Hindi, Urdu and Japanese are
counted by the flat engine's own harness.

An edit of the flat engine must cost the same in a short and in a long text. It does not yet: through the raw engine it
takes 0.32 million instructions at 1,000 glyphs, 1.30 at 22,000 and 6.40 at 200,000. Every lane moves what stands behind
the edit (`regap`, `splice`), and a loop in `publish` grows too.

### The bar for edits at random places

The public `replace` at random places, then one frame: 200 edits, million instructions, median / 95 % / dearest, Inter or Amiri
MSDF in Three. The frame tests culling as a renderer does: Three asks each draw for its bounds. **Every edit is counted this way
from now on.** At 200,000 letters 0.2.0 reached 66 edits in English and 20 in Arabic in the time given.

| Text             | Edit            | 0.2.0                 | Flat at 0734f9f8d  |
| ---------------- | --------------- | --------------------- | ------------------ |
| English, 1,000   | a letter in     | 11.3 / 16.9 / 52.6    | 1.6 / 5.2 / 29.3   |
| English, 1,000   | a letter out    | 11.6 / 18.5 / 58.4    | 1.4 / 6.0 / 21.0   |
| English, 1,000   | a word in       | 11.5 / 21.0 / 54.2    | 1.9 / 7.6 / 24.3   |
| English, 1,000   | 500 letters in  | 16.8 / 29.1 / 116     | 4.6 / 15.8 / 31.1  |
| English, 1,000   | 500 letters out | 11.8 / 24.8 / 63.0    | 2.3 / 9.4 / 26.0   |
| English, 22,000  | a letter in     | 122 / 134 / 153       | 8.0 / 17.1 / 40.5  |
| English, 22,000  | a letter out    | 119 / 134 / 175       | 7.0 / 10.6 / 29.1  |
| English, 22,000  | a word in       | 121 / 133 / 147       | 8.9 / 18.3 / 97.0  |
| English, 22,000  | 500 letters in  | 129 / 220 / 245       | 16.1 / 26.4 / 47.0 |
| English, 22,000  | 500 letters out | 123 / 137 / 154       | 11.1 / 17.5 / 72.8 |
| English, 200,000 | a letter in     | 1,166 / 1,196 / 1,208 | 60.8 / 84.4 / 167  |
| English, 200,000 | a letter out    | 1,182 / 1,202 / 1,214 | 59.4 / 63.8 / 129  |
| English, 200,000 | a word in       | 1,150 / 1,194 / 1,217 | 61.0 / 86.3 / 127  |
| English, 200,000 | 500 letters in  | 1,202 / 1,322 / 1,378 | 73.0 / 124 / 1,039 |
| English, 200,000 | 500 letters out | 1,193 / 1,216 / 1,261 | 66.4 / 112 / 168   |
| Arabic, 1,000    | a letter in     | 13.6 / 19.1 / 49.1    | 2.0 / 5.8 / 35.6   |
| Arabic, 1,000    | a letter out    | 13.9 / 24.4 / 53.6    | 1.8 / 4.9 / 18.7   |
| Arabic, 1,000    | a word in       | 14.2 / 42.8 / 70.4    | 3.7 / 10.3 / 22.2  |
| Arabic, 1,000    | 500 letters in  | 24.4 / 52.5 / 124     | 10.3 / 20.4 / 46.8 |
| Arabic, 1,000    | 500 letters out | 14.1 / 32.0 / 88.3    | 6.2 / 12.8 / 28.3  |
| Arabic, 22,000   | a letter in     | 130 / 144 / 176       | 9.7 / 33.7 / 46.8  |
| Arabic, 22,000   | a letter out    | 130 / 147 / 467       | 7.6 / 25.2 / 42.4  |
| Arabic, 22,000   | a word in       | 134 / 150 / 470       | 12.8 / 43.6 / 71.9 |
| Arabic, 22,000   | 500 letters in  | 145 / 249 / 273       | 51.1 / 73.6 / 172  |
| Arabic, 22,000   | 500 letters out | 134 / 148 / 445       | 48.2 / 69.4 / 105  |
| Arabic, 200,000  | a letter in     | 1,247 / 1,287 / 1,287 | 73.0 / 239 / 372   |
| Arabic, 200,000  | a letter out    | 1,273 / 4,017 / 4,017 | 66.4 / 218 / 242   |
| Arabic, 200,000  | a word in       | 1,265 / 1,290 / 1,290 | 78.2 / 357 / 584   |
| Arabic, 200,000  | 500 letters in  | 1,268 / 1,479 / 1,479 | 361 / 553 / 617    |
| Arabic, 200,000  | 500 letters out | 1,280 / 1,777 / 1,777 | 351 / 526 / 683    |

The same without a frame, which is how edits were counted before:

| Text             | Edit            | 0.2.0                 | Flat at 0734f9f8d  |
| ---------------- | --------------- | --------------------- | ------------------ |
| English, 1,000   | a letter in     | 11.1 / 18.6 / 66.3    | 0.9 / 6.5 / 24.8   |
| English, 1,000   | a letter out    | 11.1 / 20.4 / 79.0    | 0.8 / 3.0 / 14.6   |
| English, 1,000   | a word in       | 11.1 / 21.1 / 79.8    | 1.4 / 5.8 / 25.3   |
| English, 1,000   | 500 letters in  | 16.4 / 37.5 / 94.7    | 3.9 / 9.3 / 27.5   |
| English, 1,000   | 500 letters out | 11.4 / 31.3 / 83.4    | 1.7 / 6.4 / 16.9   |
| English, 22,000  | a letter in     | 117 / 129 / 147       | 2.0 / 10.1 / 37.4  |
| English, 22,000  | a letter out    | 114 / 128 / 169       | 1.2 / 3.9 / 29.5   |
| English, 22,000  | a word in       | 116 / 128 / 143       | 3.2 / 14.0 / 72.4  |
| English, 22,000  | 500 letters in  | 123 / 202 / 232       | 10.3 / 19.2 / 32.4 |
| English, 22,000  | 500 letters out | 118 / 131 / 157       | 5.1 / 11.9 / 66.2  |
| English, 200,000 | a letter in     | 1,130 / 1,155 / 1,168 | 7.3 / 32.1 / 124   |
| English, 200,000 | a letter out    | 1,149 / 1,164 / 1,170 | 5.3 / 9.9 / 73.3   |
| English, 200,000 | a word in       | 1,127 / 1,153 / 1,156 | 8.6 / 35.7 / 83.6  |
| English, 200,000 | 500 letters in  | 1,159 / 1,282 / 1,337 | 20.4 / 68.2 / 912  |
| English, 200,000 | 500 letters out | 1,164 / 1,180 / 1,233 | 14.7 / 60.7 / 110  |
| Arabic, 1,000    | a letter in     | 13.1 / 20.1 / 89.8    | 1.6 / 5.8 / 13.9   |
| Arabic, 1,000    | a letter out    | 13.4 / 25.5 / 114     | 1.3 / 4.4 / 8.2    |
| Arabic, 1,000    | a word in       | 13.7 / 35.7 / 56.5    | 3.1 / 8.4 / 19.0   |
| Arabic, 1,000    | 500 letters in  | 23.5 / 47.5 / 122     | 9.7 / 17.4 / 38.8  |
| Arabic, 1,000    | 500 letters out | 13.8 / 34.3 / 75.8    | 5.7 / 12.6 / 27.6  |
| Arabic, 22,000   | a letter in     | 124 / 139 / 166       | 3.9 / 27.0 / 54.1  |
| Arabic, 22,000   | a letter out    | 125 / 141 / 463       | 1.9 / 19.4 / 36.8  |
| Arabic, 22,000   | a word in       | 129 / 142 / 465       | 6.4 / 35.7 / 66.0  |
| Arabic, 22,000   | 500 letters in  | 139 / 239 / 267       | 44.9 / 65.3 / 112  |
| Arabic, 22,000   | 500 letters out | 129 / 143 / 439       | 42.6 / 63.8 / 92.8 |
| Arabic, 200,000  | a letter in     | 1,235 / 1,270 / 1,313 | 12.4 / 180 / 317   |
| Arabic, 200,000  | a letter out    | 1,242 / 3,998 / 4,001 | 7.7 / 161 / 238    |
| Arabic, 200,000  | a word in       | 1,223 / 1,250 / 1,255 | 19.5 / 300 / 530   |
| Arabic, 200,000  | 500 letters in  | 1,244 / 1,419 / 1,433 | 306 / 498 / 535    |
| Arabic, 200,000  | 500 letters out | 1,246 / 1,734 / 1,738 | 296 / 487 / 589    |

- **The dearest edits** are the few that shape the whole text again. In English at 200,000 that is 1,039 with a frame, against 1,378 in 0.2.0.
- **Culling is most of a frame in a long text**: a draw whose records changed measures all of them, 52 of 61 million at 200,000 letters.
  Flat knows the ink of each line and will send a box for each text beside the draws; `draw-bounds.ts` then reads those. Detached
  `Glyphs` whose matrices the application moves still need the walk over records.
- A frame that writes every record costs 264 instead of 245, since each record's effects are kept.

### In what order draws paint

Layer by layer, and in a layer in the order of the first text of each draw, as in 0.2.0. Flat painted program by program in the
order the buffers were first made, which was wrong where texts of two fonts or two techniques overlap. The scene page `overlap` holds the
cases. Texts of one font, material and clip are one draw, so all of them paint with the first; 0.2.0 does that too.

A font that needs a second buffer has two draws, and both keep the place of the font's first text (768229b11). A material that draws
each transform by itself (`drawKeyMask`) is the exception: its draws stand where their own texts do. 0.2.0 paints the same.

**New buffers begin as zeros by the contract with the renderer, not by the device's.** Each host makes a zeroed array. Three, on WebGL2
and WebGPU, and TypeGPU upload the whole of it; PixiJS 3D builds its meshes from it. `BufferUpdate` says so for renderers written elsewhere.

### What `measure()` answers

One crossing: the update that lays the text out also writes its measurement, as in 0.2.0. Flat builds it from facts each line already
keeps, so nothing is laid out for it. Sizes, lines, baselines and glyph counts equal those of the retained engine in all texts tried.

**Ink differs on purpose.** `inkBounds` takes in only glyphs that are drawn. The retained engine also takes in the point where a blank
stands, so a line that begins or ends with one gets a larger box than its ink.

A text at its own measured width used to wrap, since intrinsic widths summed unrounded advances and lines rounded ones. Both use the
rounded advances now. That fix is the work of the author of pull request 418, taken over word for word in 43f7dcea0. When 418 is on
main, main's version wins in the merge. Widths that are `at-most` or left out still belong to the retained engine.

The smallest and largest width are kept per wrap mode until the clusters change. A caller that reads only sizes is not made to wait for
glyph counts and ink: the next publication brings them for the texts that still owe them.

Million instructions at 200,000 letters, Inter, 600 px wide, before the frame and in it:

| Change               | 0.2.0         | Flat        |
| -------------------- | ------------- | ----------- |
| Width                | 1.5 + 826.2   | 0.3 + 124.9 |
| Width, then measured | 21.3 + 803.3  | 79.6 + 52.7 |
| Letter in            | 2.3 + 1,144.1 | 0.4 + 6.0   |
| Letter in, measured  | 371.7 + 884.2 | 12.5 + 8.9  |

**Open: trying many widths without a frame.** There 0.2.0 needs a quarter of what flat does, because it fits the lines and leaves the
glyphs for the frame. Flat also places and writes the records of every width tried.

### Which text paints first

A layer's draws are ordered by where each font first draws, and those of one font by their texts, as in 0.2.0. Buffers hold texts that
begin with the same font side by side, so one draw can serve many labels. It is cut where a text of several draws has its place
between two of them: at most one cut for each such text and font.

### Fonts are checked when they are baked

The baker checks, repairs and warns; the runtime trusts what it reads and may throw. One check stays at load, the version, because an old
font file with a new runtime is an ordinary mistake. `onWarning` of a loader hears what a bake at run time warned of, as the command line
prints it (298fdc60d). A baked file from the cache repeats no warnings.

### Moving by word: what is open

- **Flat has no movement by word yet.** It answers like the retained engine once it implements `LayoutSource`, the source that
  `Editing` reads, so the cursor in flat is that and not code of its own.
- **Thai, Kanji and Hiragana** need a dictionary, and there is none here: every character is a word, as in 0.2.0. An idea for
  after the missing features: the host asks `Intl.Segmenter` with `granularity: 'word'` for the piece around the caret, only
  when a key asks for a word and only where the text holds such a script. That costs no bytes. The dictionaries differ,
  though: in `ภาษาไทย ๑๒` the browsers stop at 4 and macOS does not, in `日本語 テスト` macOS stops at 2 and the browsers do not.
  So the same text would stop in different places on different machines.

### What goes away when flat takes text and styles itself

By reading the list of functions: little, because the core was built without today's update path.

| Part                  | Stays                                                                             | Goes                                                                                                        |
| --------------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Transport, 7,011      | the allocator's calls, staging a publication (905), its layout                    | creating the retained engine's state, part of 1,029, and a second set of status codes: 1,000–1,500, a guess |
| Codecs, 6,891         | running a program for each record, 1,434; rows for the gathered fields; decoding  | the check, 3,710, if it runs where a codec is made: at build time for ours, in JavaScript for others        |
| Calling the VM, 7,997 | windows and cached plans, 2,702; fonts, bindings and stacks, which flat reads too | choosing the language tag, with its table above                                                             |

The check now runs where a codec is made, see above.

### What a second module would save

Reads could load as a module of their own when a text is first asked for a caret. They need flat's clusters, levels, lines and
the grapheme table, which stay in the first module. What could move is the caret's code and the words and sentences: 12,000 to
19,000 estimated above, plus 1,470 of tables. Exports for flat's columns, the second loader and code that both need take back a
part, by judgement 3,000 to 4,000. **So about 10,000 would leave the startup if
reads turn out small, and 17,000 if they turn out large.**

It has a price in the API: caret and hit test answer at once today. They would have to wait for the module the first time, or the
application would name them when it starts.

### What it comes to

**Measured by removal**, in the production module cut down to flat alone, every row by the same steps:

| Flat core                                                                                        |  Brotli | Difference |
| ------------------------------------------------------------------------------------------------ | ------: | ---------: |
| Before the cuts                                                                                  | 175,411 |            |
| Codec check, doubled ideographs and languages are out                                            | 166,602 |     −8,809 |
| The same with VERSION 35 and equal language systems merged                                       | 166,801 |       +199 |
| One packed Unicode table                                                                         | 156,523 |    −10,278 |
| The same with flat's merged fixes                                                                | 157,354 |       +831 |
| The reader of updates in place of the calls that only the measurement uses                       | 167,425 |    +10,071 |
| All Unicode tables blank, their code kept: the most a new form saves                             | 145,409 |    −21,193 |
| Their data packed in one file, without the code that unpacks it                                  | 156,652 |     −9,950 |
| No resolver for direction (`unicode-bidi`), its table kept: the most a resolver of our own saves | 159,347 |     −7,255 |

The last three rows compare with 166,602. Those with tables are corrected by 499, what the same tool adds when it changes nothing.

| Still to cut                              |       Saves | Known how                                                         |
| ----------------------------------------- | ----------: | ----------------------------------------------------------------- |
| A resolver for direction of our own, last | 3,000–4,000 | the 7,255 are measured; that ours needs 3,000 to 4,000 is a guess |

With that cut the core is 163 to 164 kB, the reader in it. The other missing parts are 35 to 61 kB, a guess from the retained
engine's code for the same jobs, so the module comes to **198 to 225 kB**. The first part built came out 1,000 above the top of
its estimate, so the lower end is unlikely. A second module would bring that to
about 188 to 208 kB, so it does not guarantee 200 either. **Decided**: no second module now; that is decided when the first missing
parts are built and measured. `Intl.Segmenter` is not used. The VM's support for variable fonts (4,421) and Apple's tables (4,145) is not on
the list, since the VM was built for them.
