---
type: Plan
title: Flat engine features and proof
description: Which layout features the flat paragraph engine has, the test that proves each equals the retained engine, and where the two differ on purpose.
status: draft
sources:
  - id: flat-engine
    resource: ../../../packages/glyph/rust/shaper/src/engine/state/flat.rs
    title: The flat paragraph engine
  - id: flat-equals-cold
    resource: ../../../packages/glyph/rust/shaper/tests/flat_equals_cold.rs
    title: Seeded edits against the retained engine laid out cold
generated:
  by: process:flat-engine-lane
  at: '2026-12-23T00:00:00Z'
---

# Flat engine: features and proof

What the flat engine must do before the retained engine is deleted. A feature is **done** when a
paragraph edited step by step and a paragraph set at once both equal the retained engine laid out
cold, in Latin, Arabic, Devanagari, CJK and mixed text.

| Feature                                                                                  | Test                                                                                           | Status                                                                                      |
| ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Text edits, wrapping, letter and word spacing, resizing                                  | `flat_equals_cold.rs`: `seeded_edits_equal_a_cold_layout`                                      | done                                                                                        |
| Line edges that shaping reaches across                                                   | same, and `corrected_edges_in_a_right_to_left_paragraph`                                       | done                                                                                        |
| Bidi: levels, runs, reordering, base direction                                           | same; Arabic (Amiri), Latin with controls and mixed cases, each base direction                 | done, except Hebrew and isolates (below)                                                    |
| Styles: size, line height, spacing, baseline shift, direction, language, features, paint | `seeded_styled_edits_equal_a_cold_layout`: nested spans that come, go and change between edits | done for one font stack; a second one throws `Unsupported::FontStacks` until fallback fonts |
| Fallback fonts                                                                           |                                                                                                | not started; throws `Unsupported::Fallback`                                                 |
| Multi-page atlases                                                                       |                                                                                                | not started; throws `Unsupported::Resources`                                                |
| Decorations                                                                              |                                                                                                | not started                                                                                 |
| Alignment and justification                                                              |                                                                                                | not started; start aligned only                                                             |
| Ellipsis and line limits                                                                 |                                                                                                | not started                                                                                 |
| Columns and regions                                                                      |                                                                                                | not started; one column only                                                                |
| Drop caps and first-line indent                                                          |                                                                                                | not started                                                                                 |
| Exclusions                                                                               |                                                                                                | not started                                                                                 |
| Inline objects                                                                           |                                                                                                | not started                                                                                 |
| Caret, hit test, selection                                                               |                                                                                                | not started                                                                                 |
| Measurement                                                                              |                                                                                                | not started                                                                                 |
| Stable glyph ids and publication                                                         |                                                                                                | not started                                                                                 |

## Not yet exercised

- Hebrew: the font is in the fetched adversarial set, which `flat_equals_cold.rs` does not load.
- Isolates (U+2066 to U+2069): neither Amiri nor Inter maps them, so they need fallback fonts.
- Glyphs that come out of cluster order throw `Unsupported::ClusterOrder`. No case has met one.

## Where flat differs from the retained engine on purpose

- **Left-to-right lines of a right-to-left paragraph that holds a newline.** The newline has an odd
  level, which sends the retained engine down its reordering path. That path draws a line start
  that shaping reaches across twice, which pushes the rest out of the column (a glyph at 132 in a
  column 120 wide), and puts the space that ends a line on its other side. Flat draws such lines as
  it does without the newline. The test accepts this only when flat's rows equal the retained
  engine's rows for the same text in a left-to-right paragraph, each line moved to the right edge.
  `left_to_right_words_end_at_the_right_edge` checks flat against positions written by hand from
  UAX 9 and the column width.

  **This is a bug in the shipped library.** `origin/main` at `298181fad` shows it through
  `createText` and `Text.glyphs()`. The smallest text is `"A V\n"` in Source Serif 4 at 16 px, with
  `direction: 'rtl'`, `wrap: 'word'` and an exact width of 12: V is drawn at 1.216 and again at 12,
  outside the column. Without the newline it is drawn once, at 1.216. It needs a font whose
  kerning reaches across the space at the break: of 324 pairs of one-letter words, 68 fail in Source
  Serif 4 and 102 in Fredoka. No text tried in Inter fails. Not reported anywhere yet.

- **Text the retained engine refuses.** With tight lines and a baseline shift of about the line
  height, for example `"\n\n"` at 9 px with line height 0.6 and a shift of -5, its layout returns
  `InvalidRequest`. Flat lays such text out. The check that refuses it has not been found. The public
  TypeScript styles have no baseline shift, so no application can meet it today. The test counts and
  prints each case, and requires the same text without the shifts to be accepted.

## Where flat was made more exact

- **Stray Devanagari marks.** HarfBuzz puts a dotted circle before a syllable the script does not
  allow, except when the last such syllable has the same serial, and serials repeat every 15
  syllables. An edit between two of them can therefore add or drop a circle far away. An edit window
  cannot see that, and the retained engine gets it wrong. The first such syllable of a run always has
  its circle, so flat reshapes the whole run when the run or the window has one. The test no longer
  excuses any case. Other text pays one scan of the run's glyph ids.
- **Runs turned against their letters.** Latin text forced right to left joins its letters
  differently in a window than in the whole run, so such runs are shaped whole.

## Behaviour copied from the retained engine, to be decided

- A span with a direction at the start of the text turns the whole paragraph, because the paragraph
  takes its base direction from the first resolved style and not from the root.

## Open before the gate

- The Amiri width sweep takes 0.43 ms at 22,000 glyphs, and the retained engine reports 0.20. Find
  out whether that arm did the work (it reported no glyphs), then explain the difference.
- Hebrew and isolates, with fallback fonts.
- The TypeScript suite on this branch.

## Beyond today's engine

After parity. The retained engine cannot be the oracle here, so each row names what the expected
results come from. None is started.

| Feature                                                                                                                                                                           | Expected results from                                        |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Vertical writing, `vertical-rl` and `vertical-lr`: line stacking, upright and sideways runs, vertical metrics, short horizontal runs in vertical text, caret, hit test, selection | UAX 50, CSS Writing Modes, browser output                    |
| CJK lines: characters that may not start or end a line, punctuation spacing, in both writing modes                                                                                | UAX 14, JLREQ and CLREQ, browser output                      |
| Emoji sequences as one cluster in breaking, caret, deletion and fallback; records of colour glyphs a renderer can tell apart                                                      | UTS 51 and its test file, browser output                     |
| Variable fonts: an axis change shapes and measures again in place, and records tell instances apart                                                                               | the same text set at once with a static instance of the font |

To need no second engine for vertical text, positions and line layout are written from now on in
inline and block directions. Mapping them to x and y belongs in the last step, where a record's
fields and a placement are written.
