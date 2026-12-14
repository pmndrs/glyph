---
type: Log Entry
title: 'Deliver the transform table when an equal Text replaces a disposed one'
generated:
  by: process:docs-new
  at: '2026-12-14T14:08:07Z'
---

A `Text` created in the frame that an equal `Text` of the same root was disposed drew nothing in Three and ignored
its position and visibility until its content changed; in TypeGPU it drew at the origin
([glyph](../packages/glyph.md#retained-frame-transaction)). A changed React or Vue `key` does exactly this.

The new Text does not take the disposed one's transform identity: the planner's leases hold that identity until the
removal is published, so the new Text gets the next one (2 becomes 3). In indexed transform mode the engine writes
that identity into the transform-index lane, which is a buffer patch. The draw and primitive records of the two Texts
are equal, so the engine omitted its bindings, the display list was `unchanged`, and the display list is the only
thing that carries the transform table to a renderer. Three kept identity 2 bound to the disposed object (out of the
scene, so hidden), never wrote row 3, and dropped the new object's transform updates as unknown. TypeGPU never
uploaded row 3 either.

The planner owns the table, so it now says when it changed. It remembers the table of the last accepted publication
and sets a new `publishBindings` frame flag when the table it is about to deliver is another one; a table rebuilt to
the same content stays the accepted table. The engine then publishes its bindings even when every record equals the
live one, and does not take the reorder or reuse shortcuts that publish none. Retained host topology is certified
only for the accepted table. No renderer changed, and no publication is added: the flag rides the publication that the
mount and the removal already cause. Three cannot take the table alone, because a larger table reallocates the
transform storage that its materials bind, and that needs the draws.

Pixi3D was not affected: its transforms are direct, each draw record names its transform, and a new identity already
changed the record. React and Vue hold no transform state of their own.

`text-replacement-transform-table.test.mjs` covers an equal replacement (draws, moves, hides, and the disposed Text
no longer drives a glyph), which publications deliver a display list, a replacement with other content, several
replacements in one frame followed by a second generation, a disposal without a replacement, and the same equal
replacement in TypeGPU and Pixi3D. Built from `origin/main` source with the previous shaper, four of the seven fail
(the three equal-replacement Three cases and TypeGPU) and the other three pass. A shaper unit test proves that one
request publishes equal records once, without patches or retirements.

The shaper Wasm grows by 414 bytes, 115 gzip (528,699 to 528,814 at `gzip -9`).
