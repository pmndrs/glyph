---
type: Workspace Package
title: '@pmndrs/glyph-feature-tour-shared'
description: Renderer-neutral content, editor, checks and fonts shared by the PixiJS 3D and TypeGPU feature tours.
resource: ../../../apps/feature-tour-shared
workspace_package: '@pmndrs/glyph-feature-tour-shared'
documentation_type: reference
tags: [package, example, shared, verification]
sources:
  - id: manifest
    resource: ../../../apps/feature-tour-shared/package.json
    title: Manifest and font bake commands
  - id: content
    resource: ../../../apps/feature-tour-shared/src/content.ts
    title: Panel grid, palette, copy and plain text specs
  - id: editor
    resource: ../../../apps/feature-tour-shared/src/editor.ts
    title: Caret and selection over the text queries
  - id: verify
    resource: ../../../apps/feature-tour-shared/src/verify.ts
    title: Layout and pixel checks of a tour
generated:
  by: process:package-concept
  at: '2026-12-12T22:00:00Z'
---

# Package reference: `@pmndrs/glyph-feature-tour-shared`

This private package imports only the root of `@pmndrs/glyph`. `layoutTour(capabilities)` lays the panels an
integration can show three across; `specs` lists every text that is plain data, keyed `panel/name`, with its font,
format, style, layout and constraints. The animated panels are pure functions of seconds (`reflowWidth`, `counterText`,
`motionPose`, `WAVE`), so a tour draws the same frame for the same time.

`createEditor(text)` keeps a focus and an anchor and uses only `caret`, `hitTest`, `move`, `boundary`, `rangeRects` and
`replace`.

`verifyTour(tour)` asks a tour for a text by key (with the canvas position of its paragraph box) and for one opaque RGBA
frame per requested time at one pixel per layout unit. It requires two frames of one time to be identical, nothing drawn
outside the panels, and every plain text's drawn ink box within 2 px of `measure().inkBounds` (grown by the style's
outline and shadow). Per panel it then checks: equal ink coverage across the three formats (under 1.1x), justified
lines ending at the margin, an empty column gutter, nothing drawn below a fixed-height box, the outline and shadow
colours and the 40% opacity blend, bidi levels and visual order, the caret and selection drawn at the editor's
rectangles through an edit, more lines at a narrower width, moved labels that keep their glyphs, a per-glyph wave taller
than its line in two colours, decoration runs as wide as their text, and no ink inside the flow exclusion.

`assets/` holds Inter (Bitmap 32 px, MSDF, Slug; U+0020-007E, U+00B7, U+2026) and Slug subsets of Amiri and Noto Sans
Devanagari limited to the characters shown, with each font's license. The MSDF bakes of those two subsets were 6.2 MB
and 1.7 MB; the Slug bakes are 382 kB and 89 kB.
