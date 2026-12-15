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

Change: `castShadow` and `receiveShadow` on a `Text` are per-text data beside the text's transform and no part of
any batching identity, so they never decide a draw; no exported type changed
([decision](../planning/decisions/three-text-shadow-flags.md)). A `TextGroup`'s flags reach no text, as no Three
object's flags reach its children. In indexed transform mode the pair takes the fourth component of the first column of the text's row of
the transform table, which the affine matrix there has as zero, so a row stays 64 bytes and is the bits of its
matrix alone until a flag is stated; each draw mesh states the union of the pairs of the texts it draws. The
material casts per glyph: the shadow mask also requires that the glyph's text casts. Receiving is the mesh's: every
text of a draw that holds a receiver is shaded. A direct-mode draw is one text and states its pair. Every built-in Bitmap, MSDF, Slug and decoration material sets `maskShadowNode`: a fragment casts where
fill or outline covers at least half of it and that layer's paint alpha is at least 0.5, tested separately, so
opacity never changes the outline of the shadow, and the 2D drop shadow does not cast. A caller material that sets
neither `maskShadowNode` nor `maskNode` gets the same shape and casts while its `opacityNode` is at least half of
that coverage. Each draw mesh raises `forceSinglePass` on Three's shadow material around its own shadow draw, so a
caster is drawn once per light face instead of twice. The defaults are unchanged: text neither casts nor receives.
`maskShadowNode`, `onBeforeShadow`, `onAfterShadow`, the `forceSinglePass` check and the `receiveShadow` reads were
checked in the published 0.185.0, 0.186.0 and 0.187.0 sources.

The first version of this branch resolved the pair into the identity of the text's material binding instead. The
ordered plan emits one draw per run of adjacent records with one binding, so casters interleaved with non-casters
split the draws at every change: 200 labels (100 MSDF and 100 Slug in alternating rows of ten, indexed mode, one
directional shadow light, a wall and a box) drew 5 calls a frame with no caster, 7 with every label casting and 139
with every other one. With the flags out of the identity the same scene draws 5, 7 and 7; the first row casting 6
(was 7), one MSDF and one Slug label 7 (was 9), and 5 again with the flags cleared. The whole `renderer.render()`
call with every other label casting takes a median 0.12 ms where it took 0.36 ms (three page loads of 600 calls
each, WebGPU, 1600 by 1200, Chromium 149; no caster and every caster measure 0.13 and 0.12 to 0.13 ms in both
builds). The 90th percentile is not comparable: it is 0.6 to 0.8 ms in every pattern of both builds except the
139-draw one, 0.42 to 0.48 ms. Measured in one page after other patterns, both builds render the same 5 draws in
0.5 ms instead of 0.1 ms; that was not investigated.

Cost when nothing casts: one comparison of two flags per `Text` in the per-frame matrix visit and mask nodes per
material that no pass compiles; the transform table is the 64 bytes per transform it is on main. The concatenated
`dist/three` modules grow from 46,550 to 47,795 gzip bytes (`gzip -9`). The branch first also received per glyph
(a `receivedShadowNode` per material and a variance-map uniform letting receivers into the mask) and OR-ed a
`TextGroup`'s flags into its texts (a revision counter on the root, an observer per group, an ancestor walk per
flagged row); at 47,983 bytes with both, the owner had them removed, which saved 188 bytes.

The pair was at first a fifth `vec4` record per transform, 80 bytes a row for every root, and `dist/three` was 48,113
gzip bytes. Moving it into the row changed no pixel: the 400 frames `benchmark:text-shadow` saves (idle and casting,
all 200 runs) are byte-identical before and after, as are its 200 result lines, and the frames of twelve scenes with
no flag set (a 10,013-glyph paragraph, and 200 labels of 2,690 glyphs under rotation, non-uniform and negative scale
and a transformed parent; Bitmap, MSDF and Slug; WebGPU and WebGL2; 1280 by 720) have the same SHA-256 on main, with
the fifth record and with the pair in the row. Those scenes' tables are 128 and 16,384 bytes where the fifth record
made them 160 and 20,480. The whole `renderer.render()` call (mean of 600 calls a page load, three loads of each
build in alternation, Chromium 149, on a machine with a load average of 6 to 11 from other work, timer resolution
0.1 ms) took, fifth record then in the row: MSDF paragraph 0.33 and 0.33 ms on WebGPU, 0.25 and 0.24 ms on WebGL2;
MSDF labels 0.51 and 0.46 ms, 0.40 and 0.40 ms; Slug paragraph 0.34 and 0.32 ms, 0.26 and 0.25 ms; Slug labels 0.53
and 0.47 ms, 0.39 and 0.41 ms. Single loads of one build differ by as much, so this shows no cost and proves no
gain.

