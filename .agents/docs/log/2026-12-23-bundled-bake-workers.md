---
type: Log Entry
title: 'Runtime bake Workers survive a production bundle'
generated:
  by: process:docs-new
  at: '2026-12-23T18:45:52Z'
---

All four runtime bake Workers (font, Bitmap, MSDF, Slug) failed in a Vite production build of the installed package.
Their hosts passed a `URL` variable to `new Worker`, so the bundler copied each Worker file as an unbundled asset whose
relative imports did not exist. Each protocol of [`@pmndrs/glyph`](../packages/glyph.md) now owns one literal
`new Worker(new URL('…', import.meta.url), { … })` expression, which the shared serial host calls. Vite's default `iife`
Worker format needs no consumer configuration. v0.1.0 has the same source and therefore the same defect.

Checked: a production build and the dev server each ran all four Workers on WebGPU and WebGL2; the Node lane (1441 tests)
and `benchmark:packed-consumer` pass. Bundlers other than Vite were not tried.
