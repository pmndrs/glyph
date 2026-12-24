---
type: Plan
title: Flat engine lines, slots and cuts
description: The four general parts that carry widths, measurement, alignment, cuts, columns, drop caps and exclusions in the flat engine, and the order they are built in.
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

# Flat engine: slots, lines, placement, cuts

Every setting that flat still refuses says one of four things: where a line may go, how large it is, where in its room it
sits, or where the text stops. Each is one part. A setting is a value in a part, never a path of its own.

## 1. Slots: where a line may go

`slot(state, extents) -> { start, end, block } | none`, asked before each line is fitted. `state` is the block position and
the region. Today's answer is constant: `0..width`, below the last line.

| Setting                             | What it changes                                          |
| ----------------------------------- | -------------------------------------------------------- |
| exact, at-most, unconstrained width | the end of the slot; none is an unlimited one            |
| height, regions, columns            | the next region, or no slot at all                       |
| `firstLineIndent`                   | the start side of the text's first slot                  |
| `spaceBefore`                       | the block position of the text's first line              |
| drop cap, exclusions                | a smaller slot, or several beside each other in one band |

`spaceAfter` changes no slot; `measure()` adds it. The indent and both spaces belong to the text, not to each paragraph in it:
0.2.0 applies them at cluster 0 and after the last line only.

An edit stops fitting when a line starts at the same cluster as an old one **and has the same width**. Columns are all equally
wide, so the row and the column are not part of that comparison. Only exclusions and drop caps make a width depend on the row.

## 2. Line measure: how large it is

`FlatLine` keeps the advance, the hung advance and the block extents. `measure()` is a fold over the lines, done when it is
asked for: the box, the baselines, the line table, the overflow. Nothing is kept for it between calls. Ink is a fold over the
segment boxes that publication already keeps. The minimum and maximum content width are a fold over the clusters.

## 3. Placement: where in its room a line sits

`start = slot start + share of the free room`, in `fragment_pen_origin`, which both engines then call.

- At-most and unconstrained widths take the widest line as the room. It is known after fitting, so lines are placed after
  all are fitted. When the widest line changes, centred, end-aligned and right-to-left lines move by their placement rows alone.
- Justification adds to each space. A segment is a word, so stretched words move by placement too, and no record is written.
  Only `letterSpaceExpansion` changes the distances inside a segment, and writes the records of its line again.
- The anchor is one offset of the whole box and stays with the host.

## 4. Cuts: where the text stops

`lines` holds the first lines of the whole text's breaks, as far as they were asked for. The **cut** says how many of them are
drawn and, for an ellipsis, at which cluster the last one ends and which marker follows. It is kept beside the lines and never
written into them: the next line starts where the uncut line ended, so a shortened line would lose the place to go on from.

- `maxLines` counts lines over all columns. A height, or the foot of the last column, ends the lines through "no slot".
  A line may start above the foot only; `visible` lets the last one reach past it, `clip` and `ellipsis` do not.
- Text follows the cut if the last drawn line ends before the last cluster, or ends in a hard break, which leaves an empty line.
- The marker stands if text follows, or if the last line is wider than its room (`wrap: 'none'`).
- **Lines are fitted in batches and stacked after each batch,** the 128 lines of today's `LINE_BATCH`. When the stack is
  full, fitting stops. Fitting and stacking stay two functions, and a long text in a small box fits at most 127 lines too many.
- **After an edit the lines may end too early:** the text got shorter, or the box larger. Fitting then goes on from the end of
  the last line. The first layout is the same step with no lines yet.
- `measure()` of a cut text states the size of all of it, so it asks for all lines. They then stay, and later edits keep them
  current for the usual `r` lines each. Lines behind the cut have no segments.
- The end before the marker is the left side of an ordinary line edge, shaped for that place by `Pricing`. The marker itself is
  shaped once per style, without the style's features, in the first font of the stack that has it. The search walks back
  by the clusters' advances and prices an edge only where the sum fits. 0.2.0 shapes text and marker again at every step.
- Tests edit at random on both sides of the cut from the first commit, and compare the records, the drawn glyph count and
  the draws with a fresh text, and with what a renderer holds after applying every publication.

## 5. What each setting repeats

Four steps: **fit** (breaks), **stack** (tops, columns, the cut), **place** (positions and segments), **records**. `r` are the lines
an edit fits, `L` all lines. A measurement needs fit and stack only; place and records wait for the frame.

