---
type: Log Entry
title: 'createFontStack and span take FontFace selections'
generated:
  by: process:docs-new
  at: '2026-12-16T16:45:49Z'
---

`createFontStack()` and `span()` take FontFace selections, alone or mixed with Fonts, closing
[issue 15](../planning/issues-0.2.0/15-font-from-font-face.md) without a new public name. Each Three, TypeGPU and
PixiJS 3D text leases the faces' Fonts from its own handle when it binds and releases them on font or text change and on
dispose; React, Vue and PixiJS 3D React load the named faces first. The stack type choice is recorded in
[font-face-members-in-font-stacks](../planning/decisions/font-face-members-in-font-stacks.md), and the
[package concept](../packages/glyph.md) describes the binding. Integration tests compare a face stack's shaping with a
hook-Font stack on Three, TypeGPU and PixiJS 3D and cover spans, lease release and each error; type tests cover the
raster union on every renderer and the React and Vue props.
