---
type: Log Entry
title: 'Close the reorder and TypeGPU move regressions of the 0.2.0 publication suite'
generated:
  by: process:docs-new
  at: '2026-12-02T04:16:23Z'
---

CI's `publication` Labs suite read 14 rows slower than `main` on the 0.2.0 branch. Two were real and are closed here;
the rest are how Labs samples a row, not work the branch added. See [glyph](../packages/glyph.md) and the
[size record](../planning/wasm-size-reduction.md).

**Reorder 1,000 unchanged labels** (9,000 published instances) hit the reorder tier and paid for it in three places,
measured with an in-process probe over the Labs fixture, interleaved rounds, median of per-round p50: `main` 1.34 ms,
`sil-green-89` 1.63 ms, now 1.26 ms.

- The tier sorted the committed instances by stable id and then sorted the requested slots a second time only to detect
  an identity named twice. The first sort's index field now carries a claim bit and the second sort is gone.
- `sort_pairs` shared `sort_pairs_by`'s comparator instantiation since `748046ba3`, which about doubled every keyed
  sort. It has its own instantiation again for `+1,178` bytes of gzip.
- Collecting the stable ids projected each glyph's whole gathered row. `InlineLeaf::drawn_glyph` reads the five fields a
  reorder needs through the same row, cluster and style lookup `projected_source_row` uses, and the identity after a
  match is tried before the binary search.

**Move 1,000 TypeGPU labels** cost a `Set` insertion per `update({ position })` and a `WeakMap` read and write per
transform at draw. A transform belongs to one renderer, so it carries its uploaded revision and a queued flag: 180 µs
to 140 µs against `main`'s 80 µs. The remaining difference is the per-label transform-table write at draw, which `main`
made inside `update()` as a per-Text uniform write; one coalesced table write for many moved labels would remove it and
needs the recording host to count positions inside a larger write.

**Rows that stay.** Labs forces a full collection before every sample and, for a call longer than 65 µs, times single
calls in a fresh process after one warm-up call. The `[setter only]` rows, the 10-label publication rows and the group
toggle are faster than `main` once warm (512 text setters 0.47 ms to 0.38 ms, a colour setter 5.1 µs to 4.0 µs, toggle
0.24 ms to 0.22 ms) and slower only in that cold regime, where a text setter's extra 0.7 kB of short-lived objects and
the larger code path show. The same CI run times one colour setter at 175 µs alone and 32 µs batched.

The two "type one character ... and measure" rows of the `edit` suite alternate an insertion with its removal. `main`
measures against the published paragraph, so restoring the drawn text is a cheap query and half of its samples are
that; the branch prepares durably, so both directions are an incremental edit. An insertion and its measurement take
1.88 ms on `main` and 0.25 ms on the branch (Fredoka 1.36 ms and 0.47 ms); the restore takes 0.07 ms and 0.24 ms
(Fredoka 0.08 ms and 0.46 ms).
