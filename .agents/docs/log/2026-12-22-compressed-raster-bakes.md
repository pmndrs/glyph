---
type: Log Entry
title: 'Compressed raster bakes'
generated:
  by: process:docs-new
  at: '2026-12-22T23:23:21Z'
---

- `glyph bake --compress`, and `compress` on `bakeFont` and `bakeProject`, write MSDF, Slug, and Bitmap rasters as raster
  version 1: filtered zlib streams inside the GLB ([decision](../planning/decisions/compress-rasters-inside-the-glb.md),
  [contract](../planning/raster-data-contract.md#raster-version-1-compressed-payloads), [glyph](../packages/glyph.md)).
- Bakes without the option are byte-identical to before. Glyph versions from before this change cannot read version 1.
