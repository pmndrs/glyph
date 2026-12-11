---
type: Attestation
title: "@pmndrs/glyph-benchmarks at c2d63b88"
description: "Contributor intent for @pmndrs/glyph-benchmarks, awaiting verification."
package: "@pmndrs/glyph-benchmarks"
concept: "packages/benchmarks.md"
source: 'sha256:c2d63b88cd72598bfae3948c3af866688737b723111ba65578229ae4aa292036'
generated:
  by: process:docs-attest
  at: '2026-12-07T21:15:15Z'
---

measure-package-sizes excludes /packages/glyph/dist/pixi3d/react from the PixiJS 3D renderer's initial closure, so the size report fails if /pixi3d starts loading its @pixi/react binding. No benchmark, fixture or reported number changed; the size report was not rerun.
