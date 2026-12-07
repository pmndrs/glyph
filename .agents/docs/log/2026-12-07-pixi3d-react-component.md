---
type: Log Entry
title: 'PixiJS 3D text as a @pixi/react component'
generated:
  by: process:docs-new
  at: '2026-12-07T20:27:03Z'
---

`@pmndrs/glyph/pixi3d/react` adds `Text` and `GlyphProvider` for `@pixi/react` 9 to the
[PixiJS 3D renderer](../packages/glyph.md). `@pixi/react` `>=9.0.0 <10` is an optional peer that only this entry
imports; `/pixi3d` is unchanged.

Shape: `@pixi/react` constructs every element as `new Class(props)` and has no element for an existing object, and a
`Pixi3DText` comes only from `createText()` on a handle or root. `Text` therefore renders a `pixiContainer3D` holder,
which takes every prop that is not a text option, and a layout effect creates the text and parents it under the holder.
Later commits write changed `font`, `text`, `style`, `layout`, `constraints`, `flow` and `rasterPixelRatio` through
`update()`; a removed prop is written as `undefined`, which restores its default. `material` and `pixelSnapping` are
fixed at construction, so a change to either, or to the root, mounts a new holder and text. The text ends with the
component's passive effects, which a Suspense fallback leaves in place: a hidden text keeps its edits and listeners,
and the caller's `ref` is empty until it shows again. `Text` suspends on `font.load()` and on `glyph.init()` for the
default handle through `use`.

Mounted texts share one `glyph.shape()` listener per Application ticker at `UPDATE_PRIORITY.LOW + 1`: after `useTick`
callbacks at the default priority, ahead of the render at `LOW`. A throw from a Ticker listener skips that frame's
render and leaves PixiJS's frame loop unrequested, so the listener catches a refusal `glyph.shape()` throws and reports
it through `reportError`, or rethrows it from a microtask where that is missing. A destroyed text releases its meshes at
the next shape, so the commit that destroys one queues a shape of its own.

Checked: `pnpm --filter @pmndrs/glyph check` exits 0. `tests/integration/pixi3d-react-lifecycle.test.mjs` mounts the
binding on a `@pixi/react` root in node with a stubbed Application and a hand-stepped ticker, and covers the holder,
joined and formatted content, refused children, the shared ticker listener and its place between the default priority
and the render, an Application that initialises after the mount, a refusal thrown by `glyph.shape()`, prop writes and
restores, replacement on `material` and `pixelSnapping`, suspense on the font at mount and on a later font, a text
hidden by a suspending sibling, the caller's ref in layout effects across a replacement, StrictMode, a failed load
and a refused option reaching an error boundary, disposal on unmount with its meshes released, and the default and
named roots. `tests/integration/pixi3d-react-default-handle.test.mjs` mounts both from an uninitialised Glyph.
`tests/types/pixi3d-react-jsx.test.tsx` holds the prop and ref types against source and published declarations.

Checked in a browser: a throwaway page mounted one MSDF `Text` with an unlit `FlatMaterial` in a 640×240 orthographic
`pixiView3D` under `@pixi/react`'s `<Application>`, in headless Chrome 158 on WebGPU and WebGL2, counting pixels
brighter than 32/255 on the canvas after each render. Both backends counted the same: 2,633 px mounted, 3,697 after a
content change, 7,429 after a font size change, the left edge moving from x 18 to x 204 with the holder's `position`,
one new text and one destroyed per `material` change, 0 px with the same text kept while a sibling suspended and 7,286
again after it resumed, 0 px and no live text while unmounted, a text edited inside a `useTick` callback drawn by the
same tick (7,286 to 7,897 px), and no text or mesh left after the React root unmounted. No console error.

Not covered: a refusal from the engine itself was not produced under the component; the test substitutes
`glyph.shape()`. The default handle and its named roots have no disposal. A failed `glyph.init()` or `font.load()`
stays failed for the component until the application's own call succeeds; the entry has no retrying boundary. `glyph:peer-check` installs no PixiJS peer, so
the binding runs on React 19.2 only. `@pixi/react` 9.0.0 imports `react-reconciler/constants` without a file extension,
so it loads through a bundler but not in node's ESM loader; `tests/support/pixi-react-resolve.mjs` maps that one
specifier for the node tests. The entry is one text per component: named font tables, nested spans, font hooks and an
ordered group stay with `/react`.
