---
type: Log Entry
title: 'Three cull bounds re-measure only the draws a publication changed'
generated:
  by: process:docs-new
  at: '2026-12-02T14:08:46Z'
---

For #331. A Three draw's cull bound ([package concept](../packages/glyph.md)) was re-measured at the first frustum test
after any version bump of the attributes it reads, and the record buffers are root-wide, so one edit made every draw
measure all its records again ([cost measurement](2026-12-02-frustum-culling-cost.md)). A draw now keeps its
measurement unless its run moved or resized, a publication wrote inside the bytes of its run, or a placement entry
its records name changed value. Each retained buffer keeps the byte ranges of its last four committed uploads
(`BufferWrites` in `three/internal/host-buffer.ts`, filled from the ranges the commit already uploads); the draw side is
`DrawBounds` in `three/internal/draw-bounds.ts`. Placement entries are compared by value because slots are scattered
through the table and the engine coalesces nearby writes. Record boxes are reused between measurements.

Not done: a run whose start or count changed always measures again. An edit that changes a glyph count is published
as a rewritten tail (a `write` patch, not a `copy`), so nothing a publication carries says the records at the new
offset are the ones at the old; and a reparenting can hand interchangeable indexed draws their neighbours' runs with
no record rewritten at all. Rebasing a moved run's bound needs the engine to say which records it moved.

`frustumCulled = false` on a `Text`, `TextGroup` or `Glyphs` no longer measures: a direct draw has one member, an
indexed draw whose records changed reads their transform indices up to the first opted-out member, and the measurement
is made when the object opts back in.

Measured at 1,000 Bitmap labels in 100 `TextGroup` rows, Chromium 149, before against after.

`benchmark:frustum-culling -- --cost --rounds=8 --samples=10`, WebGPU indexed, everything in view: `render` ms with
culling on minus unculled, paired per round (median, range of rounds). The last column is the same difference for rows
with `frustumCulled = false`. The direct lanes (1,000 draws, 2 to 3 ms per render, rounds spread by up to 1 ms) do not
resolve these differences before or after.

| First frame after               | Before                | After                 | Rows opted out  |
| ------------------------------- | --------------------- | --------------------- | --------------- |
| nothing (steady)                | −0.006 (−0.07..+0.09) | +0.008 (0.00..+0.05)  | −0.016 → +0.001 |
| an edit keeping the glyph count | +0.274 (+0.14..+0.34) | +0.047 (+0.03..+0.15) | +0.255 → +0.029 |
| an edit changing it, first row  | +0.271 (+0.14..+0.49) | +0.269 (+0.25..+0.48) | +0.278 → +0.012 |
| an edit changing it, last row   | +0.256 (+0.08..+0.34) | +0.099 (+0.04..+0.18) | +0.253 → +0.026 |
| mounting 10 labels              | +0.300 (+0.03..+0.63) | +0.127 (+0.04..+0.23) | +0.242 → +0.047 |

Publication (`updateMatrixWorld`) with culling on minus unculled stays inside ±0.09 ms in every row, before and after,
with no trend.

Only the frustum tests, in Node with no GPU (an unsaved script: Three's test over every draw, median of 400 frames,
five interleaved runs per build), ms for all draws, before → after:

| Frustum tests                        | Indexed (100 draws) | Direct (1,000 draws) |
| ------------------------------------ | ------------------- | -------------------- |
| steady frame                         | 0.0082 → 0.0082     | 0.0726 → 0.0731      |
| after an edit keeping the count      | 0.176 → 0.018       | 0.235 → 0.145        |
| after an edit changing it, first row | 0.194 → 0.153       | 0.248 → 0.265        |
| after an edit changing it, middle    | 0.190 → 0.082       | 0.243 → 0.230        |
| after an edit changing it, last row  | 0.185 → 0.017       | 0.237 → 0.174        |
| after mounting or unmounting 10      | 0.192 → 0.064       | 0.264 → 0.230        |
| after one row moved                  | 0.049 → 0.049       | 0.074 → 0.075        |
| rows opted out, count-changing edit  | 0.197 → 0.019       | 0.362 → 0.253        |

The publication before each of those tests took the same time before and after, within 2% (indexed 0.51, 1.67, 1.39,
1.16 and 3.4 ms; direct 3.1, 8.8, 8.4, 8.2 and 11.1 ms). Three costs are left. After a same-count edit in direct mode
every clean draw still checks the upload log of three buffers and its placement entries. After a moved row or a mount
in indexed mode every draw places its boxes by the transform table again, which is still keyed by the table's version
alone. And the tests after a count-changing edit in the first row of a direct root, where every draw moved, are about
7% slower than before.

Proved by `benchmark:frustum-culling` (166 pixel-identical cases on WebGPU and WebGL2, indexed and direct): twelve
changes after which only some draws measure again, each also rendered with every surviving draw given its bound from
before the change, which the pixel oracle must catch wherever such a draw is in view (ten of twelve indexed, eight
direct; the rest change no bound of a draw in view). With the log's overlap test removed the proof fails at the
same-count edit, and with moved runs keeping their bound it fails at the mount. The package tests add the same cases
against the layout engine's ink box and a seeded sequence of 1,500 publications per transform mode.
