---
type: Log Entry
title: 'A bundled app keeps the baking workers whole'
generated:
  by: process:docs-new
  at: '2026-12-24T15:20:04Z'
---

The four baking Workers of [`@pmndrs/glyph`](../packages/glyph.md) run in a production build of Vite. The hosts gave
the shared worker host an address, and it called `new Worker(address)`. Vite follows a Worker only where the whole
expression `new Worker(new URL('…', import.meta.url))` stands together, so it copied the entry file as an asset, without
its modules and Wasm files, and every bake in the browser failed with `Worker failed`. Each host now starts its own
Worker. The packed-consumer check bakes in all four Workers from Vite's dev server, from a Vite build and as plain
modules; the build part fails with the package as it was.

The font's Worker imports the three raster bakers statically. Vite 7 and older write a Worker as one `iife` file and refuse
one with dynamic imports, which would have stopped every build that imports the package. The Vite of this repository does
not show that; a package test forbids `import()` in the Workers.
