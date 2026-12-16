---
type: Log Entry
title: "PixiJS 3D text takes Three's font kinds"
generated:
  by: process:docs-new
  at: '2026-12-16T15:19:04Z'
---

A `Pixi3DText` took only a FontFace selection, so the [`/pixi3d/react`](../packages/glyph.md) font hooks returned a
`FontFace` where `/react`'s return a `Font` lease. The text now takes the four values Three's `createText` takes, a
`Font`, a `FontStack`, a FontFace selection or a family name, with the same overloads, errors and ownership: only a
FontFace, alone, in a stack or in a span, is leased from the handle's font store and released, and a caller's `Font`
survives the text. The leases go through `TextFontFaceLeases`, the helper Three's text uses since
[FontFace stack members](2026-12-16-font-face-stacks.md), so the two renderers resolve faces by one rule.
Three's per-format effect rule runs before the engine sees the styles, so an outline on a stack with a Bitmap member is
refused with Three's message and path. A stack whose members differ in format draws one mesh per format and resource,
matching how Three's plan partitions it; no shared module changed.

The React hooks are now a copy of `/react`'s: one `suspend-react` resource per handle font store, source and format,
and one immutable lease per mounted component. They reach the selected root's font store through a private symbol on
the root extension. This replaces the FontFace-returning hooks of the
[provider parity entry](2026-12-16-pixi3d-react-provider-parity.md).

Two differences from Three stay. The getter returns the value given, so a family name reads as its FontFace, and
`update` may still swap a FontFace selection, re-acquiring its lease, as PixiJS 3D text did before.

The samples follow. The root README's PixiJS 3D example now reads as its Three example does, a loaded FontFace bound to
`Inter`, and its React part mirrors the React Three Fiber section: `GlyphProvider` with a named handle and
`fontFaces`, `useSlug.preload`, and a hook `Font` stack drawing icons from a second format. The two apps keep their
FontFaces, as Three's imperative examples do; a stack of faces now composes without a hook. The feature tour typed its placement text as `Parameters<Pixi3DHandle['createText']>[0]['text']`; with the
generic now constrained by every font kind, that resolves to the widest text input, as the same expression does for a
Three handle, so the tour names `Pixi3DTextOptions<Pixi3DFontSelection>['text']` instead.
