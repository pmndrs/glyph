---
type: Log Entry
title: "The Living Page is the site's landing page, ported to 0.2.0 at sil-green-83"
generated:
  by: process:docs-new
  at: '2026-12-01T22:03:27Z'
---

On `experiments/sil-site-hero` (the docs site branch with `sil-green-83` and `experiments/sil-hero` merged), the
site's landing page is now [the hero](../packages/hero.md), and the hero runs on the 0.2.0 code at `sil-green-83`.
Nothing under `packages/` changed.

- **Wiring.** `apps/hero` stays its own workspace app; the site's `build:landing` runs its Vite build into
  `site/dist`. The wordmark scene under `site/landing` is removed with its face and bake script. The chorus faces
  stay there, because the examples' shaping scene loads nine of them.
- **Port.** React Three Fiber `10.0.0-alpha.6` no longer ships `useRenderPipeline` (it moved to `@react-three/tsl`),
  takes the fps cap as a Canvas prop, and makes the scheduler's `physics` phase a fixed step. The hero builds
  three's `RenderPipeline` itself, runs its simulation in `update`, and uses Fiber's own `Environment` in place of
  drei's. The site's bloom scenes and post-processing guide import the hook from `@react-three/tsl`, and the
  explainer root presents through a pipeline that may be absent and turns its pooled renderer's shadow map on.
- **Fonts.** Rebaked with the 0.2.0 baker and cut to what the page sets: 2,147,508 to 1,367,000 bytes over seven
  artifacts. The Japanese specimen moved from the CID-keyed Noto showcase to M PLUS 1p. Amiri is 834 kB of the
  remainder: 22 code points close over 652 glyphs.
- **Glyph facts.** The headline is on a handle with `glyphFacts: true` and reads a letter's arrival at
  `context.glyphIndex`. The essay's `split()` stays, because its letters carry springs and rigid bodies through
  edits. Splitting the essay measured 45 to 94 ms in Chromium and 48 to 69 ms in WebKit.
- **The page.** A still, the install command and the links are in the document before any script. The live piece
  is fetched only where a WebGPU adapter is granted. The loop no longer holds the wheel, the space bar or a
  finger's vertical drag.
- **Pace and budget.** The fixed 60 fps cap is replaced by a pace measured from the display, the budget follows
  it, a step of resolution that had to be shed again within 90 s becomes the ceiling, and a page whose frames did
  not shorten at the least resolution takes its resolution back once and stops steering.
- **Checks.** `hero:verify` drives a built page in Chromium and Playwright WebKit; `site:verify-browser` asserts
  the landing's still, links, handover and a frame watch.

Not done: no person has reviewed the motion, nothing was run in Safari itself or on a phone, the opening's letter
flashes were not measured against a flash threshold, and a touch keyboard is still not raised.
