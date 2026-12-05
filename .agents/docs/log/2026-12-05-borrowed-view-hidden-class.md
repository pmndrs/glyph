---
type: Log Entry
title: 'Borrowed glyph views keep their optimized code across major collections'
generated:
  by: process:docs-new
  at: '2026-12-05T15:33:04Z'
---

Issue #345: `borrow glyphs from 1000 steadily promoted retained labels` read +0.98, +0.01, +1.68, +1.55 and
+0.10 ms against published 0.1.0 over five CI runs. The workload itself costs the same in both versions (0.42 ms on
0.1.0, 0.46 ms on `main`, 16 interleaved processes each). The difference appears only after a major collection, and
Labs forces one before every sample. See [glyph](../packages/glyph.md). This is the mechanism of the
[setter record](2026-12-04-setter-hidden-class-deoptimizations.md) on a different object.

**Cause.** A `readGlyphs` view lives for one callback, so a major collection usually finds none alive. V8 holds a
class instance's hidden class only through its instances, drops it, and discards the optimized code of everything
specialised on it. Over the last 40 of 100 forced collections `--trace-deopt` recorded 81 deoptimizations ("embedded
weak objects cleared") on `main`: the view factory, its constructor, `get glyphCount` and `glyphAt`, 17 times
each. 0.1.0 loses the same four (65 in all) but has less code to warm up again, which is the whole of the gap: 1.20 ms
on 0.1.0 against 1.65 ms on `main` with a forced collection before every call. Holding one promoted view alive in the
harness removed every deoptimization on an unchanged package; holding a glyph record did not.

**Change.** `expireBorrowedGlyphLayout` ends a view's borrow by clearing what it was lent (the columns, or the
transport, publication, demand and fetched window, and the outline decoder), so an expired view holds nothing and
every access throws as before. The last expired view of each kind stays referenced in
`internal/borrowed-layout-view.ts`, which keeps the hidden class. Expiry by cleared fields replaces the three closures
`_readGlyphs` made per call (`assertActive`, `decodeOutline`, the read counter); the planner keeps one decoder and
passes the demand object.

**Measured** (Apple M-series, Node 24.18.0, 16 interleaved processes, median of process p50s):

|                                      |    0.1.0 | `main` (`4934cec7`) | this change |
| ------------------------------------ | -------: | ------------------: | ----------: |
| no collection                        | 0.416 ms |            0.463 ms |    0.429 ms |
| forced collection before each call   | 1.203 ms |            1.649 ms |    1.015 ms |
| deoptimizations, last 40 collections |       65 |                  81 |           0 |

**Checked.** `pnpm check` in `packages/glyph` (1,579 tests). The existing expiry test now also asserts that a later
borrow does not revive an earlier view.

**Not verified here.** CI Labs on the pull request; the retained view of the unpromoted kind (`BorrowedGlyphLayoutView`)
is covered by the same mechanism but was not timed separately.
