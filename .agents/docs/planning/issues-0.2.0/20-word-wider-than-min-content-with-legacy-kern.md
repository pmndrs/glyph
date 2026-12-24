---
type: Issue Record
title: 'Issue 20: a word tears at its own minContentWidth when a kern table kerns the space'
description: 'A legacy kern table gives half of a pair to its second letter. A word loses the half it had from the space when it starts a line, so it is wider than minContentWidth says and breaks inside.'
status: draft
sources:
  - id: intrinsic-widths
    resource: ../../../../packages/glyph/rust/shaper/src/engine/cluster_state/layout_runs.rs
    title: Intrinsic width scan
  - id: decision-register
    resource: ../decision-register.md
    title: Decision register, D-372
generated:
  by: process:layout-correctness-review
  at: '2026-12-24T18:00:00Z'
---

# Issue 20: a word tears at its own minContentWidth when a kern table kerns the space

- **Severity:** later
- **Status:** open; no fix chosen

## What happens

A text laid out at its own `minContentWidth` should break only between words. With a font whose legacy `kern` table
kerns the space with the letter behind it, the widest word can break inside. `Yo oo.or` in the font below reports
58.77 px, and at that width it breaks as `Yo ` / `oo.o` / `r`.

600 random texts of kerned Latin letters, each laid out at its own `minContentWidth` under `word` wrap:

| engine                         | texts with a torn word |
| ------------------------------ | ---------------------- |
| `main` at 83c785157            | 241                    |
| `fix/foundations` at 59cd4437a | 241                    |

The font is a scratch copy of the Syncopate `kern` font with -300 units added between the space and `A V T Y W P a o v`,
in both orders. Eight unchanged fonts, two with a `kern` table among them, tear no word in the same test (run on
`fix/break-inside-words`, rebased on `fix/foundations`).

Such fonts are not rare. Of 788 font faces on one Mac (system fonts and this repository's fixtures), 135 kern through a
`kern` table, and 62 of those have negative pairs that begin with the space, among them Helvetica, Times New Roman and
Arial Narrow.

## Cause

HarfBuzz, and HarfRust with it, splits the value of a `kern` pair: one half shortens the first glyph, the other half
shortens and moves the second. In `a AV` the `A` is 1,453 units wide behind the space and 1,603 units alone. When the
word starts a line the space is no longer beside it, and the line correctly draws the wider `A`.

`intrinsic_widths_from_facts` adds up the widths of the paragraph as shaped, so it counts the narrow `A`. D-372 chose
this on purpose: pricing every such break shapes each word start once more, and that made every first layout slower.
A `GPOS` font that adjusts the second glyph of a pair with the space would have the same fault; none was found.

The engine in development for 0.3.0 calls the same function with the same widths. By reading, it has the same fault; the
test has not run there.

## What to look at first

The lost half depends only on the pair of the space and the first letter, so no shaping is needed while measuring:

1. Correct the width of a word at a line start by the pair's own value.
2. Let the baker mark a font that has such pairs at all, so that every other font pays nothing.

Measure the first layout before choosing. A fix is done when the test above reports 0 for such a font and the first
layout of the other fonts costs no more instructions.
