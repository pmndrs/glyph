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
- Each `zstd` payload decompresses in a task of its own. Inter MSDF had blocked the page for 107 ms; it now blocks for
  12 ms, against 10 ms with `deflate` (Chrome 159, Apple silicon, medians of five).
- Every Wasm file the package ships loads through `loadPackagedWasm()`, which also reads one that a bundler inlined as a
  `data:` URL. The package exports `./zstd-decoder.wasm`, and CI's size comment measures it.
- `benches/fixtures/rendering/*-zstd.font.glb` are copies of the Inter and CJK fixtures, written by
  `fixture:zstd-render:generate`. Every other font keeps the default compression.
