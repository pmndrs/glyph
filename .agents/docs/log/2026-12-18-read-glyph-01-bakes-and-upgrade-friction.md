---
type: Log Entry
title: 'Read 0.1 MSDF bakes and remove upgrade friction'
generated:
  by: process:docs-new
  at: '2026-12-18T15:47:08Z'
---

Upgrading the 0.1.0 `r3f-hello-world` and `tres-playground` examples to the 0.2 canary from npm, as a customer would,
found three problems. A font baked by 0.1 with MSDF did not load in any format; the runtime now reads 0.1 MSDF rasters
([decision](../planning/decisions/read-glyph-01-msdf-bakes.md)) and a test loads a font baked by the 0.1.0 CLI. The
[migration guide](../../../packages/glyph/MIGRATION-0.2.md) said npm only warns about a Fiber v10 prerelease older
than alpha.6; `npm install` fails with `ERESOLVE`, so the guide and the `fiber-v10` finding now say to move Fiber in
the same install. The guide also shows `npx -p @pmndrs/glyph@0.2 glyph migrate`, which runs before installing 0.2.
After the fix both apps migrate, typecheck as they did on 0.1.0, build, and draw in Chromium with their 0.1 fonts.
