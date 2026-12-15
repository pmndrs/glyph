---
type: Log Entry
title: 'Archive the rejected MTSDF kernel experiments'
generated:
  by: process:docs-new
  at: '2026-12-15T18:44:32Z'
---

Retired the three rejected MTSDF kernel experiments from `mtsdf-core` and `mtsdf-baker`
([glyph](../packages/glyph.md), [generator admission](../planning/mtsdf-generator-admission.md),
[generation research](../planning/mtsdf-generation-research.md)). Nothing enabled them, and
`packages/glyph/rust/mtsdf-admission/evidence/simd-v0.json` had already selected scalar.

- `simd128-experiment`: explicit `simd128` quantization of one texel's four channels.
- `adjacent-texel-tile-experiment`: four adjacent texels evaluated through one shared edge traversal. It was 10.1%
  faster on bounded Node, but 1.5% slower in Chromium and 1.4% slower on complete Inter warm, for 10.9% more Brotli bytes.
- `adjacent-texel-simd-experiment`: that tile with a `simd128` line distance. It was 2.4% and 0.9% faster on bounded
  Node and Chromium, unchanged on complete Inter warm, for 11.4% more Brotli bytes.

The removed code is preserved in the closed, unmerged pull request
[pmndrs/glyph#389](https://github.com/pmndrs/glyph/pull/389). Its head branch `archive/mtsdf-kernel-experiments`
reverts the removal on top of `archive/mtsdf-kernel-experiments-base`, so the pull request's diff is exactly the
experiment code. The evidence JSON stays in the tree as the record.

The shipped `mtsdf-baker.wasm` keeps its raw size (599,689 bytes); gzip -9 moves from 235,778 to 235,776 bytes. Its
type, import, function, export, element and code sections are byte-identical. The only changes are 34 panic `Location`
line numbers in the data section, which moved because source lines were deleted. The other four Wasm artifacts are
byte-identical.
