---
type: Log Entry
title: 'Feature tours for React Three Fiber and TresJS'
generated:
  by: process:docs-new
  at: '2026-12-14T16:14:27Z'
---

Every renderer integration now ships the same example: a twelve-panel
[React Three Fiber feature tour](../packages/r3f-feature-tour.md) and a twelve-panel
[TresJS feature tour](../packages/tres-feature-tour.md) join the PixiJS 3D and TypeGPU ones. Both draw every panel of
[feature-tour-shared](../packages/feature-tour-shared.md) through the adapters' components (`<Text>`, nested `<Text>`
runs, `<TextGroup>`, the font hooks and composables) and pass the unchanged `verifyTour` on WebGPU and WebGL2. The
workflows are `r3f:tour:dev`, `r3f:tour:live-check`, `tres:tour:dev` and `tres:tour:live-check`; all four tours have a
`live:check` script that `test` runs.

The four apps now differ only in renderer glue. Every text is a `TextSpec` of the shared package, including the
editing, live, motion, per-glyph, rich and flow texts that the first two tours wrote inline, and the shared package
also owns the editor input binding, the text registry, the caret and selection rectangles, the canvas capture, the
stylesheet, the font-license Vite plugin and the process side of the live check. The PixiJS 3D and TypeGPU tours were
moved onto those and pass the same checks as before: twelve panels on both PixiJS backends, ten on TypeGPU.

Writing the Three tours showed four things.

- Three blends in linear light under its default sRGB output, and `effects/opacity` expects the display-space blend
  the PixiJS 3D and TypeGPU integrations produce: 40% ink over the panel measured red 162 against an expected 111, the
  only failing check. The Three tours render display-referred instead (no output transform, and a handle-wide text
  material that applies the sRGB transfer before blending), which is tour glue in `feature-tour-shared/src/three.ts`,
  not a change to the integration or to the check.
- The React adapter re-applies its props on every commit, so an editor over a `<Text>` keeps the string in state and
  commits each edit synchronously; an imperative `replace()` on the mounted text is overwritten by the next render.
- `TresCanvas` applies its own `toneMapping` (ACES by default) and `outputColorSpace` after a custom `renderer`
  factory returns, so setting them in the factory has no effect; they are canvas props.
- `sRGBTransferOETF` in `three/tsl` is declared as returning an untyped `Node`.

The TypeGPU tour stays at ten panels. `@pmndrs/glyph/typegpu` text takes `text: string`, its style type excludes
`decoration` and `createText` throws for one, its options have no `flow`, and its codec declares no decoration
program, so the rich and flow panels need product work in `packages/glyph`.
