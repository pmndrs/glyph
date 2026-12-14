---
type: Log Entry
title: "TypeGPU reaches the TSL path's text features and pixels"
generated:
  by: process:docs-new
  at: '2026-12-14T19:09:49Z'
---

Direct TypeGPU text ([@pmndrs/glyph](../packages/glyph.md)) takes `flow`, formatted content (`txt` with `span`s) and
`style.decoration`, including snapped decorations and `glyphInfo` along a line. The
[TypeGPU feature tour](../packages/typegpu-feature-tour.md) draws all twelve panels under the shared checks, which did
not change. The [parity matrix](../planning/typegpu-parity.md) lists what is equal, what is open, what separates TypeGPU
from being the shader authority in 0.3.0, and the API decisions that wait on the owner. TSL stays authoritative.

`benchmark:three-shader-parity` is new: it draws the same texts through Three with the TSL and the TypeGPU shaders, on
WebGPU and WebGL2. It found three differences, each fixed on the TypeGPU side:

- Text with `pixelSnapping`, and its decorations, was missing through `/three/typegpu` on both backends. Three asks the
  root of the vertex stage for its type before it opens the stage, and `@typegpu/three` answers by building the
  function's inputs, so their statements were lost. The output now goes through a `Fn` that names its type.
- An outline or shadow lost up to seven pixels of a scene where a pixel centre lies on the edge of the atlas cell,
  because the TypeGPU adapter tested the base sample against the cell and TSL does not.
- The adapter composed both MSDF effects for every draw; it now builds only those the draw has.

The trimming rule and the Slug quad corner moved into the TypeGPU library and both TypeGPU integrations use them. The
generated PixiJS 3D shaders are byte-identical.

Checked on 2026-12-14, host load 50 to 75: `benchmark:three-shader-parity` (80 cases, none over 8/255, largest
difference 1/255) and `benchmark:typegpu-parity` (31 scenes, none over 8/255 of Three, largest difference 5/255).
A frame of 1,000 labels (8,890 glyphs) to GPU completion took a median 0.133 ms against 0.135 ms before, three
interleaved runs each. Minified and gzipped with peers external, `/typegpu` grew by 2.9 KB to 60.2 KB and
`/three/typegpu` by 1.1 KB to 172.4 KB; `/three`, `/pixi3d` and `/core` did not grow.