| Setting                | Changing it repeats                                                                | What it adds to an edit                                                         |
| ---------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| exact width            | fit, stack, place; records of changed segments                                     | nothing, this is today's flat                                                   |
| at-most, unconstrained | the same                                                                           | the widest line, a fold over `L`; all lines placed again if it changed (below)  |
| height, `maxLines`     | stack; fit only for lines that were missing; place of lines that appear or go      | the test for the foot, once per stacked line                                    |
| `overflow`             | the last drawn line                                                                | with a marker: the last drawn line, if it or what follows it changed            |
| `align`                | place                                                                              | nothing                                                                         |
| `justify`              | place; fit as well if `minWordSpaceRatio` changes                                  | the spaces of the `r` lines counted; also the line that becomes or was the last |
| `letterSpaceExpansion` | place and the records of all lines                                                 | the records of the `r` lines                                                    |
| `firstLineIndent`      | fit from the first line until the breaks are the old ones; place of the first line | nothing                                                                         |
| `spaceBefore`          | stack; the positions of all lines, no records                                      | nothing                                                                         |
| `spaceAfter`           | nothing                                                                            | nothing                                                                         |
| columns                | as a new width                                                                     | the lines that change column, placed again                                      |

**Positions must have the bits of a new text.** They are the rounded sum of the line's start and the advances before the word.
Adding a difference to an old position rounds differently. So a line whose start changed along the line is placed again by the
same walk, which writes no record; a line that only changed its row keeps `move_lines`.

That makes two cases dearer. How often they occur, simulated with Inter's advances and greedy breaks, 200 edits per row:

| Text                         | Edit        | The widest line changes | Lines that change column, per border |
| ---------------------------- | ----------- | ----------------------- | ------------------------------------ |
| 1,000 characters, 25 lines   | a letter in | 8.5%                    | 0                                    |
| 1,000 characters, 25 lines   | a word in   | 37.5%                   | 0, most 1                            |
| 1,000 characters, 25 lines   | 500 in      | 54%                     | 12, most 14                          |
| 22,000 characters, 540 lines | a letter in | 1%                      | 0, most 1                            |
| 22,000 characters, 540 lines | a word in   | 0%                      | 0, most 1                            |
| 22,000 characters, 540 lines | 500 in      | 13%                     | 12, most 14                          |

The widest line matters only for centred, end-aligned and right-to-left text in a box without an exact width, and a justified
one. In a one-line label it changes with every letter, and then there is one line to place.

### What this should cost

From counts taken on the engine as it is, in million instructions in Node:

- A new width costs everything after shaping: 8.8 (Inter), 21.4 (Amiri) and 16.1 (Japanese) for about 2,500 words; 0.2.0 needs
  22.8, 66.5 and 19.1. Changing `align`, `justify`, `maxLines` or a height must stay below this, since it fits nothing or little.
- Measuring a new width in English at 200,000 characters costs 67.8 against 18.7 in 0.2.0, because flat also places and
  writes. With the frame it is 96 against 705. Both engines ran in the same harness in Node 26.5; an earlier 79.6 against 21.3
  came from another harness. "A new width, divided" says where it goes. The gate is ten widths measured and then one frame.
- A letter in a text of 200,000 characters costs 7.65 today. The fold for the widest line reads one number for each of about 4,400
  lines and is far below 1% of that. It is done only for boxes without an exact width.
- Justifying an edit counts the spaces of 2 lines in the median and 7 at 95% (English, 45 characters a line). 0.2.0 needs 124 for
  a letter in three justified columns at 22,000 characters.

### Facts of 0.2.0 to keep

- A line without a space is not stretched, `letterSpaceExpansion` or not. Justified Japanese without spaces therefore stays
  ragged. That is 0.2.0's behaviour and a question of its own, not to be changed in this step.
- The last **drawn** line counts as the last line for `lastLine`, also when text follows the cut. When a cut moves, the old and the
  new last line are both placed again.
- A line wider than its room begins at its start edge under every alignment.
- The remainder of a stretched line goes to its first spaces, one unit each, in the order in which the pen passes them. Segments end
  after spaces. In a left-to-right run the share is added before the next segment; in a right-to-left run a segment's spaces are
  drawn first, so its share moves the segment itself. Records stay in both. Underlines and carets need the share too.

## Line facts for the caret

`LayoutSource` asks for lines, fragments and glyphs. Everything is read from `FlatLine`, the cut and the segments. Nothing is kept
for the caret alone.

