---
type: Log Entry
title: 'Measure the native grapheme spike against the shipped engine'
generated:
  by: process:docs-new
  at: '2026-12-12T02:35:02Z'
---

The September spike of an `Intl.Segmenter` grapheme helper for a micro JavaScript engine (issue #176) compared it with
the `unicode-segmenter` npm library, then the engine's JavaScript segmentation path. Since 0.2.0 the engine segments in
Rust and no source module imports that library, so the spike was re-applied on `main` with the shipped engine as its
baseline. The helper (`src/internal/native-graphemes.ts`) stays internal: no source module imports it, the packed files
exclude it and the package-size workflow refuses a production graph that contains it.

`glyph:native-grapheme-spike` now reads the engine's graphemes through the public `Text.boundary(position, 'grapheme')`
on the built Wasm. On Node 24.18.0 (ICU 78.3, Unicode 17), darwin-arm64, Apple M4, `Intl.Segmenter`, the engine and the
`unicode-segmenter` test oracle each pass all 766 Unicode 17 GraphemeBreakTest vectors and the helper equals the engine
on every one; `tests/integration/native-grapheme-agreement.test.mjs` keeps that checked. Over the vectors the helper
takes 0.844 ms a pass against 0.973 ms to query boundaries the engine already holds and 11.658 ms to set each text and
query it, which includes shaping and layout. The helper is 418 gzip bytes alone. No size is claimed for the engine's
grapheme segmentation: its tables and pass are shared with word, sentence, emoji and line-break work inside the
531,540 gzip byte shaper Wasm. The measurements, and what each includes, are in
[the Glyph package concept](../packages/glyph.md).
