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

| Question                                             | Asked by                                           | Answered now by                                                   |
| ---------------------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------- |
| Glyphs, clusters, positions, flags                   | main shaping, edit windows, line edges, ellipsis   | `program::shape` at cluster level 1, then `Lanes::join_graphemes` |
| Which characters a font lacks                        | fallback in both engines, by glyph 0               | the same: glyph 0 in the output                                   |
| Plan for script, language, direction, features       | every shaping call                                 | `program::Plan::new`, cached by the same key                      |
| Language tags                                        | plan keys                                          | our own `language_tags`, unchanged; HarfRust only in its test     |
| Feature ranges                                       | styled spans                                       | `Text::ranges`                                                    |
| Whether text may be cut or joined at a place         | line breaks, edit windows, splices                 | the three flag bits, same numbers as before                       |
| Whether a legacy `kern` table could match            | edit windows                                       | `Run::kern_table`                                                 |
| Ascender, descender, line gap, em, cap and x height  | registration                                       | `Program::facts`                                                  |
| Glyph count                                          | registration                                       | the extents table; a program can name glyphs a font does not have |
| Glyph boxes for marks without anchors                | a callback over the baked extents                  | boxes inside the program, for the fonts that need them            |
| Ink bounds                                           | layout and publication                             | the baked extents table, unchanged                                |
| Ligature carets                                      | caret queries, from `GDEF`                         | `Program::ligature_carets`; contour points are resolved at bake   |
| Variation axes                                       | nobody: variable fonts are refused when baking     | `Program::set_position` exists; no API                            |
| Vertical metrics                                     | nobody                                             | `Program::vertical_metrics` exists; no API                        |

Nothing is missing in the VM for what the API offers today.

**Code without a caller since then:** the shaping adapter for HarfRust, its fast path for simple text with the module in
`vendor/harfrust`, `read_font`, the `GDEF` reader, and 32,768 reserved buffer entries. HarfRust stays as a
dev-dependency for one test of language tags.

## The public API: who covers it

"Flat" means drawn from the flat engine; "retained" means only today's engine has it. The VM shapes for both.

| Part of the API                                                                   | Today                                                  |
| --------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `text`, `replace()`, spans                                                        | flat                                                   |
| `font`: one, a stack, on a span; fallback                                         | flat                                                   |
| Size, line height, letter and word spacing, language, direction, features         | flat; features and languages answered by the VM        |
| Colour, opacity, outline, shadow, decorations, material                           | flat                                                   |
| `wrap`, exact `width`                                                             | flat                                                   |
| No `width`, `at-most`, any `height`                                               | retained                                               |
| `maxLines`, `overflow`, `align`, `justify`, indents, spacing, columns, `dropCap`  | retained                                               |
| `flow`: regions, clips, exclusions                                                | retained                                               |
| `measure()`, `constraints.anchor`                                                 | retained                                               |
| `glyphs()`, `readGlyphs()`, `measureGlyphs()`, `split()`                          | retained                                               |
| `caret()`, `hitTest()`, `move()`, `boundary()`, `rangeRects()`                    | retained; ligature carets from the VM                  |
| Several texts in a root, `order`, `TextGroup`                                     | retained                                               |
| One missing glyph for all fonts                                                   | nobody; designed in `flat-missing-glyph.md`            |
| Three                                                                             | draws flat                                             |
| TypeGPU, PixiJS 3D                                                                | retained; flat's records need the changes in the record contract |
| Fonts baked ahead of time                                                         | the baker, step 2                                      |
| Fonts baked in a worker at run time                                               | the same baker in Wasm, step 2                         |
| Fonts baked by earlier versions                                                   | nobody: an error that asks for a new bake              |
| Variable fonts, Apple tables                                                      | refused by the baker today; the VM shapes both         |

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
   - The adapter's lanes (`shaping::Lanes`, `join_graphemes`): when the core takes the starts of graphemes and
     `ShapeArena` can read `Run`. `Font.bytes`: when registration compares fingerprints.
   - `vendor/harfrust` (37,890 lines) and `vendor/harfrust-parity`. Users: the shaper's tests of language tags and
     `resized_window_tests.rs`; `scripts/generate-language-tag-data.mjs`, which reads its tag table; font-baker's
     `oracle` feature with `generate-shaping-oracle.rs`, for the end-to-end tests of the baker; the VM crate's
     `tests/{program,splice,differential,aat}.rs` and `bench/`; `scripts/{check,test,test-harfrust-fork}.mts` and CI;
     the paragraph contracts in `benches/scripts`. Tests that ask it for glyphs can ask HarfBuzz 15.2.0.
   - The old port in the VM crate (`src/vm`, `src/shape.rs`, about 17,600 lines). Users: the compiler, for Unicode
     properties, categories, vowel constraints and glyph digests; a test in `program/unicode.rs`; the crate's
     differential tests. The tables the compiler needs move first.
   - The retained engine, part by part as the table above empties.
   Proof: the suites, the size of the module, net lines.

## Rules while both engines are here

- The `flat` Cargo feature is the only switch, and goes with the retained engine.
- A reference file that changes is explained by its cause, one by one.
- Random edits against a fresh layout run on the VM, since both engines shape with it.