| Fact                        | From                                                                                                 |
| --------------------------- | ---------------------------------------------------------------------------------------------------- |
| line of an offset           | binary search over `cluster_start`                                                                   |
| line at a point             | the column first, then a binary search over `top`: tops rise within a column, not over the text      |
| `text_start`                | `bounds[cluster_start]`                                                                              |
| `text_end`                  | `bounds` at the line's end, before its hard break; at the cut's cluster on a cut line                |
| `clipped`                   | the offset is at or behind the cut                                                                   |
| top, baseline, height       | `top`, `top + above`, `height`                                                                       |
| column                      | one byte on the line, new; it fits the padding of `FlatLine`                                         |
| room                        | the column's width less the indent; the widest line in a box without an exact width                  |
| `origin`, an empty line's x | `line_start(line)`, the function that `place` starts its pen with, without stretch or hung spaces    |
| `paragraph_level`           | `levels.base(text_start)`                                                                            |
| glyphs with pen and level   | the line's segments in drawing order: the placement plus the advances inside the segment             |
| share of a space            | counted again from the line when it is read; it is a function of the line, its room and the settings |
| marker                      | the glyphs of the cut's segment, with the role `Ellipsis`                                            |

Two rules for whoever reads them:

- **A line may be measured but not placed.** After `measure()` the tops and breaks are current and the segments are not. A caret,
  hit test or glyph query first places what is owed.
- **A band may later hold several fragments** (exclusions). A reader should ask for `fragment_start` and `fragment_count` from the
  beginning, also while the answer is always one.

## Order of building

Each is a commit with its count before and after. Every test compares an edited text with a new one, and the lines with 0.2.0.

1. Divide a new width into fit, stack, place and records by count. Nothing changes. Done, see below.
2. Placing and writing wait for the frame, and the fit takes 16 clusters at once. Gate: ten widths, then a frame, at 1,000, 22,000 and 200,000 characters.
3. `line_start` with alignment, at-most and unconstrained widths, `firstLineIndent`, `spaceBefore`, `spaceAfter`.
4. The cut without a marker: `maxLines`, height, `visible` and `clip`; edits that make the text shorter than the box.
5. Justify. 6. Columns. 7. The marker, with `minWordSpaceRatio` and in lines of mixed direction.

A setting that is not used may cost an existing row at most 0.5%.

### A new width, divided

Million instructions in Node 24.18 for a new width, `measure()` and a frame, by marks between the steps. Culling runs in
TypeScript; the rest is in Wasm. What the marks do not cover is not listed, so a row does not add up to its total.

| Text             | Before the frame | Frame | Fit  | Stack | Place | Records | Measured lines | Published rows | Culling |
| ---------------- | ---------------- | ----- | ---- | ----- | ----- | ------- | -------------- | -------------- | ------- |
| English, 1,000   | 0.87             | 0.80  | 0.17 | 0.00  | 0.19  | 0.03    | 0.06           | 0.02           | 0.26    |
| English, 22,000  | 9.40             | 2.60  | 3.50 | 0.01  | 4.12  | 0.95    | 0.75           | 0.29           | 4.83    |
| English, 200,000 | 79.06            | 28.17 | 31.8 | 0.08  | 37.2  | 7.60    | 6.66           | 3.93           | 55.6    |
| Arabic, 22,000   | 36.01            | 8.24  | 3.43 | 0.01  | 10.2  | 21.6    | 0.73           | 0.85           | 5.74    |
| Japanese, 22,000 | 25.04            | 3.44  | 6.18 | 0.02  | 5.08  | 12.6    | 0.95           | 0.95           | 5.60    |

Placing and writing wait for the frame in step 2. That alone leaves English at 200,000 characters above 0.2.0. The rest is the
fit, and in the fit it is the scan over the clusters: without any line edges it costs the same.

### Fitting without reading every cluster by itself

One new width at 200,000 characters, in million instructions in Node 26.5. All ways but the last gave the same lines as today,
compared at every width. "End known" jumps to the end of each line from sums made beforehand, so nothing can save more than that.

