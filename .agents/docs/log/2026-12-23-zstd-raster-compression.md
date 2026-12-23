---
type: Log Entry
title: 'Zstandard raster compression'
generated:
  by: process:docs-new
  at: '2026-12-23T06:20:40Z'
---

- `glyph bake --compression=zstd`, and `compression: 'zstd'`, store the MSDF, Slug, and Bitmap rasters as Zstandard
  frames, smaller than the default `deflate` ([decision](../planning/decisions/zstd-raster-compression.md),
  [contract](../planning/raster-data-contract.md#payload-encoding-and-compression)).
- The loader fetches `dist/zstd-decoder.wasm`, built from `rust/zstd-decoder`, for the first font that declares it.
- `src/node/raster-deflate.ts` is now `src/node/raster-compress.ts`, and the validators report a damaged payload as
  `COMPRESSED_PAYLOAD` instead of `DEFLATE_INVALID`.
