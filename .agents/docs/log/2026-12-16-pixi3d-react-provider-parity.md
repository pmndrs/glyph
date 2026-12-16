---
type: Log Entry
title: 'PixiJS 3D React provider and font hooks match /react'
generated:
  by: process:docs-new
  at: '2026-12-16T14:47:09Z'
---

`@pmndrs/glyph/pixi3d/react` now has `/react`'s provider and font-hook surface, so moving between the two
[glyph](../packages/glyph.md) bindings finds the same names. Before, `GlyphProvider` took a required `handle` only and
`Text` took a FontFace object only, and the [first log entry](2026-12-07-pixi3d-react-component.md) left font tables
and hooks with `/react`.

Added, with `/react`'s names and semantics:

- `GlyphProvider` props `fontFaces`, `fallback` and `errorFallback`, and an optional `handle` that selects the entry's
  default handle when left out. `handle` and `fontFaces` are immutable: a different handle or a table that declares
  other faces throws `GlyphProvider handle and fontFaces are immutable`; an equal inline table is kept. `fontFaces`
  or `fallback` makes the provider a Suspense boundary; `errorFallback` renders a `GlyphFontError` until `dismiss` and
  passes any other error on. A nested provider replaces the outer handle and table.
- `<Text font="Name">`: a provider alias, else a live FontFace family; an unknown name throws `GlyphFontError`
  `FONT_FACE_NOT_FOUND`. `Pixi3DReactTextProps.font` takes a string only for the untyped selection, so a named text's
  `ref` is a `Pixi3DText<Pixi3DFontSelection>`.
- `useFont`, `useMsdf`, `useBitmap` and `useSlug`, each with `preload` and `clear`, in `src/pixi3d/react/fonts.ts`
  and exported from `/pixi3d/react`; no new subpath.

Reused unchanged: `declareProviderFontFaces` and `sameProviderFontFaceTable` from `src/internal/provider-font-faces.ts`,
`fontResourceKey` and `resolveFontFace`. The provider's retain/dispose wrapper, the `GlyphFontError` boundary and the
hook resource are copies of `/react`'s private code rather than imports, because `/react` imports React Three Fiber and
Three, which this entry must not load, and moving them into a shared module would change `/react`.

Differences from `/react`, each forced by the PixiJS 3D text:

- The hooks return the loaded `FontFace`, not a `Font` lease: `createText()` takes a FontFace selection and acquires
  its own lease, so a `Font` could not be a `Text` font. Lifetimes match `/react`'s: callers share one declaration and
  one load, a mounted consumer keeps its face through `clear`, and the last unmount after `clear` disposes it.
- A PixiJS 3D text loads its face itself, through no handle, so the hooks read no provider and keep one resource per
  source and format for every handle. `/react` keeps one per Three handle. The hooks therefore do not wait for
  `glyph.init()`.
- The provider's faces and a hook's face are retained in passive effects, where `/react` uses layout effects for the
  provider, so a Suspense boundary that hides them keeps them alive with the texts that draw them, as this entry's
  `Text` already keeps its text.
- No `TextGroup`: each PixiJS 3D text draws on its own. No `GlyphErrorBoundary`, which `/react` exports beside the
  provider; it was not part of this change.

Checked: `pnpm --filter @pmndrs/glyph check` exits 0 (1,175 node tests pass). The new
`tests/integration/pixi3d-react-provider.test.mjs` (10 tests) mounts the binding on the stubbed `@pixi/react` host and
covers a StrictMode provider table that declares one face, borrows another and falls back to the family catalog, with
the owned face disposed after unmount and the borrowed one kept; `fallback` shown while a deferred read holds the face;
`errorFallback` with `FONT_FACE_NOT_FOUND` until `dismiss` after the family is declared, and a non-font error passed
on; nested providers, the inner root proved by disposing it; the immutable `handle` and `fontFaces`; `useBitmap` and
`useFont` sharing one preload, StrictMode consumers, `clear` and a remount; a cold hook suspending; `useMsdf` and
`useSlug` on a two-format font; and a rejected load kept for `errorFallback` until a preload retries it.
`pixi3d-react-default-handle.test.mjs` adds a provider without `handle` before `glyph.init()`.
`tests/types/pixi3d-react-jsx.test.tsx` holds the new props, string fonts and hook return types. The entry-point
boundary and ESM tests pass with the new module.

Not covered: no browser run; the hooks and provider were checked in node only, on the stubbed Application.
