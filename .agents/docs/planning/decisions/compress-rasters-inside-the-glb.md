---
type: Decision
title: 'Compress rasters inside the GLB with filters and zlib'
description: 'Built-in rasters can be baked as filtered zlib streams inside a valid GLB, as an opt-in raster version 1.'
decision_status: Accepted
decided: '2026-12-22'
generated:
  by: process:docs-new
  at: '2026-12-22T23:23:21Z'
---

# Compress rasters inside the GLB with filters and zlib

## Decision

Compression is a filter plus zlib applied to each payload inside the GLB, written as raster version 1 only when the baker
asks for it (`compress`, `--compress`). The browser's `DecompressionStream` is the only inflater: no compression
dependency or Wasm module is added. The default bake stays version 0. The
[raster data contract](../raster-data-contract.md#raster-version-1-compressed-payloads) owns the byte layout.

## Why

- Zstandard (PR #408) needs a decoder shipped with the package. `DecompressionStream` is already in the browser: no
  Wasm, no Content Security Policy exception, no added supply chain.
- A gzipped `.glb` is not a valid GLB, and hosts differ in whether they compress `.glb` at all. Compressing inside the
  file works the same on every host.
- Bitmap pages are deflated without a filter: every image filter tried made them larger.

## Consequences

Compressed MSDF files are larger than PR #408's Zstandard ones (Inter: 3.83 MB against 3.18 MB), so they are slower to
load on slow networks. Loaders from before version 1 cannot read it, which is why it is opt-in. A second named compression
can be added later as another raster version. Supersedes nothing.
