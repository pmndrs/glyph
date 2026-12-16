---
type: Decision
title: 'Font stacks and spans take FontFace selections, resolved per text'
description: 'createFontStack and span take FontFace selections as members of the one public FontStack type, and each text leases their Fonts from its own handle when it binds.'
decision_status: Accepted
decided: '2026-12-16'
generated:
  by: process:docs-new
  at: '2026-12-16T16:45:48Z'
---

# Font stacks and spans take FontFace selections, resolved per text

## Decision

`createFontStack()` and `span()` accept a `FontFaceSelection` wherever they accept a `Font`, and a stack may mix both.
There stays one public type, `FontStack<Format, Member>`: its member constraint widens from `Font` to
`Font | FontFaceSelection`, and its default member stays `Font<Format>`, so a Font-only stack's type is unchanged.
`Format` is the union of the members' raster formats, read from each face's format.

A stack naming a face is handle-neutral. It is resolved by the text that binds it, never by `createFontStack`: the text
acquires each face's Font from its own handle, builds an internal Font-only stack, holds the leases while its font or a
span still names the input, and releases them on change and dispose. Faces are never disposed by a text. No public
name is added.

Validation happens once, where the caller wrote the value: `createFontStack` refuses a forged member, a disposed face
and the same face twice; binding refuses a face not loaded on the handle (`GlyphFontError`
`FONT_FACE_FORMAT_NOT_LOADED`) and a face that resolves to a Font already in the stack (`GlyphInputError` at the
`font` or `text.spans.N.font` path).

## Why

[Issue 15](../issues-0.2.0/15-font-from-font-face.md) listed three options. The owner chose option 2: no new name,
and the same API in plain Three, TypeGPU, PixiJS 3D, React and Vue. `createText({ font })` already resolved a single
face per text; a stack and a span now resolve the same way, so a lease never escapes to the caller and no call order is
required.

Two shapes were weighed for the type. A second public type (a "face stack") would have added a name and forced every
renderer's `font` property, `span()` and the React and Vue props to accept a new union. Widening the member constraint
of `FontStack` with an unchanged default keeps every existing annotation (`FontStack<typeof msdf>`) meaning what it
did, so it is the smaller change. Runtime authentication stays split: Font-only stacks keep their existing set, and a
stack with a face is recorded in its own set, so a Font-only stack is never resolved per text.

## Consequences

This extends D-223 (one stack type carrying the union of its members' techniques) to faces; it supersedes nothing.

A Three text created from a face now releases that face's lease when its font changes, not only on dispose. Three
`text.font` reads back the resolved Fonts, as it did for a single face; TypeGPU and PixiJS 3D read back the input.
React, Vue and PixiJS 3D React load every face a stack or span names before binding.

Open: in TypeGPU and PixiJS 3D a text's format type comes from its font, and `TextLiteral<Format>` is invariant, so a
span naming a face of another format than the text's font does not type-check there (as with a Font span of another
format). `handle.font(selection)` (option 1) remains possible later if an application needs an explicit lease.
