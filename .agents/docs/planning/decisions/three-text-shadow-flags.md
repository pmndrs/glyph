---
type: Decision
title: 'Three text shadow flags: a TextGroup adds, alpha casts at one half, flags stay internal'
description: 'castShadow and receiveShadow on a TextGroup add to what its Texts state; a layer casts where its paint alpha is at least 0.5; the flags are not on the exported material binding.'
decision_status: Proposed
decided: '2026-12-13'
generated:
  by: process:docs-new
  at: '2026-12-13T15:39:26Z'
---

# Three text shadow flags: a TextGroup adds, alpha casts at one half, flags stay internal

## Decision

Three text takes its shadow behaviour from Three's own `castShadow` and `receiveShadow`, and adds no API.

- **A TextGroup adds; a Text cannot opt out.** A text casts when it, or any `TextGroup` enclosing it, has
  `castShadow` set, and receives by the same rule for `receiveShadow`. To keep one text out of the shadow of a
  casting group, set the flag on the group's other texts instead of the group, or move that text out of the group.
- **A layer casts whole or not at all.** A fragment is written to the shadow map where a layer of ink (fill or
  outline) covers at least half of it and that layer's paint alpha, style opacity included, is at least 0.5. The
  two tests are separate, so opacity never changes the outline of the shadow. The 2D drop shadow of `style.shadow`
  never casts. A caller's material that sets no `maskShadowNode` or `maskNode` gets the same shape, and casts while
  the `opacityNode` it draws with is at least half of that coverage.
- **The flags are not public types.** They are resolved per text into its material binding's identity and kept in
  an internal table beside the batch scope. `ThreeMaterialBinding` has no shadow field.
- **Both flags split draws.** Texts that differ in either flag never share a draw.

## Why

Three's flags are plain booleans that default to `false`, with no unset state. "The text's own value wins" would
need to tell a text that says `false` from one that says nothing, which takes a third state and so new API; with the
booleans as they are, it would also make a group's flag do nothing, since every text states `false`. OR is the only
rule the existing surface can express in which a group's flag means something, and it is what `<TextGroup
castShadow>` reads as in React and Vue.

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
mesh that receives (`RenderObject.js`; three 0.185.0, 0.186.0 and 0.187.0). One draw mesh has one value of each, so
texts that differ cannot share it.

## Consequences

- A batch with mixed flags costs one more draw per material binding per distinct combination.
- Built-in text materials are unlit, so `receiveShadow` changes nothing for them; it takes effect with a lit caller
  material. A built-in lit material is not part of 0.2.0.
- Under a variance shadow map Three also draws receivers into the map, so a text that only receives casts there, as
  any Three mesh does.
- Open for 0.3.0: opacity-proportional shadows, a built-in lit material, and an opt-out inside a casting group if a
  use for it appears.
