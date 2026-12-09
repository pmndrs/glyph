---
type: Workspace Package
title: '@pmndrs/glyph-hero'
description: 'The site landing page, The Living Page: a still and the site links in the document, then one continuous shot over a live editorial spread set, reflowed, edited and broken apart with Glyph on Three.js WebGPU.'
resource: ../../../apps/hero
workspace_package: '@pmndrs/glyph-hero'
documentation_type: reference
tags: [package, example, threejs, webgpu, react-three-fiber, slug, hero]
sources:
  - id: manifest
    resource: ../../../apps/hero/package.json
    title: Application manifest
  - id: policy
    resource: ../../../apps/hero/AGENTS.md
    title: Hero code policies
  - id: script
    resource: ../../../apps/hero/src/director/actions.ts
    title: The attract loop's script and the visitor's commands
  - id: page
    resource: ../../../apps/hero/src/page/systems.ts
    title: Flow, layout read and per-letter springs
  - id: capture
    resource: ../../../apps/hero/scripts/capture.mts
    title: Stepped capture and GPU frame times
  - id: verify
    resource: ../../../apps/hero/scripts/verify.mts
    title: Browser checks of a built page in Chromium and WebKit
  - id: shell
    resource: ../../../apps/hero/index.html
    title: The document, its still and its links
generated:
  by: anthropic/claude-fable-5-2
  at: '2026-11-24T08:30:00Z'
---

# Package reference: `@pmndrs/glyph-hero`

This Vite application is the site's landing page. `site`'s `build:landing` builds it into `site/dist`, beside the
docs at `/docs/` and the examples at `/examples/`. It uses only public exports of `@pmndrs/glyph` (`/react`,
`/three`, the root), React Three Fiber's WebGPU entry, Koota for state, `math`, `crashcat` for rigid bodies and
`@pmndrs/klipp` (core entry only) for virtual cameras. Its code policies are in `apps/hero/AGENTS.md`: one Koota
world, a module per domain, simulation that runs without React.

The piece is an attract loop of about a minute that hands over to the visitor on any input and resumes after 32 idle
seconds. The beats are declared as cues in `director/actions.ts`: a headline typed at a caret that lights the page, a
crane back to the spread, the gutters pulled from three columns to two, four and back, a black hole led through the
text, the rewind, a caret placed and typed at in the essay and then inside an Arabic word, and a dive through the drop
cap's counter that cuts back to the caret.

## The page around the piece

`index.html` is a page without any script: a still of the finished spread (`public/poster.webp`, and
`poster-portrait.webp` for an upright screen), the install command, links to the docs, the examples and GitHub, and
a footer below the hero so the document scrolls. Its layout is inline in the head. `main.tsx` gives the install
button its copy behaviour, asks for a WebGPU adapter, and only when one is granted fetches `mount.tsx` and everything
the live piece is built with. The loading domain publishes its phase as `data-hero-state` on the root element; at
`ready` the still fades and the first live frame is under it. Without an adapter the state is `still`, nothing more
is fetched, and a line under the still says what it is. A failure while loading or rendering sets `failed` and leaves
the still in place.

The hero does not hold the document: while the loop plays by itself the wheel and the space bar scroll the page, a
key pressed on a link or a button is that control's, and on a coarse pointer the canvas takes only horizontal drags
(`touch-action: pan-y`). Once a visitor has taken the page the wheel dives.

## How the page uses Glyph

- The essay is one `Text` whose `flow` is restated whenever a gutter, the page's edge or the hole moves: one
  rectangle region a column, each excluding the pull quote's box and the hole's polygon. `layout.dropCap` sets the
  cap. The pull quote is set at one column's measure and read with `measure()` before the body's flow is stated, so
  the exclusion is exactly as tall as the quote.
- The essay is drawn as detached glyphs from `Text.split()`. Each frame the layout is read with `Text.glyphs()` and
  every glyph on the page is set exactly where the layout has it through `Glyphs.setMatrixAt`; only a glyph coming
  back to the page (given back by the stone, or displaced by a body) rides a spring, at one shared rate and without
  overshoot. The gutters come to rest without overshoot for the same reason: a layout that passed its mark and came
  back would break a paragraph twice. A glyph's identity is the
  offset of the text it was split from, kept through edits by a table of removed offsets (`page/utils.ts`).
