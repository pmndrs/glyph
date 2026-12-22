---
type: Log Entry
title: 'Disposing leaves Three objects where they are'
generated:
  by: process:docs-new
  at: '2026-12-22T05:56:58Z'
---

`dispose()` on the `Glyphs` and `Decorations` that `Text.split()` returns no longer removes the object from its parent.
`Text.dispose()` never did, and a caller that disposed a scene while walking it with `traverse()` made Three read past the
end of a child list that had shrunk, which threw. Disposing the last text of a scene did the same: it took the two private
objects Glyph keeps in the scene out at once. They now leave in a microtask.

A disposed object stays where it is, with its draws gone. A caller that relied on the removal now calls
`removeFromParent()` itself. See [the package concept](../packages/glyph.md).
