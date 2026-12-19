---
type: Log Entry
title: 'One error for a 0.1 MSDF font in every format'
generated:
  by: process:docs-new
  at: '2026-12-19T04:55:09Z'
---

Verifying canary `0.2.0-canary-068695ce-20261219` found that a font baked by 0.1 with `--msdf` failed differently by
requested format. Bitmap and Slug rejected with a plain `TypeError` from the MSDF decoder's raster-key check, so a
`GlyphFontError` check missed them. MSDF rejected with `RASTER_SOURCE_UNAVAILABLE`, asking for retained source bytes:
the requested 0.2 key missed and the loader went to runtime generation without ever reading the 0.1 raster.

The decoder now throws `GlyphFontError` with reason `RASTER_REBAKE_REQUIRED`, since the font file and its remedy are the
caller's. When a load cannot generate a requested raster (no runtime baker, or no retained source), it first decodes
any raster the font carries in that format under another key, so the decoder's error is the answer; a readable one
leaves the generation error as it was, and only that failing path pays for the decode. All three requests now reject
with the same class, reason and message, ending `a font baked by an earlier Glyph has to be baked again`.
`glyph-0.1-bake.test.mjs` checks that, and checks that a font the published 0.1.0 CLI baked without `--msdf` still loads
in Bitmap and Slug. The CHANGELOG, the [migration guide](../../../packages/glyph/MIGRATION-0.2.md), the
[glyph concept](../packages/glyph.md) and step 2 of the [0.2.0 runbook](../planning/release-0.2.0-runbook.md) say so.