With 400 MSDF texts in direct transform mode on Chromium 149 (three 0.187.0,
WebGPU, 1280 by 720, median of 200 `renderer.render()` calls): 401 draws and 1.4 ms when nothing casts, 801 draws and
2.2 ms when every text casts, and 1,201 draws and 3.1 ms with Three's default two shadow draws per caster. WebGL2
measured 1.5, 2.2 and 3.1 ms. The same texts in indexed mode are one draw: 2, 3 and 4 draws at 0.3 ms each. These
were measured with the flags in the binding identity and not repeated.

Checked on Chromium 149 with three 0.187.0: [`benchmark:text-shadow`](../packages/benchmarks.md) passes 176 cases
(Bitmap, MSDF, Slug; TSL and TypeGPU shaders; WebGPU and WebGL2), with no `TextGroup` case and receiving checked on
one text in direct and indexed draws. Before the removal it passed 188, with a `TextGroup` case and a row of texts
of which only the receivers' ink went dark. In a row of five texts in one draw, every other one
casting darkens no wall pixel in the columns of the two between them, one casting alone darkens only its column,
the row is one draw mesh in every frame and the frame's draw calls return when the flags clear; the same row over
two formats is two draw meshes, of which only the one holding a single caster reaches the shadow pass. The darkened wall pixels overlap the text's own
coverage, moved to where the light projects it, by 0.93 to 0.99 under the directional light, variance map included,
and agree within a pixel under the spot and point lights. Opacity 0.6 and 0.5 darken exactly the pixels the opaque
text darkens and 0.49 none; a material at a tenth of its opacity darkens none; the outline casts a ring, an underline casts with its text and the drop shadow casts nothing; the shadow passes draw each casting mesh once per light face (one or two faces of the point light's cube, by where the text stands);
on, off and on again darkens the same pixels; and a lit caller material is dark under another object's shadow only
while its text has `receiveShadow`. The negative control, a material whose shadow mask keeps every fragment, overlaps
by 0.30 to 0.40 and is rejected in all 12 runs. Run against the source before these fixes, the same probe reported
two shadow draws per face in every case, 76 and 105 changed pixels at opacity 0.6 and 0.5, a full shadow from the
faded material, an overlap of 0.57 with the drop shadow, and no darkening on receive.
`tests/integration/three-v1.test.mjs` holds that the draws of 20 interleaved Bitmap and Slug texts are the same
objects with the same ranges through interleaved, single and full casters and receivers, mixed pairs and three
toggle rounds, that each record reads its own text's cast flag and each draw states the union of its texts', that a
`TextGroup`'s flags reach no draw, and that direct draws and `split()` copies carry their one text's pair. It also holds that the table is 64 bytes per
transform, that each row is its text's root-relative matrix with an exact `0, 0, 0, 1` last row and the pair in the
first column's fourth component (rotation, non-uniform and negative scale, a transformed parent), that moving a
caster keeps its pair and a flag set under a still matrix uploads that row as one range, through four frames of
moving and toggling at once, and that a hidden caster's row is the zero matrix plus its pair and adds nothing to the
draw's bound. Before the removal, `<Text castShadow
receiveShadow>` and `<TextGroup castShadow>` were mounted once through `@pmndrs/glyph/react` (R3F) and
`@pmndrs/glyph/vue` (Tres) in Chromium, and the flags reached the draw meshes in both; that was not repeated.

Not covered: `castShadow` or `receiveShadow` set on a `Glyphs` or `Decorations` after `split()` is not observed (the
copies keep their `Text`'s flags); a text without `receiveShadow` in a draw shared with one that has it is shaded
with it; a text that both casts and receives and browsers other than Chromium were not run; three 0.185.0 and 0.186.0 were read, not run; shadows proportional to opacity and a
built-in lit material are not implemented; external raster programs get no coverage mask, and their per-text
selection in a shared draw was not run on a GPU; the non-casting glyphs of a draw that holds a caster are rasterized
in the shadow pass and discarded there, which was not timed for a large draw with one caster. PixiJS 3D text still does not cast:
`@pixi/3d` 0.1.0 draws its shadow pass without material bits.
