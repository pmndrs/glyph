---
type: Log Entry
title: 'Bounded Three update ranges when the host does not upload'
generated:
  by: process:docs-new
  at: '2026-12-12T19:16:45Z'
---

Bounded the pending update ranges of Three storage attributes ([glyph](../packages/glyph.md)). Three clears an
attribute's update ranges only when it uploads it, and the per-frame transform synchronizer added one range per moved
transform without a cap. Draws that were not rendered left the list growing every frame, and the WebGL2 fallback, which
samples storage through a PBO texture, never clears it at all. `benchmark:presentation` exposed it: on WebGL2, after
Billboard Labels animated its label transforms, a 65,536-float transform table held 586,001 pending ranges and the next
publication spent 12 to 27 s in `mergeUpdateRange` (CPU profile of the workload switch), which is the 30 s settle
timeout the workflow reported.

A texture-backed attribute now keeps no ranges, the synchronizer folds the ranges to their envelope once they outnumber
the table's rows, and a merge folds any list longer than its 32-range cap before scanning it. The synchronizer still
dirties the WebGL2 texture only on a frame that changed a transform. Three regression tests cover the three bounds; the
live-Text one fails on the previous source with 513 pending ranges for a 16-row table.

The same workflow also failed earlier on a stale expectation: Editorial has drawn in one call since
[clipped columns stopped splitting draws](../planning/decisions/overflow-visible-clip-swap.md), and the benchmark's
pinned topology still said three. It now says one ([benchmarks](../packages/benchmarks.md)).

Checked on Chromium 149: `benchmark:presentation` and `benchmark:presentation -- --typegpu` each settle all 60 cells
(ten workloads, Bitmap/MTSDF/Slug, WebGPU and WebGL2) with Editorial at one draw, Icon Grid at two, Rich Text at five.
Neither run passed before: both stopped at the first Editorial cell, and with that expectation corrected, at the
WebGL2 Bitmap switch out of Billboard Labels.
