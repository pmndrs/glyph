---
type: Log Entry
title: 'HELD physical-byte publication evidence'
generated:
  by: process:docs-new
  at: '2026-10-18T06:57:44Z'
---

The held ordered compiler now omits byte-identical already-live field writes after canonical encoding and compacts retained payload in place, preserving checkpoints, recovery and one semantic executor. Independent cold-output and renderer oracles pass. The [wave report](https://github.com/pmndrs/glyph/blob/8957be42dce88266b8e2753c1b89a6ff02b332d0/benches/reports/held-ropes-local-2026-10-18/README.md) authenticates source/package/Wasm, scoped byte/memory savings, correctness/browser/size gates and one eight-block candidate reused against main, published 0.1.0 and prior HELD.

Dense timings remain materially slower than main/release and neutral against prior HELD; five small prior-HELD rows classify slower. No elapsed gain or no-regression clearance is claimed. The [compact frontier](../planning/publication-frontier.md) retains the seven-family scope and API/main-integration/browser-hero gaps. This checkpoint remains held and unmerged under the [accepted synchronous preparation/publication contract](../planning/decisions/retained-prepare-publish.md).
