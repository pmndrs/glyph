---
type: Log Entry
title: 'Docs site follows sil-green-77: layout features, glyph facts, bitmap filter and pixel snapping'
generated:
  by: process:docs-new
  at: '2026-12-01T17:33:18Z'
---

`experiments/sil-docs-site` merged tag `sil-green-77` of the integration branch and its pages follow the package
changes `sil-green-68` to `-77` ([build log](../planning/segment-indexed-layout-build-log.md)). Nothing under
`packages/` changed.

- **Layout features** ([decision](../planning/decisions/bake-layout-feature-selection.md)). Every site font is
  rebaked by its own `site:bake-*` script. The Source Serif features face is baked with `layoutFeatures` `smcp`,
  `onum`, `zero`, which its scene enables; without them that scene throws `GlyphInputError`. `site/scripts/font-assets.test.ts`
  now fails a scene that sets `features` the font's bake dropped, and fails a scene that sets `features` without
  being listed there. Pages: bake fonts, subset coverage, runtime baking, OpenType features, CLI, bake, runtime bake,
  TextStyle, errors, migration, formats.
- **Glyph facts.** `glyphFacts`, `glyphIndex`, `glyphOrigin` in the three.js, TypeGPU and PixiJS 3D references; a
  how-to (`guides/scene/glyph-facts`) with the live scene `glyph-facts`.
- **Bitmap filter and pixel snapping.** `bitmapFilter` on every config, `pixelSnapping` on TypeGPU and PixiJS 3D text,
  decorations snapping with their text, the TypeGPU page sampler; the pixel-perfect bitmap guide gains a section and
  the live scene `fonts-bitmap-filter`, and the strikes scene underlines its drifting rows.
- **Snippets.** The snippet checker resolves `typegpu`, `pixi.js`, `@pixi/3d`, `vue` and their plugins to the
  package's copies; ignored fences 11 → 1.
- **Verification.** `site:verify-pages` now also loads `/`, `/docs/`, `/examples/` and every docs page without a
  scene, and fails a live scene whose canvas holds no ink. On the final build: 56 plain routes and 44 scene pages with
  75 scenes, 0 failures; `site:verify-browser` passed, landing included. `scripts/docs-generator.mts` raises Next.js's
  per-page render limit to ten minutes; on a loaded machine pages exceeded 60 s three times and failed the export.

Found while verifying: `glyph bake --layout-features -mark` prints a `FontBakeError` stack trace instead of the
`REASON: message` line the CLI uses for other bake failures (exit status 1).
