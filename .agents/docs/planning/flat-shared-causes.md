---
type: Plan
title: 'Flat engine: one change per cause, before step 4'
description: 'Which known faults share a cause, and the single design change that removes each group.'
status: draft
sources:
  - id: flat-engine
    resource: ../../../packages/glyph/rust/shaper/src/engine/state/flat.rs
    title: The flat paragraph engine
  - id: flat-features
    resource: flat-engine-features.md
    title: What the flat engine has and lacks
generated:
  by: process:flat-engine-lane
  at: '2026-12-23T00:00:00Z'
---

# Flat engine: one change per cause, before step 4

A, B, D, E and F are built; the rest is design. "Measured" was run, "read" comes from the code. Line counts are estimates of
net source lines until built. Every commit will report its lines, Brotli bytes and speed.

## Causes and changes

| Cause                                                                                                    | Faults                                                                                                                            | The one change                                                                                                          | Net lines                |
| -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| **A.** Clusters follow HarfBuzz's graphemes, which differ from Unicode's                                 | the letter before joiner and emoji that becomes a missing glyph; joined caret stops after tab + mark and in `点` + joiner + emoji | each character enters the shaper with the start of its grapheme as its cluster                                          | 0                        |
| **B.** The flag of one position is spread over the whole grapheme                                        | character wrap in Devanagari and Bengali                                                                                          | a grapheme may start a line if a glyph starts there and none that does is flagged. If no glyph starts there, it may not | +5                       |
| **C.** Glyphs decide where a caret may stand                                                             | lone virama + joiner + `कि`; all of A's caret faults again                                                                        | a caret stop is a grapheme boundary; glyphs give only its x                                                             | -110                     |
| **D.** Corrected line edges only exist in paragraphs that are wholly left to right                       | breaks moved before their space, lost or doubled letters in mixed and right-to-left text                                          | an edge is a second source of glyphs for its clusters, placed by the same `place_run`                                   | -25                      |
| **E.** Two flags mean "a line ends here"                                                                 | last letter outside the box; `"a b"` under character wrap; `maxContentWidth`                                                      | only `CLUSTER_HARD_BREAK`                                                                                               | taken from main by merge |
| **F.** The shaper compares a broken syllable with the last broken one, by a number that repeats after 15 | missing dotted circles after an edit                                                                                              | compare with the neighbour, in the shaper; delete flat's workaround                                                     | -45                      |
| **G.** Float and integer fields share numbers                                                            | the layout index taken for the foreground's green                                                                                 | integer fields become 16 to 25                                                                                          | -11                      |

About 185 lines fewer in all, without E.

## What C must keep

The table of invisible characters. A soft hyphen or word joiner inside an `fi` ligature stays in the ligature's cluster
(measured, Source Serif), and the table gives it no width. Without it the caret inside `fi` would stand at one and two thirds
instead of in the middle. C deletes the stop rules and the list of ligature scripts: about 110 lines.

## A and B: graphemes go in (built)

A character's cluster is the start of its grapheme when it goes into the shaper, at HarfBuzz's default cluster level. Nothing
is joined or repaired afterwards. All 605 references hold main's values with the same input. A first version shaped separate
characters and joined their clusters after the shaper; it is gone. The VM needs the same: the start of the grapheme per
character in its text.

A feature range that starts inside a grapheme acts from the next one.

## C: decided

The owner decided: a caret stop is a grapheme boundary, in every script. Kannada and Gurmukhi conjuncts stay whole, as in Chrome,
WebKit and TextKit 2; Tamil and Sinhala ones get a stop inside. The difference lies in the data of the grapheme table, which main
changes (row 11 of `fix/foundations`). Flat takes the table and its tests by merging and then deletes its own stop rules.

## D: what differs from today's engine on purpose

- Breaks that today are refused once a paragraph holds any right-to-left text are kept. Example: `"A V A V"` at 14 px, set at
  16 px. Alone, its lines start at 0, 2, 4 and 6. Beside an Arabic word the break after a space is refused, because the
  letters kern across it. The line is then cut at the nearest safe place, before the space: starts 0, 1, 4 and 5. There are
  still four lines, but two begin with a space and their V stands 3.2 px too far right.
- A letter at a line's edge in mixed or right-to-left text gets its shape for that line, once, in its run's direction.
- `"a\tb"` set right to left breaks the same with and without a newline after it.
- A line that ends in a space draws the corrected glyphs the fit already priced. `"(12) apples"` in Inter, wrapped after the
  parenthesis, ends with the raised `)` and not the low one. HarfBuzz gives the raised form for `(12)` alone, with and without
  the space (measured with `hb-shape`); Chrome 159 draws the low one, and today's engine follows it on purpose (D-372). Flat
  drops that exception, the space filter in `flat/islands.rs`; main keeps it. About 2 lines fewer.

Other plain left-to-right text must stay identical. An edge can be cut in two when trailing spaces take the paragraph's direction, so
the source is chosen per cluster, not per line. Check: each line against HarfBuzz shaping that line alone, and edited equals
fresh under random edits. Today's engine is no reference for these texts.

Built with one rule for both wrap modes: see [the decision](decisions/flat-line-edges.md). The shared fit keeps its modes until
today's engine is deleted, because that engine calls it too. Until then flat passes word wrap, or no width.

## F (built)

HarfRust compares a broken syllable with its neighbour, so the workaround in flat is deleted. Another core must keep that rule.

## G: set aside

It saves about 11 lines, but it renumbers fields in every reference and in the generated interface. It waits until the engines
are joined.

## Order

Left: C, after the merge of row 11, then `measure()`.

## Open

- The VM at cluster level 1, final report of the checks agent (core `ca8637255`): 0 wrong of 6.6 million joins and 0 of 6.5
  million for default programs, 0 of 1.7 million along the axes, 0 wrong splices for complete programs. Of the breaks called
  safe, 25 in 13 faces are wrong, and HarfBuzz is wrong in the same way. Not covered: joins and splices of default programs
  along the axes.
- Today's engine groups the glyphs of an edited Hangul text differently from a fresh one (`label-hangul-128-start`, seed 2,
  step 38). Flat showed no difference with that text and that insertion at every place, in both directions, with and without
  wrapping. Justified text was not tried, because flat has none yet.
