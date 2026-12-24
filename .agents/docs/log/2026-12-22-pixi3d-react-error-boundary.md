---
type: Log Entry
title: 'GlyphErrorBoundary for PixiJS 3D React text'
generated:
  by: process:docs-new
  at: '2026-12-22T05:53:27Z'
---

`@pmndrs/glyph/pixi3d/react` exports `GlyphErrorBoundary` and `GlyphErrorBoundaryProps`, with the props and semantics of
`/react`'s. The [provider parity change](2026-12-16-pixi3d-react-provider-parity.md) had left it out.

Before, a failed `glyph.init()` that a `Text` or `GlyphProvider` started had no retry in the entry: the default handle
keeps its rejected promise, so a remount threw the same error until the application's own `glyph.init()` succeeded, and
`GlyphProvider`'s `errorFallback` passes on every error that is not a `GlyphFontError`. The boundary catches every error
below it, and `reset` forgets a failed default-handle promise before it mounts the children again, so that mount starts
one new attempt. Re-rendering still starts none. `reset` starts no font load itself. A
`GlyphProvider` inside the boundary declares its `fontFaces` again when it remounts, so those load again; a FontFace the
application owns, a provider outside the boundary and a font hook keep their failure until `font.load()` or the hook's
`clear`. `/react` differs for a FontFace: its `Text` starts a new load on each render while the face is not loaded. The normal startup path is unchanged.

The class is a copy of `/react`'s, not an import, because `/react` imports React Three Fiber and Three, which this entry
must not load. The [glyph](../packages/glyph.md) concept, README and 0.2.0 changelog entry name it.

Checked: the Node lane (1,201 tests), type, declaration, lint and format gates. `pixi3d-react-init-retry.test.mjs`
follows `react-init-retry.test.mjs` on the stubbed `@pixi/react` host: under StrictMode a text and a provider share one
failed attempt, re-rendering and a later subtree start none, and `reset` starts exactly one. A throwaway page, not
committed, failed the first shaper request in Chromium on WebGL2 and WebGPU: no text pixel before `reset`, the text drawn
after it, two requests in all. The Rust lane was not run; no Rust changed.
