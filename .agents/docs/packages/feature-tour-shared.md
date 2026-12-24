---
type: Workspace Package
title: '@pmndrs/glyph-feature-tour-shared'
description: Content, editor, checks, glue helpers and fonts shared by the four feature tours.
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
  - id: capture
    resource: ../../../apps/feature-tour-shared/src/capture.ts
    title: Canvas capture and the check of a framework-mounted tour
  - id: three
    resource: ../../../apps/feature-tour-shared/src/three.ts
    title: Display-referred Three output and the per-glyph wave material
  - id: live-check
    resource: ../../../apps/feature-tour-shared/scripts/run-live-check.mts
    title: Process side of every tour's live check
generated:
  by: process:package-concept
  at: '2026-12-12T22:00:00Z'
---

# Package reference: `@pmndrs/glyph-feature-tour-shared`

The main entry imports only the root of `@pmndrs/glyph`; `./three` is the one module that imports a renderer.
`layoutTour(capabilities)` lays the panels an integration can show three across. Every text is a `TextSpec` keyed
`panel/name` with its font, format, style, layout and constraints: `plainSpecs(layout)` is each shown panel's title
and the static `specs`; `fieldSpec`, `liveSpecs(seconds)`, `motionSpec(index, seconds)` and `waveSpec` are the
editing, live, motion and per-glyph texts; `richSpecs` carries runs (`segments`, turned into `txt`/`span` by
`formatSegments` or into nested components by a framework tour) and `flowSpec` carries flow regions. `specOrigin`,
`specLayout` and `pickFont` turn a spec into what a text call or component takes, and `textCount(layout)` is how many
texts a tour of that layout creates. The animated specs, and the `reflowWidth`, `counterText` and `motionPose` values a
tour writes each frame, are pure functions of seconds, so a tour draws the same frame for the same time. Every tour
shows all twelve panels.

`createEditor(text)` keeps a focus and an anchor and uses only `caret`, `hitTest`, `move`, `boundary`, `rangeRects` and
`replace`. `controlledText(mounted, replace)` is that text when a framework's state owns the string; `editorMarks`
returns the caret and selection rectangles in page coordinates; `bindEditorInput` binds pointer and keyboard events of
any canvas to the editor. `createRegistry()` holds a tour's texts by key and resolves `filled(count)` once that many
are registered.

The glue helpers are numbers and DOM only: `pageFrustum`, `planeOver`, `pagePosition`, `labelRotation` and `DEPTH`
place the page in a Y-up scene; `requestedBackend()` reads the backend the page URL asks for; `canvasReader` copies a canvas of one pixel per layout unit; `verifyMountedTour` holds
a framework-mounted tour, requires the backend the page asked for, and runs `verifyTour` over its canvas.
`./three` exports `PAGE_OUTPUT`, `displayColor`, `pageTextMaterial` and `createWaveMaterial`: Three blends in linear
light under its default sRGB output, and the page, like the PixiJS 3D and TypeGPU tours, blends in display space, so
the Three tours render without an output transform and their text material applies the sRGB transfer before blending.
`vite.ts` ships the font licenses, and `scripts/run-live-check.mts` builds a tour and runs its probe once per page.

`verifyTour(tour)` asks a tour for a text by key (with the canvas position of its paragraph box) and for one opaque RGBA
frame per requested time at one pixel per layout unit. It requires two frames of one time to be identical within one step of a channel, nothing drawn
outside the panels, and every plain text's drawn ink box within 2 px of `measure().inkBounds` (grown by the style's
outline and shadow). Per panel it then checks: equal ink coverage across the three formats (under 1.1x), justified
lines ending at the margin, an empty column gutter, nothing drawn below a fixed-height box, the outline and shadow
colours and the 40% opacity blend, bidi levels and visual order, the caret and selection drawn at the editor's
rectangles through an edit, more lines at a narrower width, moved labels that keep their glyphs, a per-glyph wave taller
than its line in two colours, decoration runs as wide as their text, and no ink inside the flow exclusion.

`assets/` holds Inter (Bitmap 32 px, MSDF, Slug; U+0020-007E, U+00B7, U+2026) and Slug subsets of Amiri and Noto Sans
Devanagari limited to the characters shown, with each font's license. Uncompressed, the MSDF bakes of those two subsets
were 6.2 MB and 1.7 MB and the Slug bakes 382 kB and 89 kB; the checked-in compressed Slug files are 99 kB and 32 kB.
