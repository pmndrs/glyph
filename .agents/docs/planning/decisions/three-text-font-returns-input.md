---
type: Decision
title: 'Three text.font returns the font as given'
description: 'Three text.font returns the Font, FontStack or FontFace selection the caller gave, never a Font the text leased, matching TypeGPU and PixiJS 3D.'
decision_status: Accepted
decided: '2026-12-18'
generated:
  by: process:docs-new
  at: '2026-12-18T07:16:54Z'
---

# Three text.font returns the font as given

## Decision

Three `text.font` returns the font exactly as the caller last gave it: a `Font`, a `FontStack` (of Fonts, faces or
both) or a FontFace selection, and a family name reads as the FontFace it named. Its type is the setter's,
`FontFaceSelectionInput<Format>`. The Fonts a text leases for the faces it names stay private to the text and are
released by it alone. TypeGPU and PixiJS 3D already read back the input, so every renderer now does.

## Why

A text's face leases are its own: it releases them when its font changes and on dispose
([font-face members](font-face-members-in-font-stacks.md)). Returning one from `text.font` handed callers an object
whose lifetime another object controlled, against that decision's own rule that "a lease never escapes to the caller".
Two probes on `6572cbeca` showed the cost:

- a text built from `a.font` threw `font has been disposed` on its next restyle once `a` changed font or was
  disposed;
- `text.font.dispose()` disposed the text's own lease and broke its next restyle, while the face stayed loaded.

PixiJS 3D, which returns the input, passed both. A Font or face read back is the caller's, so passing it on, forgetting
it or disposing it follows the caller's ownership ([D-298](../decision-register.md): face disposal never invalidates
independently bound Fonts). Nothing in the package, its tests outside the lease tests, the apps or the guides read the
leased Font back.

## Consequences

Supersedes the clause of [font-face members](font-face-members-in-font-stacks.md) that Three `text.font` reads back
the resolved Fonts. A 0.1.0 caller passed only Fonts and gets the same Font back.

Lost: reading the format a handle chose for a face given without one. Package tests observe the leased Fonts through the
internal `boundTextFont()`; a public read-only property can be added if an application needs it. `FontFaceSelectionInput`,
the type of both the setter and the getter, is still not a root export.
