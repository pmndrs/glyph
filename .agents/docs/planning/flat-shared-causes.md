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

A, B and E are built; the rest is design. "Measured" was run, "read" comes from the code. Line counts are estimates of
net source lines until built. Every commit will report its lines, Brotli bytes and speed.

## Causes and changes

| Cause                                                                                                    | Faults                                                                                                                            | The one change                                                                                                          | Net lines                |
| -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| **A.** Clusters follow HarfBuzz's graphemes, which differ from Unicode's                                 | the letter before joiner and emoji that becomes a missing glyph; joined caret stops after tab + mark and in `点` + joiner + emoji | shape with separate characters (cluster level 1); the engine's own graphemes group them                                 | 0                        |
| **B.** The flag of one position is spread over the whole grapheme                                        | character wrap in Devanagari and Bengali                                                                                          | a grapheme may start a line if a glyph starts there and none that does is flagged. If no glyph starts there, it may not | +5                       |
| **C.** Glyphs decide where a caret may stand                                                             | lone virama + joiner + `कि`; all of A's caret faults again                                                                        | a caret stop is a grapheme boundary; glyphs give only its x                                                             | -110                     |
| **D.** Corrected line edges only exist in paragraphs that are wholly left to right                       | breaks moved before their space, lost or doubled letters in mixed and right-to-left text                                          | an edge is a second source of glyphs for its clusters, placed by the same `place_run`                                   | -25                      |
| **E.** Two flags mean "a line ends here"                                                                 | last letter outside the box; `"a b"` under character wrap; `maxContentWidth`                                                      | only `CLUSTER_HARD_BREAK`                                                                                               | taken from main by merge |
| **F.** The shaper compares a broken syllable with the last broken one, by a number that repeats after 15 | missing dotted circles after an edit                                                                                              | compare with the neighbour, in the shaper; delete flat's workaround                                                     | -45                      |
| **G.** Float and integer fields share numbers                                                            | the layout index taken for the foreground's green                                                                                 | integer fields become 16 to 25                                                                                          | -11                      |

About 185 lines fewer in all, without E.

## Does the cluster setting still earn its place next to C?

Yes, for two reasons, and it costs one changed word.

- **Font choice** works per cluster. The letter and the emoji must be apart, or the letter goes to the emoji's font with it.
  A caret rule cannot reach that.
- **The caret's x.** At level 0 a tab and the mark after it share one cluster, whose width C would divide evenly: a stop in the
  middle of the tab. At level 1 the mark has its own cluster, with its own x.

One part of the claim does not hold: the table of invisible characters should stay. A soft hyphen or word joiner inside an
`fi` ligature stays in the ligature's cluster at level 1 too (measured, Source Serif). The table gives it no width. Without the
table the caret inside `fi` would stand at one and two thirds instead of in the middle. So C deletes the stop rules and the
list of ligature scripts, but not the table: about 110 lines instead of 150.

Level 1 gave the same glyphs as level 0 in the 14 texts tried. Clusters that reordering merges stay merged; C handles those.

## A and B: one conversion (built)

The core shapes every text at cluster level 1. `Lanes::join_graphemes` then turns its clusters into graphemes, once, before
any reader sees a glyph. A published glyph keeps the start of its grapheme as text position, and every glyph of a grapheme has
the flags of the glyphs at its start. A grapheme that starts inside a cluster has all flags, so no line ends there and no text
is joined there. The readers that fold flags (`cluster_state/build.rs`, `inline_leaf.rs`, `flat.rs` and its search for a safe
cut) needed no change, and it holds for the VM's core too, because it stands after either.

55 references change, where the first trial had 194:

| References | What changes                                                                                                          |
| ---------- | --------------------------------------------------------------------------------------------------------------------- |
| 1          | `para-bengali-start` has 161 lines, not 167: breaks before a word that begins with a conjunct are no longer refused   |
| 1          | `label-emoji-ellipsis`: a bracket before joiner and emoji keeps its font. It is behind the ellipsis, so nothing shows |
| 7          | flag letters that the font draws across two graphemes: each grapheme owns its glyphs. Same lines and positions        |
| 2          | Thai: a grapheme that opens with a tone mark published its second character's position, now its start                 |
| 11         | Devanagari and Bengali positions move by at most 0.00025 px: the edge is safe and is not shaped again                 |
| 33         | flags inside Devanagari and Bengali graphemes; nothing drawn moves                                                    |