| Way to fit                      | English | Arabic | Japanese | An edit pays, English       | Stored                 | Brotli    |
| ------------------------------- | ------- | ------ | -------- | --------------------------- | ---------------------- | --------- |
| Now                             | 32.0    | 31.4   | 52.7     | nothing                     | nothing                | -         |
| Sums per 64 clusters            | 14.9    | 11.1   | 41.7     | 3.3, of 5.5 for a letter in | 17 bytes for each 64   | + 227 B   |
| Sums per word                   | 10.0    | 10.0   | 38.3     | not built                   | 12 bytes for each word | not built |
| 16 clusters at once, not stored | 6.3     | 5.2    | 10.0     | nothing                     | nothing                | + 520 B   |
| End known                       | 5.6     | 4.0    | 12.9     | -                           | -                      | -         |

- **As built** it costs 12.5, 11.4 and 16.0, worked out from what a whole new width became cheaper. Brotli: 36 bytes less with
  flat, 34 more without. The table's 6.3, 5.2 and 10.0 were a trial with SIMD written by hand. The built one sums in plain
  loops, and the compiler makes no SIMD of them. Open: the same sums by hand.
- **Chosen: 16 clusters at once.** A sum over the next 16 advances is taken if it still fits and there is no hard break
  and no negative advance among them; else those 16 go one by one, as today. It needs word wrap and spaces that keep their
  width: with `minWordSpaceRatio` the fit stays as it is until the spaces are summed as well, which justify has to count.
- **Sums per 64** follow the cluster's index, so an edit moves every chunk behind it and they are summed again to the end of the
  text: half of it for an edit at a random place. The edit goes from 5.5 to 8.8 million. A line of about 170 clusters holds one or
  two whole chunks, so a good third of it is still read one by one. The Brotli cost is low only because today's engine has the
  same code in the module.
- **The old line edges** could bound the first jump, but at best that is "end known": 0.7 million less in English, 1.2 in Arabic
  and nothing in Japanese, for the old lines kept through the fit. Not worth it.
- 0.2.0 reads a text with spaces through its word index, one record a word, and a text without them through sums of 64 clusters.

What a measured width then costs before the frame, with placing and writing left to the frame. The last column is worked out
from the counts, not run.

| 200,000 characters | Now   | 0.2.0 | Step 2 alone | Step 2 and 16 at once |
| ------------------ | ----- | ----- | ------------ | --------------------- |
| English            | 67.8  | 18.7  | 29           | 8                     |
| Arabic             | 305.9 | 18.3  | 28           | 7                     |
| Japanese           | 199.2 | 57.0  | 55           | 17                    |

With the fit as built, and without step 2, a run gives 48.2, 285.4 and 161.3; 0.2.0 in the same run gives 18.0, 17.5 and 57.5.
The last column becomes about 6 dearer in every row until the sums are SIMD.

### Pastes that send more than 0.2.0

Median kB for an edit at a random place in 22,000 characters, flat / 0.2.0.

| Text     | 500 in    | 500 out   | Step that brings it under              | Expected |
| -------- | --------- | --------- | -------------------------------------- | -------- |
| Arabic   | 808 / 460 | 875 / 459 | words in text order                    | 222, 73  |
| Japanese | 666 / 505 | 590 / 539 | the measurement of 8, 16 and 32 ranges | open     |

- Arabic: most of it is records written again with the values they had, because a line's segments change their order. The
  expected numbers were counted with a trial of that order.
- Japanese: text order changes nothing. Of a mean of 762 kB in and 767 kB out, 349 and 441 are unchanged rows between two
  changed ones, sent along to keep the number of ranges at eight. Eight was never measured: the frame time with 8, 16 and 32
  ranges on WebGPU and WebGL2 decides first.
- Another 171 and 169 kB are segments cut anew. Japanese has no spaces at which lines settle again, so a paste moves the end of
  every line up to the next hard break: 125 and 120 lines of 243 on average. A line's end always cuts a segment, so at each one
  the segment that was cut there joins again and another one is cut: about 21 records a line. One segment may hold one line's
  glyphs only, since each has one placement.

### Room between ideographs

Justified Japanese stays as in 0.2.0. Stretching between ideographs could be added later without a new line fact, since the
share of a gap follows from the line, its room and the settings. It would cost the records of every stretched line, because
glyphs then move inside their segments, as they do with `letterSpaceExpansion`.

## Queries

`editing::Editing<S>` is already generic over `LayoutSource`. Flat implements that trait over its lanes: text, boundaries,
lines, fragments, the glyphs of a line, ligature carets. No query is written again. `glyphs()`, `split()` and the callbacks
read the same walk over a line's glyphs.

`move()` rests at every grapheme boundary in every script (`f93ef392b`), and nowhere else.

### What Bombadil judges

