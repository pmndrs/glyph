---
type: Log Entry
title: 'Three text.font returns the font as given'
generated:
  by: process:docs-new
  at: '2026-12-18T07:16:55Z'
---

Three `text.font` now returns the font as given instead of the Fonts the text leased for the faces it names
([decision](../planning/decisions/three-text-font-returns-input.md)). A leased Font read back could be disposed by the
caller, breaking the text, or passed to another text that broke when the first changed font. The text keeps the
authored value beside its resolved state; tests read the leases through the internal `boundTextFont()`, and a new
integration test proves that neither reuse nor disposal of what `text.font` returns reaches a text's lease. The
[glyph concept](../packages/glyph.md) now says every renderer reads back the input.
