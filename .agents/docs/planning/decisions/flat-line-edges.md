---
type: Decision
title: 'A line edge is a second source of glyphs'
description: 'In the flat engine an unsafe legal break inside a run is always taken, and each side is shaped for its own line.'
decision_status: Accepted
decided: '2026-12-23'
generated:
  by: process:docs-new
  at: '2026-12-23T23:55:39Z'
---

# A line edge is a second source of glyphs

## Decision

In the flat engine a line may end wherever the wrap mode allows it. The mode decides that in one place, `derive_break`: Unicode's
line breaks under `word`, every grapheme boundary under `character`. If shaping reaches across the place, and both sides are in
one run, the clusters beside it are shaped again as the end of one line and the start of the next. The break is never refused.

These clusters are a second source of glyphs. They have the same lanes as the paragraph's clusters and are drawn by the same walk,
in the direction of their run. What another paragraph line holds has no say in it.

An edge reaches as far as the change does: until a boundary that is safe in the paragraph is also safe in the new shaping,
whatever text follows. The clusters past that boundary are shaped with it, so that the flag is known, but not drawn. If shaping
would have to look at as many clusters as the line has, or if the two edges of a line meet or touch in one run, the whole line is
shaped again. The fit uses the width that is drawn. Only while the end of a line is not known yet does it use an estimate for its
start, from `ISLAND_CAP` clusters at most.

## Why

The earlier rule asked whether the paragraph could be drawn without reordering. One Arabic word then took away breaks in Latin
lines elsewhere, and right-to-left lines did not break after a space when the next word was unsafe to break. HarfBuzz's flags
speak of the glyphs it returned. A letter that is shaped again can kern with a letter past a boundary that was safe before, so
the reach has to be read from the new shaping too.

`a_line_is_drawn_as_its_text_alone` holds each line against the same text laid out alone, in Fredoka, Source Serif 4, Inter,
Amiri and Noto Sans Devanagari.

## Consequences

- Replaces D-372 for the flat engine, with its two exceptions: a break inside a ligature is no longer refused, and a space at the
  end of a line no longer keeps the paragraph's glyphs. `"(12) apples"` in Inter now ends its first line with the raised `)`, as
  HarfBuzz draws `(12) `. Chrome draws the low one.
- The retained engine keeps D-372 until it is deleted.
- Joined text without spaces shapes several times: one layout of a repeated Arabic word in Amiri under `character` shapes each
  letter three to seven times. That holds from 1,000 to 10,000 letters and from two to 45 lines per 1,000, so it grows with the
  text and not faster.
- An edge stops at the end of its run. A break between two styles inside a joined Arabic word counts as safe, as before.

## The space that ends a Latin line of a right-to-left paragraph

It takes the paragraph's level (UAX 9, rule L1), so it stands left of the letters. Measured in a `dir=rtl` box with
`white-space: pre-wrap`, by the rectangle of the space. A painted underline agreed in every case:

| Line ends at        | Chromium 149 | Firefox 151 | WebKit 26.5 | Flat |
| ------------------- | ------------ | ----------- | ----------- | ---- |
| a wrap              | left         | right       | left        | left |
| a newline           | left         | left        | left        | left |
| the end of the text | left         | left        | left        | left |

Arabic on another line, before or after, changes none of them. The retained engine puts it right when the paragraph holds
only left-to-right text. Under `white-space: normal` browsers give the space no width, and there the rectangle says nothing.
To repeat, run `node scripts/hanging-space-sides.mts` in `benches`.
