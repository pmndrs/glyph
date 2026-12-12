---
type: Log Entry
title: 'Glyph facts are renamed glyph info'
generated:
  by: process:docs-new
  at: '2026-12-12T00:24:48Z'
---

The per-glyph record a handle can publish to materials (each glyph's layout index and pen origin) was called "glyph
facts". No other text library uses that word; HarfBuzz, Pango and Flutter call the per-glyph record glyph info, and
TextMesh Pro's `characterInfo` is the same idea used for the same purpose. The name is now glyph info everywhere, before
0.2.0 ships it.

The option was added after 0.1.0, so no released API changes and the migration guide needs no entry. What a caller of
the unreleased `main` sees:

| Before                                                 | After             |
| ------------------------------------------------------ | ----------------- |
| `glyphFacts: true` (Three, TypeGPU, PixiJS 3D configs) | `glyphInfo: true` |
| `aGlyphFacts` (PixiJS 3D shader-bit attribute)         | `aGlyphInfo`      |
| `glyphRecordFacts` (PixiJS 3D native-record field)     | `glyphRecordInfo` |

Inside the package the same rename covers the codec buffer ids (`glyph-typegpu/glyph-info` and its Three and PixiJS 3D
counterparts), the engine's semantic view masks (`glyphInfo`, `priorGlyphInfo`, `availableGlyphInfo` in the generated
ABI, from `SEMANTIC_VIEW_GLYPH_INFO` and its siblings in Rust), the deferred-measurement types (`DeferredGlyphInfo`,
`LineGlyphInfo`), five files named after the old term, and the comments and tests that used it. Unrelated uses of
"facts" (`LineFacts`, `FragmentFacts`, `ClusterLineFacts` and prose about layout) are unchanged. Earlier log entries,
attestations and decisions keep the old name; they describe the code as it was. The concept is described in
[the Glyph package concept](../packages/glyph.md).

Nothing but names changed. `pnpm check` and `pnpm test` pass (1573 package tests and 698 Rust tests among them),
`benchmark:typegpu-parity` reads 60 glyphs back with none disagreeing with `glyphs()`, and all 96
`benchmark:pixi3d-parity` images are byte-identical to `main`'s.
