---
type: Log Entry
title: 'Fix published Text typing and a WebKit JIT crash in Slug tables'
generated:
  by: process:docs-new
  at: '2026-12-18T14:19:52Z'
---

Three `text.font` is now typed `TextFont<Format>`, `createText()` accepts it back, and text literals are covariant in
their format ([decision](../planning/decisions/three-text-font-covariant-types.md)). The `0.2.0-canary-52f49ecf`
declarations had made `Text` invariant in its format, so `Text<RasterFormatMetadata>` annotations stopped compiling in
applications while source type tests passed; the packed-package test now type-checks those lines against the emitted
declarations. `TextFont` is exported from `@pmndrs/glyph/three`, and `FontSelectionInput` and `FontFaceSelectionInput`
from the root, since applications meet them through `Text`.

The Slug glyph-table writer now writes each field directly. WebKit's DFG JIT (Playwright WebKit 26.5) crashed the page
compiling its loops over `Array.prototype.entries()`, which took down every PixiJS 3D page drawing text; with
`JSC_useConcurrentJIT=0` the crash reproduced on every load, `JSC_useDFGJIT=0` removed it, and the JIT log named this
function. After the change both PixiJS 3D apps load and draw in WebKit 16 of 16 times.
