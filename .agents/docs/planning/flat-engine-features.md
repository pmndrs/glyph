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

| Feature                                                  | Test                                                                           | Status                                       |
| -------------------------------------------------------- | ------------------------------------------------------------------------------ | -------------------------------------------- |
| Text edits, wrapping, letter and word spacing, resizing  | `flat_equals_cold.rs`: `seeded_edits_equal_a_cold_layout`                      | done                                         |
| Line edges that shaping reaches across                   | same, and `corrected_edges_in_a_right_to_left_paragraph`                       | done                                         |
| Bidi: levels, runs, reordering, base direction           | same; Arabic (Amiri), Latin with controls and mixed cases, each base direction | done, except Hebrew and isolates (below)     |
| Styles: size, spacing, baseline shift, font stack, paint |                                                                                | not started                                  |
| Fallback fonts                                           |                                                                                | not started; throws `Unsupported::Fallback`  |
| Multi-page atlases                                       |                                                                                | not started; throws `Unsupported::Resources` |
| Decorations                                              |                                                                                | not started                                  |
| Alignment and justification                              |                                                                                | not started; start aligned only              |
| Ellipsis and line limits                                 |                                                                                | not started                                  |
| Columns and regions                                      |                                                                                | not started; one column only                 |
| Drop caps and first-line indent                          |                                                                                | not started                                  |
| Exclusions                                               |                                                                                | not started                                  |
| Inline objects                                           |                                                                                | not started                                  |
| Caret, hit test, selection                               |                                                                                | not started                                  |
| Measurement                                              |                                                                                | not started                                  |
| Stable glyph ids and publication                         |                                                                                | not started                                  |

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
- **Stray Devanagari marks after an edit.** HarfBuzz compares syllables by a four-bit serial, so
  a dotted circle can depend on how many syllables the run holds before it. No edit window sees
  that. The test accepts it only when the retained engine, given the same edits, has the same
  advances as flat.
