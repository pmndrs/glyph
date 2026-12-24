---
type: Attestation
title: '@pmndrs/glyph-benchmarks at 165282e0'
description: 'Contributor intent for @pmndrs/glyph-benchmarks, awaiting verification.'
package: '@pmndrs/glyph-benchmarks'
concept: 'packages/benchmarks.md'
source: 'sha256:165282e01c4ee04a217b1e45db517ce0ac67d462e0fcdfe5306cfd13383b4342'
generated:
  by: process:docs-attest
  at: '2026-12-24T16:45:39Z'
---

Smoke test on Linux with a software GPU composites with Vulkan and launches headed under xvfb-run; the app publishes its driver only after every font loads. Rebased onto main with PR 423; checked the benches static check, docs:check, and the Chrome setup matrix on the CI runner.