All 161 Bengali lines have HarfBuzz 15.2.0's glyphs and positions when it shapes each line alone; none is too wide, and none
had room for the next word. Of the old 167 lines, 26 had room.

Checked: 605 references equal after recording the 55; 940 random edit runs with one difference, the known Hangul one below;
348 Rust tests; 1,471 Node tests, on the build before the conversion was last shortened. Fault tests: letter before joiner and
emoji 4 of 4, caret 8 of 9 (the rest is C), character wrap 2 of 3 (the rest is D).

Cost: no net source lines, and 19 lines of tests. Brotli: 182 bytes more for both engines together, 282 for flat alone. Edit speed with the Labs benches, 16 comparisons: all
inconclusive, because the machine was busy. To repeat on a quiet one.

## What the owner has to decide in C

A caret would stop once inside conjuncts of Tamil, Kannada, Sinhala and Gurmukhi, because Unicode 17 calls them two graphemes.
Devanagari, Bengali, Gujarati, Telugu, Malayalam, Odia, Khmer and Myanmar stay one (measured with `Intl.Segmenter`). The x
inside is an even division, so the caret crosses the drawn shape. It replaces the present rule that a conjunct moves as one
unit. I recommend it: Backspace and selection then use the same boundaries everywhere, and Unicode decides, not our table.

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

### One rule for both wrap modes

Under character wrap a plain Latin `"A V A V"` at 14 px also starts at 0, 1, 4 and 5 today, without any Arabic: edges are
corrected only under word wrap. The rule (approved, not built): **a line may end where the opportunity flag is set, and an unsafe
place is corrected, never refused.** The mode only decides who sets the flag: Unicode's line breaks under word wrap, every
grapheme boundary under character wrap, nobody under none, which then is a line without a width limit.

- The fit no longer asks for the mode. In `line_composition.rs` that is the choice of break, of overflow test, of hanging
  spaces and of the block skip; in `state/flat.rs` the test before the first correction. One test stays, where the flags are set.
- The shared fit keeps its modes until today's engine is deleted, because that engine calls it too. Until then flat passes word
  wrap, or no width.
- Changing the mode sets the flags of the whole paragraph again.
- One more intended difference: character wrap may then break inside a kerned pair or a ligature, each side shaped for its own
  line, where today it moves to the nearest safe place. In joined Arabic each side takes its unjoined end, as HarfBuzz shapes a
  line alone.
- To show when built: one picture of a ligature cut by character wrap.
- To measure: character wrap asks for more corrections, one for each unsafe place it tries.

To check with the space at a line's end: the drawn space can have another width than `hung_advance`. That can move the caret and
the underline after it, and in right-to-left text the letters too, because `place` moves its start by `hung_advance`. The
island's own space width should be the one source for all three. Measure reflow with Fredoka, which kerns across spaces. The
same commit corrects `packages/glyph.md` and adds a decision file, because the register with D-372 is frozen.

Picture: `/Volumes/Depot/Developer/glyph-scratch/show/mixed-text-breaks/a-v-arabic.png`. Its third part is HarfBuzz's
drawing of the target, not flat's.

## F: when the workaround can go

It guards against both shapers, so both must compare with the neighbour. The vendored HarfRust gets that in `fix/foundations`.
The VM's oracle already treats HarfBuzz's omission as its one difference, but the spike's older VM copy must be brought up to
date first. Then edits in a run with a broken syllable no longer reshape the whole run. The existing random circle test is the
check, on both shapers.

## Order

1. Done: E, by the merge of `fix/foundations`; A and B together.
2. F and G.
3. C, once the owner has decided.
4. D, before step 4: `measure()` and the width modes read the breaks that D changes.

## Open

- The VM at cluster level 1, final report of the checks agent (core `ca8637255`): 0 wrong of 6.6 million joins and 0 of 6.5
  million for default programs, 0 of 1.7 million along the axes, 0 wrong splices for complete programs. Of the breaks called
  safe, 25 in 13 faces are wrong, and HarfBuzz is wrong in the same way. Not covered: joins and splices of default programs
  along the axes.
- Today's engine groups the glyphs of an edited Hangul text differently from a fresh one (`label-hangul-128-start`, seed 2,
  step 38). Flat showed no difference with that text and that insertion at every place, in both directions, with and without
  wrapping. Justified text was not tried, because flat has none yet.
