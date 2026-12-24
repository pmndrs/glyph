---
type: Decision
title: 'Spaces, tabs and ideographic spaces hang at every line end'
description: 'The space, the tab and U+3000 hang at every line end and are never counted in alignment; other wide spaces keep their width.'
decision_status: Proposed
decided: '2026-12-24'
generated:
  by: process:docs-new
  at: '2026-12-24T02:26:42Z'
---

# Spaces, tabs and ideographic spaces hang at every line end

## Decision

The space (U+0020), the tab and the ideographic space (U+3000) hang at every line end: before a wrap, before a newline and at the
end of the text. They never push the word before them to the next line, and they are not counted when a line is aligned. They
keep their cluster and their place in the text. Every other space with a width, such as U+2003, U+2009, U+205F and U+1680,
keeps its width at a line end, and takes the word before it along when it does not fit.

## Why

D-257 lets the word space hang that ends a line. It does not name the ideographic space, which Chinese and Japanese text uses
in its place, and which takes room in Glyph today. Glyph keeps spaces as they are typed, so the browsers are measured with
`white-space: pre-wrap`: Chromium 149, Firefox 151 and WebKit 26.5, in Inter at 40 px, with `aa bb` and the space in question.
"Too narrow" is a box that ends in the middle of the space. "Counted" is how much of the space moves a centred or
right-aligned word; both alignments give the same.

| Space                          | Place                         | Too narrow: the word stays | Too narrow: counted | Fits: counted             |
| ------------------------------ | ----------------------------- | -------------------------- | ------------------- | ------------------------- |
| U+0020                         | Before a wrap                 | All three                  | Nothing             | Nothing                   |
| U+0020                         | Before a newline, end of text | All three                  | The part that fits  | All of it                 |
| U+3000                         | Before a wrap                 | Chromium, Firefox          | Nothing             | Nothing; WebKit all of it |
| U+3000                         | Before a newline              | Chromium                   | The part that fits  | All of it                 |
| U+3000                         | End of text                   | Chromium, Firefox          | The part that fits  | All of it                 |
| U+2003, U+2009, U+205F, U+1680 | Everywhere                    | None                       | Does not arise      | All of it                 |

[CSS Text 3](https://www.w3.org/TR/css-text-3/#white-space-phase-2), 4.1.2, asks for more: with `pre-wrap` "the UA must
(unconditionally) hang this sequence, unless the sequence is followed by a forced line break", and the sequence includes all
these spaces. No browser does so for the last row, and Glyph follows the browsers there.

## Consequences

This extends D-257. Glyph differs from `pre-wrap` on purpose where a paragraph ends: an ordinary or ideographic space there
does not move a centred word, as with `white-space: normal` in Chromium, and an ideographic space before a newline stays on its
line, as in Chromium alone.

No line starts with a gap, so the tab and U+3000 also hang where the line has no other place to break, as between a space and a
closing mark. With `aaaaaa`, a space, the space in question and `)`, in a box that ends behind the letters, the tab hangs in
Chromium and WebKit and starts the next line in Firefox. U+3000 hangs in Chromium alone; in Firefox and WebKit it starts the next
line. For U+3000 Glyph goes against the majority there on purpose: the closing mark would otherwise stand indented by a gap
that belongs to the line above.

The engine follows since `7fd0e2bc4`, but for a tab or an ideographic space right after a space where the line has no other
place to break. The browser property tests list that as the known fault `tab-starts-line`; both reduced tests,
`ideographic-space.test.mjs` and `tab-starts-line.test.mjs`, are in `benches/bombadil/faults`.
