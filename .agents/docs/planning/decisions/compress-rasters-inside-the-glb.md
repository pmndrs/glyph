---
type: Decision
title: 'Compress rasters inside the GLB by default, declaring encoding and compression'
description: 'Built-in rasters are baked as filtered zlib streams inside a valid GLB unless the baker asks for none; each declares payloadEncoding and compression.'
decision_status: Accepted
decided: '2026-12-22'
generated:
  by: process:docs-new
  at: '2026-12-22T23:23:21Z'
---

# Compress rasters inside the GLB by default, declaring encoding and compression

## Decision

A Node bake filters each built-in raster payload and compresses it with zlib inside the GLB. `--compression=none` or
`compression: 'none'` writes it uncompressed. Each raster declares `payloadEncoding` (the arrangement of its bytes) and
`compression` (the algorithm); users only choose a compression. The browser's `DecompressionStream` is the only
inflater: no compression dependency or Wasm module is added. The
[raster data contract](../raster-data-contract.md#payload-encoding-and-compression) owns the byte layout.

## Why

- Zstandard (PR #408) needs a decoder shipped with the package. `DecompressionStream` is already in the browser: no
  Wasm, no Content Security Policy exception, no added supply chain.
- A gzipped `.glb` is not a valid GLB, and hosts differ in whether they compress `.glb` at all. Compressing inside the
  file works the same on every host, so it is the default.
- A raster version per algorithm would change the fingerprint for the same data. Two declared fields keep the data's
  identity, and let a later algorithm reuse the same encodings.
- Bitmap pages are deflated without a filter: every image filter tried made them larger.

## Consequences

Fonts baked by 0.2 need 0.2 to load. Files without the two fields still load. A host that serves `.glb` with Brotli can
give a smaller Bitmap or Slug download from uncompressed data. Compressed MSDF files are larger than PR #408's
Zstandard ones (Inter: 3.83 MB against 3.18 MB). Supersedes nothing.
