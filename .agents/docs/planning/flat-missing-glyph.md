---
type: Plan
title: One missing glyph for the whole engine
description: Design for the box the flat engine draws when no font of a stack has a character. Approved; nothing is built.
status: draft
sources:
  - id: flat-engine
    resource: ../../../packages/glyph/rust/shaper/src/engine/state/flat.rs
    title: The flat paragraph engine
  - id: decoration-program
    resource: ../../../packages/glyph/src/config/decoration.ts
    title: The rectangles every renderer draws without a font
generated:
  by: process:flat-engine-lane
  at: '2026-12-23T00:00:00Z'
---

# One missing glyph for the whole engine

Decided by the user: when no font of the stack can show some text, the engine draws one missing glyph, the same
whatever the font. A font's glyph 0 is not used for it. The rest of this note is the approved design.

## In short

A grapheme cluster no font has becomes a hollow box of a fixed size, made of **four rectangles of the decoration
program**. Every renderer draws that program today, for underlines, without a font or an atlas. No renderer has to
change, and no format needs a new asset.

## What today's engine does

- The font that lacks a cluster hands it to the next. The last font of the stack keeps what it lacks too, and its
  glyph 0 is drawn: its shape, its width, from its atlas. Prepared fonts keep the outline of glyph 0 for this.
- `missingGlyphCount` counts glyphs with id 0.
- A cluster moves as a whole. A mark that no font has therefore takes its letter to the last font of the stack, even
  if the first has the letter.
- A character that is meant to be invisible is hidden by the shaper, not reported missing.

## The box

| Property | Value                                                                                        |
| -------- | -------------------------------------------------------------------------------------------- |
| Advance  | 0.7 em, plus letter spacing                                                                  |
| Outline  | 0.6 em wide and 0.7 em high, standing on the baseline, 0.05 em from both ends of the advance |
| Stroke   | 0.05 em, inside the outline                                                                  |
| Colour   | the text's, with its material and opacity                                                    |
| Line     | the ascent and descent of the first font of the stack; the box asks for no more room         |

The numbers are a first choice to look at, not measured from anything. Constants in the engine, no option.

## Behaviour

- **One box for each grapheme cluster**, however many characters it has: a family emoji is one box.
- **Finding it.** As today, from the shaper's output: the last font of the stack reports glyph 0. That text then
  becomes a run of its own without a font. So it is shaped once, when it comes in. An edit elsewhere, a new width
  or another size does not shape it again. An edit inside it shapes only what was typed.
- **Everything else treats it as the text it is.** Levels, breaks, word boundaries, caret stops and selection come
  from the characters, which the engine keeps. A box in Arabic text runs right to left.
- **Invisible stays invisible.** A cluster of nothing but default-ignorable characters, controls or line ends has
  no box and no advance. A space no font has is a gap of its Unicode width in em, and no box.
- **A fallback font that arrives later** changes the stack. The ranges without a font are edited in place: they are
  shaped again and nothing else is. Their glyphs get new ids, which is right, because they are other glyphs.
- **Stable ids and counts.** A box is one glyph: one id, one entry in `glyphs()` with glyph id 0, one in
  `missingGlyphCount`. Its ink is the outline above.

## Glyph 0 in a cluster some font can start

If no font has the whole cluster but one has its first visible character:

- Use the first font that has that character, so the letter is drawn as in the text around it.
- For each glyph 0 left, draw a box after the letter, inside the same cluster. The reader sees the letter, and that
  something is missing. Dropping the glyph would hide the fault.
- The same if a font's own rules produce glyph 0 from characters it has.

One box for the whole cluster would be simpler, but it would hide a letter the font has.

## What changes for users in 0.3.0

- Missing text looks the same in every font and format. It is no longer the font's own shape, so text with missing
  characters can wrap differently.
- `missingGlyphCount` counts boxes. Today it counts glyphs, so a cluster of several missing characters counts lower.
- A letter with a missing mark stays in its own font.
- A custom text material meets a box as `context.kind === 'decoration'`, not as a glyph. Effects that move or colour
  glyphs by `glyphIndex` get the box's index for all four rectangles; outlines and shadows do not apply to it.
- `Text.split()` in Three returns glyphs and decorations. Boxes would come out with the decorations, as four
  rectangles, and not as an object of their own.
- Fonts no longer need the outline of glyph 0. Leaving it out is a change to the baker and saves bytes; it can follow.

## Who does what

- **Engine:** the run without a font, the box's metrics, the four rows, the count.
- **Renderers:** nothing new. Bitmap, MSDF and Slug draw the same pixels, because none of the three draws the box.
- **After decorations.** Flat does not publish decoration rows yet. That is the next group in the parity order, and
  the box adds four rows for each cluster to it.

A hollow rectangle in one row, with the stroke in the row's flags, would save three rows. It would change the
decoration shader of every renderer, for text that should be rare. Not recommended.

## Proof

- Seeded edits with characters no font of the stack has, in each direction: edited equals set at once.
- Boxes against positions written by hand from the table above.
- The shaper's work counter stays at zero for edits outside the box and for new widths.
- A font added later gives the same rows as a stack that had it from the start.
- `benchmark:flat-draw` draws one text with boxes in all three formats and requires equal box pixels.

## Decided on 2026-12-23

1. A letter some font has is drawn with a box after it.
2. The box is plain and hollow. Its numbers stay in one place in the engine, so that the look can change after the
   user has seen it.
3. Custom materials get a box as a decoration, with its glyph index on all four rectangles.

The 0.3.0 notes must say the third, and that `Text.split()` returns boxes with the decorations. Built after
decorations, starting with one scene that shows the box in all three formats.