- A letter the hole takes leaves the text by `Text.replace(offset, offset + 1, '')` and becomes a rigid body whose
  convex pieces come from `Glyphs.outlineAt` (`physics/utils.ts`). The rewind returns each character with another
  `replace` and carries its glyph to wherever the layout then puts it.
- Clicks go through `hitTest`, the caret's rectangle and its second place at a bidi boundary through `caret`, arrow
  keys through `move`, and typing through `replace`. While a caret is in the essay the paragraph is drawn whole, and
  it is split again when something next moves it.
- Every text uses a `defineTextMaterial` factory. The body's ripple reads `paragraphPosition`; lighting reads
  `position` through the model matrix. The headline evaluates `shader.coverageAt` five times a fragment: once for
  the letter and four times a bevel's width to each side, which gives the wet-ink spread and the glass bevel's normal.
- The headline is on its own handle, created with `glyphFacts: true`. A fragment reads when its letter was typed
  from a table indexed by `context.glyphIndex`; the table is filled in glyph order from `Text.glyphs().clusters`.
  The essay stays on the default handle and stays split: its letters carry springs and rigid bodies through reflows
  and edits, which an index that shifts with every edit cannot key.

## Tiers, motion and the frame budget

`quality/content.ts` holds what each tier draws with. `full` uses four samples, depth of field and physical
transmission in the headline; `lite` uses none of them, a lower pixel ratio and fewer bodies, and is chosen at load
for a coarse pointer or a small screen, or with `?tier=lite`.

The display's refresh interval is measured while the piece downloads (`quality/display.ts`). The piece draws every
frame of a display up to about 90 Hz and every second frame of a faster one, and its budget is that pace with room
to spare and never less than 21 ms (`cadence` in `quality/utils.ts`). The budget is judged on the smoothed frame
interval: a page over it for 0.8 s is drawn a tenth lower in resolution, down to 0.6 of the tier's pixel ratio, and
gets a tenth back after five seconds comfortably under. A step given back and shed again within ninety
seconds, which is longer than the loop, becomes the ceiling, so the resolution settles. A full-tier page still late
at the least resolution moves to lite at the loop's next cut, because a tier change rebuilds the canvas, and never
moves back. If frames at the least resolution are not 15% shorter than at the first step down, the resolution was
not the cause, as when a browser saving power shows half the display's frames: the page takes its resolution back
once, asks for no other tier, and stops steering. A rebuilt canvas prepares behind a black cover.

With `prefers-reduced-motion`, or `?still`, the attract loop does not play: the finished spread is shown, cameras
cut, letters do not spring and the grain holds still. That frame is the one the stills are captured from.

## Workflows

`hero:bake` bakes the seven font subsets to Slug (`--check` verifies them): the serif keeps ASCII for typing and
its outlines for rigid bodies, the headline and label faces keep only the characters the page sets. `hero:dev`
serves the page. `hero:poster` captures the two stills from the less-motion page. `hero:capture` steps a `?probe`
page a sixtieth of a second at a time in Chromium or WebKit (`--engine webkit`), runs a scenario of director
commands (`attract`, `interact`), saves frames and a video, fails on console errors or when the engine's text and
the script's account of it disagree, and reports GPU timestamp-query time and step time per beat; `--realtime` lets
the display's clock run and reports frame intervals instead. `hero:verify` serves a built page (`--dir site/dist`
for the site) to Chromium and WebKit and checks the still before the live frame, the bytes served, frame intervals
through the loop by beat and what the budget did, that no frame goes back to the one before the last or is black
between drawn ones, the less-motion page, a browser without WebGPU, a phone that scrolls, and real mouse and key
events.

## Known limits

- Sound from the earlier hero is not ported.
- On an upright phone the whole-spread shots show the page small, as an object on a dark field. No portrait layout
  of the spread exists.
- Every font is fetched before the first live frame, though the opening beat sets only the headline.
- A touch keyboard is not raised for typing: the caret takes hardware key events only.
- The GPU time reported is the sum of a frame's pass timestamps, which on Apple GPUs can exceed the frame interval
  it was measured in. It is evidence between configurations, not an absolute.
