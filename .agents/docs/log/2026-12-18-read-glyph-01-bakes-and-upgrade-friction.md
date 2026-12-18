---
type: Log Entry
title: 'Say to rebake 0.1 MSDF bakes and remove upgrade friction'
generated:
  by: process:docs-new
  at: '2026-12-18T15:47:08Z'
---

Upgrading the 0.1.0 `r3f-hello-world` and `tres-playground` examples to the 0.2 canary from npm, as a customer would,
found three problems. A font baked by 0.1 with MSDF does not load in any format, since #367 put the generator version
in the raster key and loading reads every raster a file holds. That stays a breaking change: the release notes and the
[migration guide](../../../packages/glyph/MIGRATION-0.2.md) now name it, and the three load errors such a font reaches
end by saying to bake it again, which `glyph-0.1-bake.test.mjs` checks against a font baked by the 0.1.0 CLI. The guide
said npm only warns about a Fiber v10 prerelease older than alpha.6; `npm install` fails with `ERESOLVE`, so the guide,
the release notes and the `fiber-v10` finding now say to move Fiber in the same install. The guide also shows
`npx -p @pmndrs/glyph@0.2 glyph migrate`, which runs before installing 0.2.
