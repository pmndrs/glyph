---
type: Decision
title: '0.2 reads MSDF rasters baked by Glyph 0.1'
description: 'The runtime reads an MSDF raster keyed by the 0.1 generator (0.0.0) as well as the current one, so a font baked by Glyph 0.1 loads in 0.2.'
decision_status: Accepted
decided: '2026-12-18'
generated:
  by: process:docs-new
  at: '2026-12-18T15:47:03Z'
---

# 0.2 reads MSDF rasters baked by Glyph 0.1

## Decision

The MSDF decoder accepts a raster whose key was derived with generator version 0.0.0 (Glyph 0.1) as well as the
current one, and a FontFace that asks for MSDF loads such a raster when the file holds no current-generator raster.
The field is drawn as 0.1 drew it. The bake still writes only the current generator's key, so rebaking replaces it.

## Why

[#367](https://github.com/pmndrs/glyph/pull/367) made `MSDF_GENERATOR_VERSION` part of the raster key so that a bake
from an earlier generator would be baked again. In the runtime that went further than intended: loading a FontFace
loads every raster the file advertises, so a 0.1 file holding MSDF failed to load in every format, Bitmap and Slug
included (`MSDF raster key does not match its generation descriptor`, or `does not implement the declared "msdf"
format`). The 0.1.0 `r3f-hello-world` and `tres-playground` examples, migrated with `glyph migrate` against the
`0.2.0-canary-52f49ecf` package, built and then drew no text. The migration guide, `glyph migrate` and step 2 of the
[release runbook](../release-0.2.0-runbook.md) all state that 0.2 reads a 0.1 bake.

## Consequences

Narrows #367: the generator version still identifies the bake, and a rebake gets the overlap fix, but an older bake is
not refused. A later generator bump adds the version it replaces to `MSDF_READABLE_GENERATOR_VERSIONS` unless its
fields cannot be drawn by the current shader. `glyph-0.1-bake.test.mjs` loads a font baked by the published 0.1.0 CLI
in Bitmap, MSDF and Slug.
