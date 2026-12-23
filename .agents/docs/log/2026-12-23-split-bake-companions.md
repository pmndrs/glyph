---
type: Log Entry
title: 'Split bakes check, reuse and publish their companions'
generated:
  by: process:docs-new
  at: '2026-12-23T07:03:00Z'
---

Fixed three faults of `glyph bake --split` in [`@pmndrs/glyph`](../packages/glyph.md). Freshness now reads each
companion's own extension, so an unchanged split bake is up to date. A staged bake (`--check`, `--glyph-map`) keeps the
published name, because the core records its companions' names; `--check` compares every file it wrote, and
`--glyph-map` publishes the companions it used to drop.
