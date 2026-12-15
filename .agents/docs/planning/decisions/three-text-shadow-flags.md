---
type: Decision
title: 'Three text shadow flags: each Text its own, alpha casts at one half, flags never decide a draw'
description: 'castShadow and receiveShadow are read from each Text alone, as Three reads them from each object; a layer casts where its paint alpha is at least 0.5; the flags are per-text data beside the transform, outside every batching identity; the material casts per glyph and a draw receives as a whole.'
decision_status: Proposed
decided: '2026-12-13'
generated:
  by: process:docs-new
  at: '2026-12-13T15:39:26Z'
---

# Three text shadow flags: each Text its own, alpha casts at one half, flags never decide a draw

## Decision

Three text takes its shadow behaviour from Three's own `castShadow` and `receiveShadow`, and adds no API.

- **Each Text states its own flags.** A text casts when it has `castShadow` set and receives when it has
  `receiveShadow` set. A `TextGroup`'s own flags reach no text, as no Three object's flags reach its children.
- **A layer casts whole or not at all.** A fragment is written to the shadow map where a layer of ink (fill or
  outline) covers at least half of it and that layer's paint alpha, style opacity included, is at least 0.5. The
  two tests are separate, so opacity never changes the outline of the shadow. The 2D drop shadow of `style.shadow`
  never casts. A caller's material that sets no `maskShadowNode` or `maskNode` gets the same shape, and casts while
  the `opacityNode` it draws with is at least half of that coverage.
- **The flags are not public types.** `ThreeMaterialBinding` has no shadow field.
- **The flags never decide a draw.** They are no part of a material binding or of any other batching identity. Each
  text's pair is data inside its transform (in indexed mode, the fourth component of the first column of its row of
  the transform table, where an affine matrix has a zero; the row stays 64 bytes). A draw mesh states the union of
  the pairs of the texts it draws. Casting is per glyph: the shadow mask also requires that the glyph's text casts.
  Receiving is per draw: every glyph of a draw that holds a receiving text is shaded. The main pass draws what it
  draws with every flag clear; the shadow passes add one draw per light face for each draw mesh that holds a caster.

## Why

Three reads `castShadow` and `receiveShadow` from each mesh it submits and never from a parent, so a `Group` with
`castShadow` set casts nothing through its children. A `TextGroup` follows the same rule. The first version OR-ed a
group's flags into the texts it encloses; that took a revision counter on the root, an observer on every group and
an ancestor walk for every flagged row, for a behaviour no other Three object has. The owner removed it before
release.

A shadow map stores one depth per texel, so a caster is in it or not. Testing alpha times coverage against one
half, as the first version did, moved the edge with opacity: at 0.6 the shadow was thinner than the ink, and 0.49
against 0.50 was the difference between nothing and everything. Separating the tests leaves a threshold only in
alpha, where it cannot be avoided without shadows proportional to opacity (hashed or transmitted), which are planned
for 0.3.0. The drop shadow is a 2D paint effect behind the glyph, not ink standing in the scene; casting it doubled
the 3D shadow.

No published call returns or accepts a `ThreeMaterialBinding`, so a caller cannot encounter a field on it
([engine-call-contract](../../../skills/engine-call-contract/SKILL.md): a type an application cannot encounter has
no public home). The batch scope of a binding was already internal for the same reason.

Three reads `castShadow` and `receiveShadow` from the mesh it submits (`ShadowBaseNode.js`, `AnalyticLightNode.js`)
and includes `receiveShadow` in a render object's cache key, compiling a lit material's shadow sampling only for a
mesh that receives (`RenderObject.js`; three 0.185.0, 0.186.0 and 0.187.0). One draw mesh has one value of each.

