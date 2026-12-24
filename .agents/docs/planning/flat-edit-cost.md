---
type: Plan
title: What an edit in justified columns has to cost
description: The cost of each stage of an edit, what 0.2.0 and flat do today, the least work the result allows, and the structure and order of building that follow from it.
status: draft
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
generated:
  by: process:flat-engine-lane
  at: '2026-12-23T00:00:00Z'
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
- Counted, a letter at a random place in one English paragraph, whole process in Node, median: 0.99, 2.12 and 7.65 million
  instructions at 1,000, 22,000 and 200,000 characters, with the VM's flags and the JavaScript side mended. 0.2.0 needs 10.9,
  117 and 1,132. The shares at 200,000:

  | Loop                         | Share | What becomes of it                                                      |
  | ---------------------------- | ----- | ----------------------------------------------------------------------- |
  | plain copies (`regap`)       | 24%   | stay; lanes that can go or be narrower are looked for before blocks are |
  | `part_ink`                   | 15.8% | goes: an ink box per line                                               |
  | `move_segments`              | 3.4%  | changed only where that removes lines                                   |
  | `shift`, all three lanes     | 3.3%  | changed only where that removes lines                                   |
  | the changed text, JavaScript | rest  | not split further                                                       |

- **Correction:** this page first said that values counted from the start of the text are the cost. They are 3%.
- A paste of 500 characters in Arabic spends 27% at 22,000 and 36% at 200,000 on the bidi analysis of the whole paragraph. A
  letter does not.
- An edit near a bracket in Inter shaped the whole run in 15 of about 350 edits. The rules reach four letters past a
  bracket, more than the three steps a window was allowed; its steps now double and have no limit.
- 0.2.0 also composes everything with an ellipsis, when a font's metrics change, and when a line below the edit has moved.

## Structure

**Rule: nothing walks what an edit did not reach, except to copy it or to add one number to it.**

1. **Lanes stay whole and are copied.** The bounds of a draw come from one ink box per line, and only touched lines and the
   total are read again. Values counted from the start of the text stay where they are, unless a relative one is less code.
2. **No blocks.** The copies are 24% at 200,000 and far less at 22,000. Fewer and narrower lanes come first.
3. **Fitting** compares `(first cluster, width)`. Where rows matter it compares the row as well, down to the lower edge of the
   last box, and from there on without.
4. **Justify** keeps nothing: the share of a space follows from the line, its room and the settings. Word positions are counted
   from the line's start.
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
| One letter, prose, start, justified, 3 columns | below 0.2.0 (next table); at 200,000 at most three times 1,000        |
| Lines fitted                                   | the table above plus four at 45 characters a line; counted, not timed |
| Clusters touched                               | `k` plus the clusters of the `r` lines; bytes copied stated apart     |
| Justify against start                          | at most `r` lines more work                                           |
| Three columns against one                      | additions per line only; the same number of fitted lines              |
| Box beside the text                            | no line fitted below the last box                                     |
| Japanese, one paragraph                        | below 0.2.0 for the same edit; cost per changed line stated           |
| First layout, resize                           | not above flat today by more than 2%                                  |

**0.2.0 today, justified text in three columns, medians, a letter in.** It fits every line on every edit.

| Text     | Characters | Million instructions | kB sent |
| -------- | ---------- | -------------------- | ------- |
| English  | 22,000     | 124                  | 491     |
| English  | 200,000    | 1,195                | -       |
| Arabic   | 22,000     | 150                  | 454     |
| Japanese | 22,000     | 138                  | 535     |

**Three times, not twice.** The copies at 200,000 are 1.8 million instructions, and an edit at 1,000 costs 0.99 in all. With
everything else over the text gone, 2.8 is left. This is arithmetic from the shares, not a measurement; 4.1 million of today's
7.65 are not yet assigned to a loop and have to be before the gate can be called reachable.

**Bytes:** no row above 0.2.0 in the median. Pastes in Arabic and Japanese are above it today.

The work counters (`FlatWork`) get clusters moved and lines stacked, so a test fails when a stage reaches farther than this
page says. Wrong complexity then shows in a unit test, not in a benchmark.

## Order

1. Whole reshapes at brackets; then the bytes: segments of right-to-left lines that are not found again, and the ranges joined
   into one.
2. The ink box per line; one restart rule for all analyses, bidi, Hindi, Japanese and Korean; counters. Then the copies are
   counted again, lane by lane.
3. Breaking and stacking apart, with the limits.
4. Justify, then columns, then cuts and ellipsis, each with its gate.
5. Boxes and drop caps last: they alone make breaks depend on rows.

Unproven: what the unassigned part at 200,000 is. The rest follows from the code and the counts. Checked against the code by the author of the flat engine, whose corrections are in this version.

## Later: place only the lines that show

Counted for a new width at 200,000 characters. Placing depends on its line alone: its order, its edges, its segments and their slots. Per line it is 28,000 instructions in
English, 99,000 in Arabic and 19,000 in Japanese. A frame that shows 100 lines needs 2.8, 9.9 and 1.9 of the 32.2, 84.2 and 41.0
million, and of the records 0.5, 22.8 and 4.8 of 6.4, 193 and 103.

- Fit and stack stay for the whole text: they give the height, and which lines are in view.
- The engine does not know today which lines a frame shows, and a draw holds the records of the whole text. The host has to say
  so, and ask again when the text or the camera moves. That is a change of the contract with the renderers.
- Lines number their segments in one table without gaps. A line that is not placed has none, so that numbering has to go.
- A caret or `glyphs()` places the lines it asks about. A host that does not cull, or a detached `Glyphs`, needs all lines.

This belongs to the renderer refactor, since the host has to say what shows. No gate above needs it.
