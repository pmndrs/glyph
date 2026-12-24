---
type: Decision
title: 'A word too long for its line breaks between any two graphemes'
description: 'A word wider than its line breaks at the last grapheme that fits, also where shaping reaches across; both sides are shaped again.'
decision_status: Proposed
decided: '2026-12-24'
generated:
  by: process:docs-new
  at: '2026-12-24T06:07:00Z'
---

# A word too long for its line breaks between any two graphemes

## Decision

With character wrap a line ends before the first grapheme that does not fit. With word wrap the same holds inside a word that
is wider than its line, and only there. A place inside a grapheme is never one, and a line holds at least one grapheme. Where
shaping reaches across the place, as between two kerned letters, both sides are shaped or corrected again, and the place counts
with the widths they then have. With `wrap: 'none'` nothing breaks.

## Why

The engine leaves out places that shaping calls unsafe. Where a font kerns every pair of a word, no place is left: `AVAVAV` in
Inter at 32 px is drawn 121 px wide in a column of 50 px, with either wrap mode. The flat engine breaks it. So do all browsers,
measured with `overflow-wrap: break-word` and with `word-break: break-all`, which give the same here:

| Text             | Font, 32 px | Width | Chromium 149     | Firefox 151      | WebKit 26.5      |
| ---------------- | ----------- | ----- | ---------------- | ---------------- | ---------------- |
| `AVAVAV`, kerned | Inter       | 50 px | `AV`, `AV`, `AV` | `AV`, `AV`, `AV` | `AV`, `AV`, `AV` |
| `ffiffi`         | Amiri       | 50 px | `ffiff`, `i`     | `ffi`, `ffi`     | `ffiff`, `i`     |
| `سلام`, joined   | Amiri       | 30 px | after 2 letters  | after 2 letters  | after 1 letter   |

So browsers also break inside a ligature and between joined letters, though not all at the same letter.

## Consequences

This replaces the part of D-189 that lets word wrap fall back to safe boundaries only and character wrap accept only those. It
also replaces the part of D-352 that intersects the breaks inside a word with the boundaries that HarfRust calls safe. The
legal breaks between words stay as they are.

The flat engine breaks between kerned letters; whether it does inside a ligature is not measured. The retained engine does not; its known fault is `kerned-word-never-breaks`, with a reduced test of
that name in `benches/bombadil/faults`. If its present correction cannot do this at a small cost, the fault ends with that engine.