The stand-in only publishes. Every read is still answered by the retained engine, so on a flat run a rule says something about
flat only when its reads come from flat:

| Rules                                                    | Read from flat first                             |
| -------------------------------------------------------- | ------------------------------------------------ |
| `pixels`, `errors`, `idle`, `released`                   | nothing, they judge flat's publication today     |
| `layout`, `fonts`, `spaces` and every rule in `lines.ts` | `glyphs()`                                       |
| `selected`                                               | `glyphs()`, `rangeRects()`                       |
| `caret`                                                  | `caret()`, `move()`, `hitTest()`, `rangeRects()` |

`measure()` is called by an action, but no rule looks at its answer.

## Order and cost

The whole startup wasm must stay under 200 kB in Brotli. Flat with the VM is at 157.8 kB, so 42 kB are left. Costs are
measured on the VM build when a step is committed, against the commit before it.

| Step                                                         | Parts       | Brotli       |
| ------------------------------------------------------------ | ----------- | ------------ |
| 3. Decorations with several fonts                            | -           | 4.8 kB       |
| 4. Width modes, `measure()`                                  | 1, 2, 3     | not measured |
| 5. Several texts in a root, change format                    | publication | not measured |
| 6. Alignment, height, `maxLines`, clip, ellipsis             | 1, 3, 4     | not measured |
| 7. Queries                                                   | queries     | not measured |
| 8. Indents, spacing, columns, drop caps, regions, exclusions | 1           | not measured |
| 9. The box after a letter that no font has                   | decorations | not measured |

### State at version 37 of the shaper VM

Million instructions in Node 26.5, flat with the VM / 0.2.0, about 2,500 words.

| Text         | First layout  | New width   | Edit          |
| ------------ | ------------- | ----------- | ------------- |
| Inter        | 63.2 / 202.1  | 8.8 / 22.8  | 68.0 / 101.4  |
| Source Serif | 56.3 / 194.7  | 10.4 / 36.7 | 1.5 / 102.5   |
| Fredoka      | 61.8 / 190.8  | 14.3 / 40.4 | 1.7 / 110.7   |
| Amiri        | 149.5 / 389.7 | 21.4 / 66.5 | 141.0 / 368.0 |
| Devanagari   | 223.7 / 247.9 | 4.8 / 6.1   | 229.1 / 225.2 |
| Urdu         | 366.5 / 633.2 | 26.6 / 88.5 | 356.9 / 602.4 |
| Japanese     | 124.2 / 211.1 | 16.1 / 19.1 | 32.1 / 183.2  |

- The edits of Inter, Amiri, Devanagari and Urdu shape a whole run again. The VM's later flags end that.
- The first layout of 0.2.0 includes a new root, about 8 million. Flat was driven by its raw entry points, so the bytes of a
  request are missing on its side. Devanagari's first layout spreads widely.
- An older row for the first layout was wrong and must not be quoted: its harness moved the text by one letter, so 0.2.0 used
  its earlier work again.

A step that needs a condition on a setting outside the part named here is a sign that the part is wrong. Change the part.

## To settle while building

- Several slots in one band give a line several fragments. A `FlatLine` then is one fragment, and lines of a band share a
  block position. Whether the line table can be folded from that is to be tried in step 4, before step 8 needs it.
- Overflow of a cut text is stated against its full content, so `measure()` on a cut text fits the rest. The cost is to be
  timed; the retained engine does the same.

## Rules to take over from main

- **Exclusions.** A line that finds no room beside a box continues at the smallest lower edge (block end and margin) of the
  exclusions that cut its band, as CSS floats do, never by the height of the refused line. Row 19 of `fix/foundations`, with its
  tests.
- **Caret.** A stop at every grapheme boundary, with its x from the font's ligature caret or an even split (`f93ef392b`). The
  edge between glyphs is wrong for Tamil.
- **Room of a line.** Each line's room is recorded once, indent included. The start is computed after justification. Only a
  region made from the text's own width shrinks to the widest line; a region the caller gave keeps its size.
- **Spaces.** What hangs at a line's end and what takes word spacing are two flags, and no line starts with what hangs.
  Taken over with `6ac4afdf0`.
- **Ellipsis.** Whether a cut line fits is asked with the width the line was fitted with, narrowed spaces included
  (`minWordSpaceRatio`). Main compares the natural width and cuts a justified last line that fits. Test in step 6: justify,
  `minWordSpaceRatio` and `overflow: 'ellipsis'` together.
