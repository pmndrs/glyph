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
| `firstLineIndent`                   | the start side of the first slot                         |
| `spaceBefore`, `spaceAfter`         | the block position after a hard break                    |
| drop cap, exclusions                | a smaller slot, or several beside each other in one band |

An edit stops fitting when a line starts at the same cluster as an old one **and the slot state is the same**. With a
constant slot, the block position is not part of that state, so today's edits cost what they cost now. Where slots
depend on it, a line that grows can move every line after it, as it must.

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

A cut is a line count and, for an ellipsis, the cluster the last line ends at and the marker after it. `maxLines` gives the
count; height gives it through "no slot"; clip and ellipsis differ only in the marker. The marker is an island, like the
corrected edge of a line, so it has a segment, records and a style and needs no table of its own.

- Lines past the cut are not fitted, unless `measure()` asks for the full content.
- Whether a line follows the cut is part of the cut. An edit past it can turn the marker on or off, and otherwise draws nothing.
- Tests edit at random on both sides of the cut from the first commit, and compare the records, the drawn glyph count and
  the draws with a fresh text, and with what a renderer holds after applying every publication.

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
