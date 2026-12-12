---
type: Log Entry
title: 'Benchmark app reduced to one live-workload playground'
generated:
  by: process:docs-new
  at: '2026-12-12T02:25:50Z'
---

The benchmark app is reduced to its continuous live-workload role. Human conformance, capture, report and export
navigation are removed; headless conformance targets and workflows are kept. Presentation playback, workload controls,
render configuration and payload inspection are split out of the route controller into their own components. Runtime
sliders stream directly through Koota, and Paragraph Stress mutates its retained `Text` when volume changes instead of
rebuilding its scene. The decision is
[one live-workload playground](../planning/decisions/benchmark-app-is-one-live-playground.md).

Live frame time has one definition: 30 warmup animation-frame intervals followed by 120 consecutive RAF timestamp
deltas. The persistent demo reports mean, p50, p95, max and mean-derived FPS; a separately labelled CPU summary measures
the same render-loop bodies and excludes GPU-query setup and asynchronous resolution. The decision is
[frame time is the RAF interval](../planning/decisions/browser-frame-time-is-raf-interval.md).

The change was written in September against an older `main` and rebased in December. The rebase kept what `main` had
added to the same files since: live DPR propagation in the comparison workload, the GPU-timer retirement test beside the
new host timing test, and the Billboard Labels amount label, which moved into the split workload controls. The concept
is [the benchmarks package](../packages/benchmarks.md).