The first version therefore put the pair into the identity of the text's material binding, so that texts that
differ never shared a draw. That fragments: material is a draw key and not a storage key (`config/codec.ts`), the
records of a storage pool stay in scene order, and the ordered plan emits one draw per run of adjacent records with
one binding, which is also what keeps the paint order of texts with different materials. 200 labels (100 MSDF, 100
Slug) of which every other one cast took 139 draws for the 9 of the same scene with every label casting. Three ways
out were weighed:

- _Sort or partition storage by the pair._ One draw per binding and pair, but it reorders records that scene order
  placed, which weakens the paint-order guarantee between overlapping texts, and every toggle is a publication.
  Rejected.
- _A second, shadow-only set of draws for the casters._ The main pass is untouched, but it needs a second set of
  draw ranges fragmented exactly as before (casters are not contiguous), or a second copy of the casters' records,
  and it does nothing for `receiveShadow`, which Three compiles per mesh.
- _Keep the draws and select per glyph in the material_ (chosen). The fewest draws of the three: the main pass is
  the scene without shadows, and a shadow pass adds at most one draw per draw mesh and light face. Toggling a flag
  is a transform synchronization instead of a publication, and no record moves, so no ordering guarantee changes.
  Its cost is a shadow-pass rasterization of the non-casting glyphs of a mesh that holds a caster, which the mask
  discards.

The first version also received per glyph, through `receivedShadowNode`, with a uniform that let receivers into the
mask under a variance map. It was removed before release with the group rule, to cut bytes: built-in text materials
are unlit, so receiving only matters for a lit caller material, and a caller who needs one text lit apart from its
neighbours can give it a material of its own, which is a draw of its own.

The pair shares the transform table's buffer instead of a table of its own because a storage buffer is a binding,
WebGPU guarantees eight per shader stage, and an MSDF draw with a caller's material already binds eight in its
vertex stage: a ninth failed pipeline creation in `benchmark:text-shadow`.

Within that buffer the pair was first a fifth `vec4` record per transform, after the last matrix: 80 bytes per
transform instead of 64 for every root, to carry two bits. It now takes a component the matrix does not use. A row
is the root-relative matrix of a text, a product of matrices Three composes with a last row of `0, 0, 0, 1`, so the
fourth component of each of its first three columns is an exact positive zero. Every position is placed by the
first three rows alone; the one reader of the whole `mat4` is the Slug vertex stage, for its dilation. The first
column's fourth component holds the pair as a float (0 to 3, exact in float32 and in the float texture of the
WebGL2 fallback), the Slug stage builds its matrix with a literal zero there, and the CPU readers of a row skip the
component. A row with no flag is the same bits as before the pair existed, a flag change
uploads its row as one range, and the table's layout no longer depends on its capacity. The sign bit of a matrix
component and the unused components of the other columns were not needed.

## Consequences

- Flags cost no main-pass draw. A draw mesh in which any text casts is drawn once per light face by the shadow
  passes, non-casting glyphs included and then discarded; a root with one caster among many texts in one mesh pays
  that mesh's vertex work in the shadow pass.
- The transform table is the size it is without shadows, 64 bytes per transform. The matrix it holds is affine by
  contract: the fourth component of a row's first column is the pair, not part of the matrix, so a `Text` or ancestor
  matrix written by hand with a projective last row loses that component, which no position ever used.
- `maskShadowNode` of a caller's material is wrapped, not replaced: the caller's own mask still runs, for the texts
  that cast. `receivedShadowNode` is the caller's own.
- A text without `receiveShadow` that shares a draw with one that has it is shaded with it, under a lit caller
  material. A `TextGroup`'s flags do nothing; set them on its texts.
- Built-in text materials are unlit, so `receiveShadow` changes nothing for them; it takes effect with a lit caller
  material. A built-in lit material is not part of 0.2.0.
- Under a variance shadow map Three also draws receivers into the map. A direct draw that only receives casts there,
  as any Three mesh does; in a shared draw the mask keeps only the glyphs of texts that cast.
- Open for 0.3.0: opacity-proportional shadows, a built-in lit material, and per-text receiving in a shared draw if a
  use for it appears.
