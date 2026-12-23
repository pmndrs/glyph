---
type: Attestation
title: '@pmndrs/glyph at eaa37efd'
description: 'Contributor intent for @pmndrs/glyph, awaiting verification.'
package: '@pmndrs/glyph'
concept: 'packages/glyph.md'
source: 'sha256:eaa37efd93a490fa8d126378fde9cf41116dfc04ad950409e3970a61c672c8dc'
generated:
  by: process:docs-attest
  at: '2026-12-22T20:20:00Z'
---

Simplified the recovery code without changing behaviour: one Attempt type, one stopped-engine record, no code for a disposed default handle. A trap in every engine call of an update, a restart and a dispose is swept, and a refused registration stops the engine. Checked with all node and build tests, the TypeScript and lint gates, deliberate breakage of the built code, and in Chrome by failing the shaper and font requests twice.
