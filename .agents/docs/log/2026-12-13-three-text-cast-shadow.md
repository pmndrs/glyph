---
type: Log Entry
title: 'Three text casts shadows in the shape of its ink'
generated:
  by: process:docs-new
  at: '2026-12-13T10:10:12Z'
---

Three text casts into shadow maps in the shape of its ink ([glyph](../packages/glyph.md)). Before, `castShadow` on a
`Text` did nothing, because the flag never reached the meshes that draw it, and forcing it onto those meshes cast each
glyph's whole quad: Three's shadow pass draws a caster with its `positionNode` and no blending, and nothing discarded
the fragments outside the glyph.

Change: `castShadow` on a `Text`, or on a `TextGroup` enclosing it, is resolved into the text's material binding
(`ThreeMaterialBinding.castShadow`, the only exported type that changed) and written to the draws of that binding, so
text that casts and text that does not never share a draw. Every built-in Bitmap, MSDF, Slug and decoration material
sets `maskShadowNode` to its opacity being at least 0.5; a caller material that sets neither `maskShadowNode` nor
`maskNode` gets the same mask from its technique's `shader.opacity`. The default is unchanged: text does not cast.
`maskShadowNode` is read by every three.js release in the peer range (checked in the 0.185.0, 0.186.0 and 0.187.0
sources).

Cost when nothing casts: one boolean comparison per `Text` and `TextGroup` in the per-frame matrix visit, and one
comparison node per material that no pass compiles. The concatenated `dist/three` modules grow from 46,959 to 47,150
gzip bytes.

Checked on Chromium 149 with three 0.187.0: [`benchmark:text-shadow`](../packages/benchmarks.md) passes 48 cases
(Bitmap, MSDF, Slug; TSL and TypeGPU shaders; WebGPU and WebGL2; the flag on a `Text` in direct and indexed transform
modes, on a `TextGroup`, and a displacing caller material). The darkened wall pixels overlap the text's own coverage,
moved to where the light projects it, by 0.96 to 0.98, and nothing is dark before the flag is set or after it is
cleared. The negative control, a material whose shadow mask keeps every fragment, overlaps by 0.30 to 0.40 and is
rejected in all 12 runs. `tests/integration/three-v1.test.mjs` holds the draw split and the flag's round trip.

Not covered: `castShadow` set on a `Glyphs` or `Decorations` after `split()` is not observed (the copies keep their
`Text`'s flag); point and spot lights, VSM shadow maps and browsers other than Chromium were not run; external raster
programs get no mask; text does not receive shadows; the React and Vue components pass the property through to the
`Text` object and were not exercised. PixiJS 3D text still does not cast: `@pixi/3d` 0.1.0 draws its shadow pass
without material bits.
