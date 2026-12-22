---
type: Log Entry
title: 'Shape draws of one material share it'
generated:
  by: process:docs-new
  at: '2026-12-22T07:21:46Z'
---

Every draw of a `ShapeGroup` had a Three material of its own, so Three generated and compiled a shader for each draw that
came or went: a drawing of a few hundred shapes cost several shader builds when it entered a scene. The draws of one
shape material, or of the default one, now share one Three material per shader, and it reads the shape states of the draw
it is drawing. The material lives as long as its definition; a disposed draw tells Three to release what it kept for it.

A shape inside a group no longer walks up its parents every frame to find that group: the group says it is updating them.

`three-shape.test.mjs` proves that draws share the material across groups, keep their own states, and release themselves
without disposing it. See [the package concept](../packages/glyph.md).
