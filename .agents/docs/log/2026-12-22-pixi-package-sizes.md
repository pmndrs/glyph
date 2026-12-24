---
type: Log Entry
title: 'The size report covers the PixiJS 3D entries'
generated:
  by: process:docs-new
  at: '2026-12-22T20:18:45Z'
---

The pull-request size comment now lists `@pmndrs/glyph/pixi3d` and `@pmndrs/glyph/pixi3d/react`
([benchmarks](../packages/benchmarks.md)). The first was measured but not shown, and the second was not measured. Its
measurement also fails if the entry pulls in a peer. A base commit measured before a surface was added is accepted, and
the comment marks that surface as new.
