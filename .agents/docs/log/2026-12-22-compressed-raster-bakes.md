---
type: Log Entry
title: 'Compressed raster bakes'
generated:
  by: process:docs-new
  at: '2026-12-22T23:23:21Z'
---

- Bakes compress the MSDF, Slug, and Bitmap rasters by default, as filtered zlib streams inside the GLB
  ([decision](../planning/decisions/compress-rasters-inside-the-glb.md),
  [contract](../planning/raster-data-contract.md#payload-encoding-and-compression)). `--compression=none` and
  `compression: 'none'` opt out.
- Each raster declares `payloadEncoding` and `compression`. A file with neither loads as uncompressed KTX2 data.
- Checked-in fonts and apps are not yet rebaked. Tests that validate `benches/fixtures/rendering` against the schemas
  need those fixtures rebaked with `--compression=none`.
