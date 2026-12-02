---
type: Attestation
title: '@pmndrs/glyph-benchmarks at 0bd9dfa2'
description: 'Contributor intent for @pmndrs/glyph-benchmarks, awaiting verification.'
package: '@pmndrs/glyph-benchmarks'
concept: 'packages/benchmarks.md'
source: 'sha256:0bd9dfa2bf5efa0970988134221620bf21826c1291a162c1287a4af722724535'
generated:
  by: process:docs-attest
  at: '2026-12-02T02:44:06Z'
---

Rebaked the eight Slug render fixtures and their manifest (only last-column curve texels differ, uncompressed sizes unchanged); added msdf-row-end and slug-row-end scenes to typegpu-parity and pixi3d-parity and a row-end Slug-against-MSDF count to the v1 Slug proof, each failing above 16 opposite pixels. Concept scene counts updated. bake-check, fixture:slug-render:check, v1-bitmap (both shader sets), typegpu-parity, pixi3d-parity and pnpm check pass.
