---
type: Decision
title: 'Offer Zstandard as an opt-in raster compression'
description: 'A bake can compress rasters with Zstandard through the same option and filters; the loader fetches a small package-owned decoder for the first such font.'
decision_status: Accepted
decided: '2026-12-23'
generated:
  by: process:docs-new
  at: '2026-12-23T06:20:39Z'
---

# Offer Zstandard as an opt-in raster compression

## Decision

`zstd` is one more value of the `compression` option and field, beside `deflate` (still the default) and `none`. It
compresses the same filtered payloads, for MSDF, Slug and Bitmap. The decoder is the package's own `rust/zstd-decoder`,
in a Wasm file fetched for the first font that declares `zstd`. A page without such a font never requests it. The
[raster data contract](../raster-data-contract.md#payload-encoding-and-compression) owns the byte layout.

## Why

- It makes smaller files than `deflate`: Inter is 3.09 MB against 3.83 MB as MSDF, 0.48 against 0.54 as Slug, and 1.10
  against 1.28 as Bitmap.
- `DecompressionStream` has no `zstd` in Chrome 149, Firefox 151 or WebKit 26.5. A library decoder is about 30 kB
  gzipped, and the one in PR #408 needed a `data:` URL, which a strict Content Security Policy refuses. One that reads
  a single frame of known length needs no window, no streaming and no allocator, and is 4.3 kB gzipped.
- It stays opt-in because `deflate` needs no Wasm and no second request, and works on any Node that the package accepts.
  The decoder is requested once the font has arrived and names its compression, which costs a round trip. Inter MSDF
  still draws its first text sooner at 9 Mbps (3.06 s against 3.66 s), while every Slug font measured, and Bitmap below
  about 1 MB, draws it 20 to 60 ms later.
- Each payload is decompressed in an instance of its own, so its memory is released with it. An 8192² page would
  otherwise hold about 290 MB for as long as the tab is open.
- Level 19: level 22 is at most 0.7% smaller, and level 19 takes about as long as zlib level 9.

## Consequences

Baking with `zstd` needs Node 22.15 (23.8 on Node 23); the package's `engines` does not change, and an older Node gets an
error that names both. Versions from before this cannot load such a font. The decoder is Rust that the package has to
maintain; `tests/fuzz/zstd-decoder-fuzz-smoke.test.mjs` holds it to libzstd. This extends
[compress rasters inside the GLB](compress-rasters-inside-the-glb.md), whose statement that `DecompressionStream` is the
only decompressor now holds for the default only.
