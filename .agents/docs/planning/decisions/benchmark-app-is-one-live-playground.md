---
type: Decision
title: 'The benchmark app is one continuously rendered live-workload playground'
description: 'The benchmark application is one continuously rendered live-workload browser with one persistent renderer, not a human conformance runner.'
decision_status: Accepted
decided: '2026-12-12'
generated:
  by: process:docs-new
  at: '2026-12-12T02:25:50Z'
---

# The benchmark app is one continuously rendered live-workload playground

## Decision

The benchmark application is one continuously rendered live-workload browser, not a human conformance runner. Main
keeps only Scene and Controls; report, export, capture and conformance navigation are removed, while headless
conformance targets and workflows keep their own evidence contracts. One persistent renderer host and animation loop
survive workload and technique changes. Runtime controls stream through the existing Koota world without a timer
debounce, and Paragraph Stress changes text volume by updating its existing `Text` rather than rebuilding its scene. The
route controller is split into presentation playback, render configuration, workload controls and payload inspection
without introducing another state owner.

## Why

The app had grown a second job, a click-through conformance and reporting surface, that the headless workflows already
do with stronger evidence. Carrying both made the route controller the owner of unrelated timers, captures and report
state, and made every workload change rebuild a renderer that a real application would keep. See
[the benchmarks concept](../../packages/benchmarks.md).

## Consequences

Conformance is checked only by headless workflows such as `benchmark:raster-comparison`; the app has no report or
export view to keep in step with them. A new workload plugs into the persistent host and the split components rather
than the route controller. Frame-time measurement follows
[its own decision](./browser-frame-time-is-raf-interval.md).
