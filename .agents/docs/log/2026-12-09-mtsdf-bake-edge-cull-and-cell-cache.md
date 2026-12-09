---
type: Log Entry
title: 'MSDF bake: unsolved far edges and a cell cache'
generated:
  by: process:docs-new
  at: '2026-12-09T15:42:40Z'
---

The boundary trace and agreement pass made MSDF bakes about 12% slower over eight showcase fonts, and Dancing Script
53% slower. A sampled profile of `measure-mtsdf-font` on Dancing Script put the cost in `agree_with_fill`, not in the
trace: 49,099 samples in the pass against 20,257 in generating the field, nearly all of them inside the distance
evaluation it calls for the exact distance.

Two changes, described under "Bake time" in
[MTSDF outline crossings and drawn bounds](../packages/glyph.md#mtsdf-outline-crossings-and-drawn-bounds):

- `distance.rs` leaves unsolved an edge whose control-point box is beyond the nearest end of an edge of each of its
  channels, keeps the end-tangent bound such an edge can still give, and skips the winding count of a curve the
  point is not level with.
- `error_correction.rs` measures where the fill is in a cell once and keeps it.

No bake changes: `fixture:mtsdf-render:check` re-bakes eight fonts byte for byte, and the fill corpus and oracle
checks pass unchanged. The eight fonts bake in 678 s against 989 s before and 881 s before the trace; Dancing Script
in 34.8 s against 102.6 s. DotGothic16 is unchanged at 339 s and has not been profiled. The generator module grows
from 45,650 to 47,777 gzip bytes, and its budget is raised to 48,000.
