---
type: Attestation
title: '@pmndrs/glyph-benchmarks at 9acfb171'
description: 'Contributor intent for @pmndrs/glyph-benchmarks, awaiting verification.'
package: '@pmndrs/glyph-benchmarks'
concept: 'packages/benchmarks.md'
source: 'sha256:9acfb171582db7182d4be41b6f06f9b67d674199cb9b2e978285d706329a3969'
generated:
  by: process:docs-attest
  at: '2026-12-12T02:33:32Z'
---

Rebased the live-playground restructure onto main, keeping main's DPR propagation, GPU-timer retirement test and Billboard Labels label. benches check, 169 unit tests, build, benchmark:responsive, benchmark:raster-comparison and the 36-cell benchmark:presentation-performance sweep pass; benchmark:presentation fails identically on unmodified main (editorial expected 3 draws, received 1).
