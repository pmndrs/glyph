---
type: Plan
title: What an edit in justified columns has to cost
description: The cost of each stage of an edit, what 0.2.0 and flat do today, the least work the result allows, and the structure and order of building that follow from it.
status: approved
sources:
  - id: convergence
    resource: ../../../packages/glyph/rust/shaper/src/engine/flow_composition/convergence.rs
    title: Where 0.2.0 stops composing lines
  - id: rope
    resource: ../../../packages/glyph/rust/shaper/src/engine/retained_rope.rs
    title: 0.2.0's rope
  - id: flat
    resource: ../../../packages/glyph/rust/shaper/src/engine/state/flat.rs
    title: The flat paragraph engine
  - id: lines
    resource: flat-line-plan.md
    title: Slots, lines, placement and cuts
---

# What an edit in justified columns has to cost

`N` clusters, `L` lines, `k` clusters shaped again, `r` lines whose break or content changes, `after` what follows the edit.

## The least work

| Question                                     | What the answer depends on                         | Least work for an edit             |
| -------------------------------------------- | -------------------------------------------------- | ---------------------------------- |
| Which glyphs                                 | the text around the edit                           | `k`                                |
| Where lines break (greedy, as in 0.2.0)      | the first cluster of the line and the line's width | `r` lines                          |
| How far spaces stretch (justify)             | the line's words, its width, and whether it is the | `r` lines                          |
|                                              | last before a hard break or the end                |                                    |
| Which column and row a line has              | the heights of the lines before it                 | nothing if the line count is kept, |
|                                              |                                                    | else one position per line after   |
| Where a line sits beside a box or a drop cap | its row as well                                    | lines down to the last box         |

Three consequences:

1. **Justification adds nothing to the reach of an edit.** A line that keeps its first and last cluster keeps its spaces,
   unless the edit makes it the last line of its paragraph, or no longer the last.
2. **Columns of one width add nothing to the breaks.** They only change where finished lines are put. Fitting and stacking
   must therefore be two steps, and a break must not ask for the row. Fitting still has to stop at a limit: `maxLines`, a
   height, or the last column being full. Otherwise a long text in a small box is fitted whole.
3. **Rows matter to the breaks only where the width differs by row:** exclusions, drop caps, columns of different widths.

## How large `r` is

Counted, not assumed: greedy breaks with Inter's advances over 22,000 characters of English prose in one paragraph, 400 random
edits per row, two lines before the edit included (`glyph-scratch/flow-cost/sim.py`; kerning and hyphens left out).

| 45 characters a line, 540 lines | lines, median | 95% | most | line count changes |
| ------------------------------- | ------------- | --- | ---- | ------------------ |
| one letter in                   | 2             | 7   | 34   | 0.5%               |
| one letter out                  | 2             | 8   | 28   | 4%                 |
| one word in                     | 7             | 28  | 42   | 22%                |
| 500 characters in               | 19            | 41  | 53   | 100%               |
| 500 characters out              | 6             | 26  | 36   | 100%               |

At 30, 65 and 90 characters the median for one letter is 2 as well; the most seen is 109 lines (90 characters a line).

**Japanese is different.** Every character is one unit wide, so a line has no room to spare and passes the letter on. With 20 a
line and synthetic punctuation (`cjk.py`): one letter median 11, 95% 411 of 1,106 lines; five letters median 193. No structure
avoids this, a rope neither: the lines really are other lines. What bounds it is the end of the paragraph.

## What the engines do

| Stage                              | 0.2.0                                                            | flat today                                             | plan                       |
| ---------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------ | -------------------------- |
| Shaping                            | window `k`                                                       | window `k`                                             | `k`                        |
| Letters, breaks, advances          | cluster build over the text                                      | `k`, copies and additions over `after`, walks over all | `k`, and a copy of `after` |
| Line breaks, same letter count     | `r` lines                                                        | `r` lines                                              | `r` lines                  |
| Line breaks, a letter more or less | **all `L`**: convergence is refused if the cluster count differs | `r` lines                                              | `r` lines                  |
| Justify                            | changed lines, others matched and kept                           | not there                                              | `r` lines                  |
| Rows and columns                   | in the same pass as the breaks                                   | one column, stops when equal                           | `after` lines, additions   |
| Positions of later words           | matched line by line                                             | written if they moved                                  | written if they moved      |
| Copy for going back                | ropes and pairs of arrays                                        | none                                                   | none                       |

- The refusal is one condition, `previous_clusters.starts.len() != clusters.starts.len()` in `convergence.rs`, the same on main.
  Then `prepare_flow_lines` composes from the first line on. So the ropes never gave 0.2.0 a local reflow for typing.
