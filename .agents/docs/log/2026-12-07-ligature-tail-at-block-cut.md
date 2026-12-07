---
type: Log Entry
title: 'A ligature that ends a layout run at a block cut is placed'
generated:
  by: process:docs-new
  at: '2026-12-07T16:49:14Z'
---

The engine keeps one cluster per grapheme, and a ligature's glyph belongs to its first grapheme, so the graphemes it
absorbs are clusters without glyphs. The run-local kernel (`rust/shaper/src/engine/run_local_kernel.rs`) closes a block
before every cluster whose ordinal in its layout run is a multiple of 64 and gives a candidate block without rows no
block: its clusters keep `u32::MAX` in the cluster-to-block lane. A layout run whose 64k-th cluster is absorbed and whose
later clusters, if any, are absorbed too therefore ends in clusters with no block: `=>`, `->` or `fi` as the last two
units of 64k+1 units of text, of a line that ends in a hard break, or of a script or font-size run. The 64-cluster cut
arrived with the kernel after 0.1.0, whose writer closed a block only when its envelope outgrew the local range.

`ClusterArena::placement_cluster_at` (`rust/shaper/src/engine/cluster_state/placement.rs`) accepted a missing block for
a hard break only and returned `InvalidRequest` for any other cluster, so preparation refused the paragraph:
`measure paragraph failed with glyph-engine status 6` from `measure()`, `glyphs()` and render, for any technique, size
or width. It now reads the lane the kernel wrote: a cluster in no block is placed by its own identity at the pen, as a
hard break is, and a segment never extends past one. Positioning already carried such segments
(`PlacementSegment::numeric_block_ordinal == u32::MAX` with no glyphs).

`rust/shaper/src/engine/state/detached_cluster_tests.rs` sweeps Inter text of 1 to 330 units and the cuts at 512, 1,024
and 1,088 with four ligature endings, requires the isolated clusters to be exactly those the cut rule predicts and every
placement segment to sit at the pen its clusters' advances give, and requires nine edits that move a ligature across a
cut to equal a cold build. `tests/integration/ligature-at-block-cut.test.mjs` sweeps 2 to 1,100 units through the
public API against the same text continued by a word, seven run-ending positions, retained edits, and caret and
selection reads. See [the package concept](../packages/glyph.md).
