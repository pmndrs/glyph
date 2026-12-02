---
type: Attestation
title: '@pmndrs/glyph-benchmarks at 35b15c23'
description: 'Contributor intent for @pmndrs/glyph-benchmarks, awaiting verification.'
package: '@pmndrs/glyph-benchmarks'
concept: 'packages/benchmarks.md'
source: 'sha256:35b15c23cfba6f1ebe40c15456dc8394470e19e46df061971403c854e1545b24'
generated:
  by: process:docs-attest
  at: '2026-12-02T01:05:41Z'
---

Added the standalone adapters Labs suite (React Fiber 10.0.0-alpha.6 and 9.7.0, Vue/Tres 5.8.3, TypeGPU recording root) from installed consumers, excluded from full; retired the two framework-publication rows that imported dist internals (full is now 220 identities); shared the TypeGPU recording host. Checked: benches tsc (app and scripts), oxlint, oxfmt, workflow and release-comparison tests, benchmark:workflow-check, actionlint, pnpm check, and three-arm adapters runs (branch 1719a8df vs canary e4e265b7 and vs 0.1.0) with every check passing.
