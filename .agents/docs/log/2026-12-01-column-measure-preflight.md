---
type: Log Entry
title: 'Refuse columns with no positive measure at the input boundary'
generated:
  by: process:docs-new
  at: '2026-12-01T18:48:35Z'
---

Issue [#322](https://github.com/pmndrs/glyph/issues/322): `layout.columns` whose gap leaves no positive column
measure (for example two columns, gap 20, exact width 10) were accepted by `update()`/`set()` and only refused when the
geometry compiled. The [glyph](../packages/glyph.md) TypeGPU text then threw from `measure()` and `glyph.shape()` until the
next valid update. The derived-measure check moved from `compileEngineGeometry` into `normalizedColumns`, which every host
already calls on caller input before adoption (and which `compileEngineGeometry` still calls), so the update itself throws
a `GlyphInputError` (the read-time throw was a bare `RangeError` with the same message) and the text keeps its
accepted measurement and draw. A public TypeGPU regression in `tests/package/typegpu-integration.test.mjs` covers refusal, the retained
measurement and draw, and a valid correction measured against a text created with it.
