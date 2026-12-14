---
type: Attestation
title: '@pmndrs/glyph-feature-tour-shared at 166748b9'
description: 'Contributor intent for @pmndrs/glyph-feature-tour-shared, awaiting verification.'
package: '@pmndrs/glyph-feature-tour-shared'
concept: 'packages/feature-tour-shared.md'
source: 'sha256:166748b9a8e1db9d7f7070980d76c88b577bfe3d5585ddcf6de8f9c75f7d5055'
generated:
  by: process:docs-attest
  at: '2026-12-14T16:29:57Z'
---

Moved every tour text (plain, editing, live, motion, per-glyph, rich, flow) into TextSpec data and added the input binding, registry, page transforms, canvas capture, verifyMountedTour, the ./three page output and wave material, the font-license Vite plugin and the live-check runner. verify.ts is unchanged. Checked: package check exit 0; all four tours' live checks pass on it.
