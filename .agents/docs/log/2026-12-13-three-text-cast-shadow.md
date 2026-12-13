---
type: Log Entry
title: 'Three text casts shadows in the shape of its ink and receives them'
generated:
  by: process:docs-new
  at: '2026-12-13T10:10:12Z'
---

Three text casts into shadow maps in the shape of its ink and can be lit through them
([glyph](../packages/glyph.md)). Before, `castShadow` and `receiveShadow` on a `Text` did nothing, because the flags
never reached the meshes that draw it, and forcing `castShadow` onto those meshes cast each glyph's whole quad:
Three's shadow pass draws a caster with its `positionNode` and no blending, and nothing discarded the fragments
outside the glyph.

Change: `castShadow` and `receiveShadow` on a `Text`, or on a `TextGroup` enclosing it, are resolved into the identity
of the text's material binding and written to the draws of that binding, so texts that differ in either flag never
share a draw. The pair is kept in an internal table; no exported type changed
([decision](../planning/decisions/three-text-shadow-flags.md), which also records that a group adds to what its
texts state). Every built-in Bitmap, MSDF, Slug and decoration material sets `maskShadowNode`: a fragment casts where
fill or outline covers at least half of it and that layer's paint alpha is at least 0.5, tested separately, so
opacity never changes the outline of the shadow, and the 2D drop shadow does not cast. A caller material that sets
neither `maskShadowNode` nor `maskNode` gets the same shape and casts while its `opacityNode` is at least half of
that coverage. Each draw mesh raises `forceSinglePass` on Three's shadow material around its own shadow draw, so a
caster is drawn once per light face instead of twice. The defaults are unchanged: text neither casts nor receives.
`maskShadowNode`, `onBeforeShadow`, `onAfterShadow`, the `forceSinglePass` check and the `receiveShadow` reads were
checked in the published 0.185.0, 0.186.0 and 0.187.0 sources.

Cost when nothing casts: one comparison of two flags per `Text` and `TextGroup` in the per-frame matrix visit, and
mask nodes per material that no pass compiles. The concatenated `dist/three` modules grow from 46,550 to 47,274 gzip bytes (`gzip -9`). With 400 MSDF texts in direct transform mode on Chromium 149 (three 0.187.0,
WebGPU, 1280 by 720, median of 200 `renderer.render()` calls): 401 draws and 1.4 ms when nothing casts, 801 draws and
2.2 ms when every text casts, and 1,201 draws and 3.1 ms with Three's default two shadow draws per caster. WebGL2
measured 1.5, 2.2 and 3.1 ms. The same texts in indexed mode are one draw: 2, 3 and 4 draws at 0.3 ms each.

Checked on Chromium 149 with three 0.187.0: [`benchmark:text-shadow`](../packages/benchmarks.md) passes 152 cases
(Bitmap, MSDF, Slug; TSL and TypeGPU shaders; WebGPU and WebGL2). The darkened wall pixels overlap the text's own
coverage, moved to where the light projects it, by 0.93 to 0.99 under the directional light, variance map included,
and agree within a pixel under the spot and point lights. Opacity 0.6 and 0.5 darken exactly the pixels the opaque
text darkens and 0.49 none; a material at a tenth of its opacity darkens none; the outline casts a ring, an underline casts with its text and the drop shadow casts nothing; the shadow passes draw each casting mesh once per light face (one or two faces of the point light's cube, by where the text stands);
on, off and on again darkens the same pixels; and a lit caller material is dark under another object's shadow only
while its text has `receiveShadow`. The negative control, a material whose shadow mask keeps every fragment, overlaps
by 0.30 to 0.40 and is rejected in all 12 runs. Run against the source before these fixes, the same probe reported
two shadow draws per face in every case, 76 and 105 changed pixels at opacity 0.6 and 0.5, a full shadow from the
faded material, an overlap of 0.57 with the drop shadow, and no darkening on receive.
`tests/integration/three-v1.test.mjs` holds the draw split for both flags and their round trip. `<Text castShadow
receiveShadow>` and `<TextGroup castShadow>` were mounted once through `@pmndrs/glyph/react` (R3F) and
`@pmndrs/glyph/vue` (Tres) in Chromium, and the flags reached the draw meshes in both.

Not covered: `castShadow` or `receiveShadow` set on a `Glyphs` or `Decorations` after `split()` is not observed (the
copies keep their `Text`'s flags); a text that both casts and receives and browsers other than Chromium were not run; three 0.185.0 and 0.186.0 were read, not run; shadows proportional to opacity and a
built-in lit material are not implemented; external raster programs get no mask. PixiJS 3D text still does not cast:
`@pixi/3d` 0.1.0 draws its shadow pass without material bits.
