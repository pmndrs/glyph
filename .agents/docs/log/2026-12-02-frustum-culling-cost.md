---
type: Log Entry
title: 'Frustum culling cost measured at 1,000 labels'
generated:
  by: process:docs-new
  at: '2026-12-02T07:16:02Z'
---

`benchmark:frustum-culling -- --cost` (benches/src/frustum-culling-cost.ts) measures what automatic Three culling
([package concept](../packages/glyph.md)) costs and saves, for #326. It renders 1,000 Bitmap labels in 100
`TextGroup` rows with all, 90%, 10% or none of the rows in a 256 × 128 orthographic view, and one ~8,000-glyph text,
in four interleaved lanes: default culling; `unculled` (every frustum test answers "inside" before reading a bound,
which is how draws rendered before culling existed); `frustumCulled = false` on every row and the large text; and a
`defineTextMaterial(…, { frustumCulled: false })` material on a second, identical root. Each lane's pixels match the
culled frame in every scene. Publication is the `updateMatrixWorld` time, the rest is `render`.

Measured on Chromium 149 with real WebGPU and WebGL2, indexed and direct, 8 rounds × 10 samples (medians; differences
are culled minus unculled, paired per round):

- Steady frames with everything visible cost the same: indexed +0.004 ms (WebGPU) and −0.009 ms (WebGL2). Direct
  differences (+0.50, −0.11 ms) are inside their round spread; a Node run of only the frustum tests puts all 1,000
  direct-mode tests at 0.066 ms and all 100 indexed tests at 0.008 ms.
- Publication time is unchanged in every lane: the bound is computed lazily at the frustum test.
- The first frame after a publication that rewrites the shared record buffers is slower culled: each draw re-measures
  its records. Editing one label with everything visible: +0.31 ms (WebGPU indexed, 3.11 against 2.79 ms), +0.38 ms
  (WebGL2 indexed), +0.57 ms (WebGPU direct, 13.0 against 12.4 ms), +0.70 ms (WebGL2 direct); mounting 10 labels
  +0.36 to +0.69 ms. In Node the re-measure is 0.17 ms (indexed) and 0.19 ms (direct) per edit, whether or not the
  edit moves later records. `frustumCulled = false` on a `TextGroup` keeps that cost (its draws still compute the
  bound and report it unbounded); only the material opt-out removes it.
- With 10% in view culling saves 1.7 to 2.2 ms of CPU per frame in direct mode (1,000 → 100 draws) and 0.1 to 0.9 ms
  indexed (101 → 10), with GPU time 0.32 → 0.05 ms (WebGPU direct) and 0.15 → 0.02 ms (WebGPU indexed). Nothing in
  view: 1,000 → 0 draws, −2.1 ms (WebGPU direct) and −2.8 ms (WebGL2 direct).

Raw reports are not tracked.