- What the ropes hold is lines, fragments and segments, not text. They share unchanged parts between the old and the new
  version, `log L` per change. Flat has no old version, so that gain is gone and the slower reading through a tree would stay.
- Flat's work on what the edit did not touch, from its code:
  - plain copies, because the lanes are contiguous: `regap` in every lane, the names and the bidi levels;
  - additions, because values are counted from the start of the text: `bounds`, `shape.clusters`, `glyph_starts`, runs, scripts,
    bidi bases, style spans, the kept line edges, `cluster_start` and `segment_start` of the lines;
  - walks over every segment of the text, also before the edit: `part_ink` for the bounds of the draws at each publication,
    `move_segments`, `count_glyphs` if a codec reads the layout index; `write_decorations` over every line if there are any;
  - whole analysis again in Hindi, Japanese and Korean, which is a fault of its own and is mended first.
- Counted together: 0.32, 1.30 and 6.40 million instructions at 1,000, 22,000 and 200,000 glyphs. The share of each is being
  counted. Copies are probably the small part.
- 0.2.0 also composes everything with an ellipsis, when a font's metrics change, and when a line below the edit has moved.

## Structure

**Rule: no stored value is counted from the start of the text, and nothing walks what an edit did not reach.**

1. **Lanes stay whole, their values become relative.** Offsets count from the line or from a base every few hundred clusters, so
   that an edit adds to a short list of bases and leaves the values alone. The bounds of a draw come from one ink box per line.
   What is left for `after` is a plain copy: at 60 bytes a cluster, 1.3 MB at 22,000 for an edit at the start, half on average.
2. **Blocks with storage of their own are held back** until the counts show that the copies themselves miss the gate. They would
   cost: runs and segments that span blocks, a fitter called twice with carried state, edge keys of block and offset, and line
   tops in layout units instead of a repeated `f64` sum. The text stays contiguous in either case, since the shaper and the
   Unicode code take one slice.
   **Lines** hold their length, and their first cluster relative to a base.
3. **Fitting** compares `(first cluster, width)`. Where rows matter it compares the row as well, down to the lower edge of the
   last box, and from there on without.
4. **Justify** keeps, per line, the share of a space and the remainder. Word positions are counted from the line's start.
5. **Stacking** adds line heights and cuts them into columns. It never touches a cluster.
6. **Placement** writes the row of each word that moved. With 22,000 characters that is on average 1,500 words of 8 bytes when
   the line count changes, 12 kB. A table of lines for the shader would save that and cost every vertex another read in every
   frame, so it is not built. Records do not change when a line moves.

**Costs that stay.** A line of Japanese that breaks elsewhere is cut into other segments and its records are written again.
Glyph effects that count glyphs from the start of the text need that count for all `after`. A direction
control, or the first strong letter under automatic direction, can change every level to the end of its paragraph.

**Not chosen.** A gap at the cursor makes typing on free, but an edit elsewhere moves everything between the two places, which
is the case in question. A rope costs `log N` and a cursor on every read, and gives nothing back without two versions.

## Gates, each at 1,000, 22,000 and 200,000 characters, edits at random places

| Case                                           | Gate                                                                  |
| ---------------------------------------------- | --------------------------------------------------------------------- |
| One letter, prose, start, justified, 3 columns | below 0.2.0; at 200,000 at most twice 1,000                           |
| Lines fitted                                   | the table above plus four at 45 characters a line; counted, not timed |
| Clusters touched                               | `k` plus the clusters of the `r` lines; bytes copied stated apart     |
| Justify against start                          | at most `r` lines more work                                           |
| Three columns against one                      | additions per line only; the same number of fitted lines              |
| Box beside the text                            | no line fitted below the last box                                     |
| Japanese, one paragraph                        | below 0.2.0 for the same edit; cost per changed line stated           |
| First layout, resize                           | not above flat today by more than 2%                                  |

The work counters (`FlatWork`) get clusters moved and lines stacked, so a test fails when a stage reaches farther than this
page says. Wrong complexity then shows in a unit test, not in a benchmark. No committed speed row for editing justified
columns was found in the benchmarks of 0.2.0; it has to be added for both engines first.

## Order

1. The share of each loop, counters, and the row for editing justified columns in 0.2.0 and flat.
2. Relative values and ink boxes per line, the largest share first; count again. Only if the copies alone miss the gate at
   200,000: blocks, with a stop at 2% of first layout or resize or 3 kB of Brotli.
3. Breaking and stacking apart, with the limits.
4. Justify, then columns, then cuts and ellipsis, each with its gate.
5. Boxes and drop caps last: they alone make breaks depend on rows.

Unproven: the share of the copies, and whether they stay small enough at 200,000. The rest follows from the code and the count
of `r`. Checked against the code by the author of the flat engine, whose corrections are in this version.
