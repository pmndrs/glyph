---
type: Log Entry
title: 'PixiJS 3D text publishes itself, culls by stated bounds and is lit from its face'
generated:
  by: process:docs-new
  at: '2026-12-14T16:19:16Z'
---

Closed four gaps between `@pmndrs/glyph/pixi3d` and the Three integration ([glyph](../packages/glyph.md), PixiJS 3D
integration), against the public `@pixi/3d` 0.1.0.

**Publication.** PixiJS 3D text needed the application to call `glyph.shape()` every frame, and the `@pixi/react`
entry kept a ticker listener of its own to do it. The entry now registers one PixiJS system whose `prerender`
publishes when a root reported dirt, so any renderer's `render()` draws what changed, for any number of views and
Applications and for a manual loop, and a clean frame costs one boolean test. PixiJS adds registered systems in
`renderer.init()`, so a renderer initialised before the entry was imported has no such system: every request also
queues a microtask that publishes at the end of the task. A failure of an automatic publication is reported through
`reportError` instead of thrown, because a throw inside a ticker render ends PixiJS's frame loop; an explicit
`glyph.shape()` is still valid and still throws. The React entry lost its listener and uses the same mechanism.

**Material and pixel snapping after creation.** `text.material`, `text.pixelSnapping` and `update()` take both; the
text counts a presentation revision and the renderer rebuilds only the draws built at another one, from the retained
lanes. Three's `Text.material` is settable the same way; Three's `Text.pixelSnapping` is still fixed at construction.

**Culling.** PixiJS 3D culls by a geometry's bounds and never culls empty ones. Bitmap, MSDF and decoration draws
already stated exact quads, which is right for them. Slug draws now pad each quad by its screen fringe, a material
declares the reach of its vertex code with `boundsPadding`, a material with undeclared vertex code gets empty bounds,
and `cullable: false` opts a text out.

**Lighting.** Text quads were wound clockwise seen from +z, a back face to PixiJS 3D, so the default lit material
turned its normal away: default text was black under a light on its face and lit from behind. The quads are now
counter-clockwise. With that fixed, shadow receiving works on a blended lit material, so glyph meshes take the text's
`receiveShadow` (default `true`) instead of a hard-coded `false`. Casting stays out: 0.1.0 leaves blended materials
out of its shadow pass, which runs no material bits.

Checked on Chromium 149, with the host at a load average of 35 to 80 from other jobs: `benchmark:pixi3d-parity`
prints `pixi3d-parity-ok` for 32 scenes on WebGPU and on WebGL2 with the PixiJS side published by `app.render()`
alone; its new `culling` check finds 0 pixels differing between culled and unculled frames over 7 cameras for 14
cases per backend, and its `lighting` check finds text lit from its face (mean brightest channel 107 to 159), unlit
from behind (0 px), unlit under another mesh's shadow (0 px) and lit again with `receiveShadow: false`.
`pixi3d:tour:live-check` passes on both backends with the tour's per-frame `glyph.shape()` removed. 84 PixiJS 3D
package and React tests pass.

One thing the checks found that this change does not fix: on WebGPU, PixiJS 3D 0.1.0 shows the previous frame again
in the frame that first grows a view past its largest mesh count so far (28 to 200 to 400 meshes in the probe), with
an explicit `glyph.shape()` as much as with automatic publication, and never on WebGL2. The culling check draws one
frame before the frames it judges for that reason.
