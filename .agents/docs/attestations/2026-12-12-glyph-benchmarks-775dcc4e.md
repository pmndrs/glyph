---
type: Attestation
title: '@pmndrs/glyph-benchmarks at 775dcc4e'
description: 'Contributor intent for @pmndrs/glyph-benchmarks, awaiting verification.'
package: '@pmndrs/glyph-benchmarks'
concept: 'packages/benchmarks.md'
source: 'sha256:775dcc4e0b6390ed47923fa39838ad562c78bd1da9c24213af9d0aa9cfb2d9af'
generated:
  by: process:docs-attest
  at: '2026-12-12T02:35:23Z'
---

measure-package-sizes.mts now also refuses a production graph that contains packages/glyph/dist/internal/native-graphemes, the internal grapheme spike module; no measurement or benchmark behaviour changed. Checked with pnpm check, exit 0.
