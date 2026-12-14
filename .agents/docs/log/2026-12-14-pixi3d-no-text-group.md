---
type: Log Entry
title: 'PixiJS 3D text has no TextGroup: what 0.1.0 and the next build can draw'
generated:
  by: process:docs-new
  at: '2026-12-14T17:49:56Z'
---

Examined `TextGroup` and the next PixiJS 3D build for `@pmndrs/glyph/pixi3d` ([glyph](../packages/glyph.md), PixiJS 3D
integration). No source changed. Paths are in the installed `@pixi/3d` 0.1.0; `0.1.0-dev.21ba11e` (npm tag `dev`,
2026-12-09) was run from a scratch install, not added to the workspace.

**Why there is no `TextGroup`.** Three's group promises ordered spans in few draws. PixiJS 3D cannot order draws:

- the transparent pass sorts by the squared distance of each node's origin and by nothing else
  (`dist/core/render-passes/transparent/transparentSortUtils.mjs:22`, `:43`, `:71`);
- equal distances keep add order only until any mesh leaves: `remove` moves the last entry into the hole
  (`dist/core/batcher/SortedMesh3DView.mjs:80-86`) and a full sort starts from that list (`:165-166`). Four equal keys
  added as `other, under, glyphs, over` draw as `over, under, glyphs` once `other` is removed, on both builds;
- spans with different atlas pages cannot share a mesh, since a material slot is a plain `texture_2d`
  (`dist/core/shader/bits/materialBindingsBit.mjs:17`);
- a `BatchedMesh3D` sorts within itself and is drawn whole, batch after batch
  (`dist/core/gpu/renderForwardBatchesGpu.mjs:54`), so it neither orders its slots by index nor interleaves with the scene.

The smallest design that works is one mesh per group, font resource and material. The renderer already decodes every
record on the CPU, so it can join the spans of a group's texts in child order without an engine or Codec change. Each
vertex carries its text's index, and a `'shape'` bit reads that text's matrix from a nearest-sampled `rgba8unorm`
texture of exact words, as Slug reads its tables, so moving a text rewrites 12 texels and no vertices. MSDF and Bitmap
pages must be packed into one texture per font, or each page is another unordered mesh. Such a group is ordered while
it has one font and one material and no decorations; a mixed group is several meshes with no dependable order. Full
parity needs an explicit order key on a mesh from PixiJS 3D. Whether to ship the weaker contract is undecided.

**The next build.** The 66 package tests, 32 scenes and the `culling` and `lighting` checks pass on it unchanged:
`leveledBit` already gives every bit the level its passes ask for. Geometry-carried bits suit the matrix bit above, as
they survive a caller's material factory; the sort is unchanged, so the design is too.

Text can cast shadows there but not by setting `castShadow`: a blended mesh is still left out of the shadow pass
(`dist/scene/Mesh3D.mjs:391`). A second mesh with the same bits under `alphaMode: 'mask'`, out of the `'opaque'` pass,
casts for Bitmap and MSDF on both backends (16,501 and 16,639 shadow pixels from 23,232 and 20,268 pixels of ink, 0
without `castShadow`) and changes no other pixel. Slug casts nothing that way, for a reason not found. On 0.1.0 all
three cast nothing.

**Also checked.** A material that moves glyphs 300 px but states `boundsPadding: 0` loses 9,152 to 22,778 pixels when
culled, so the `culling` check sees a wrong bound. Two Applications on one page draw text edits in the render that
follows on WebGL2. On WebGPU the second one loses geometry, and does so with two plain cubes and no Glyph in the scene,
so it is PixiJS 3D's. Host load average 63 to 78 throughout.
