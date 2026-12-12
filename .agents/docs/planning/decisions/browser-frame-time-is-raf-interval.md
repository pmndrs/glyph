---
type: Decision
title: 'Browser frame time is the interval between animation-frame timestamps'
description: 'Headline browser frame time is the elapsed time between consecutive requestAnimationFrame timestamps; renderer CPU, GPU, startup and input latency are separately named measurements.'
decision_status: Accepted
decided: '2026-12-12'
generated:
  by: process:docs-new
  at: '2026-12-12T02:25:50Z'
---

# Browser frame time is the interval between animation-frame timestamps

## Decision

Browser frame time is the elapsed time between consecutive `requestAnimationFrame` timestamps, the delta an ordinary
web game loop sees. Every live performance cell runs the unmodified persistent demo, discards 30 warmup intervals, and
reports mean, p50, p95, max and `1000 / mean` FPS over the next 120 intervals through one shared sampler. Renderer CPU
duration wraps only the synchronous workload frame and render submission; GPU query setup and asynchronous resolution
are excluded. GPU duration, startup, input latency and Rust/Wasm microbenchmarks stay separately named measurements
with their own units.

## Why

The earlier headline mixed update-count-driven timing, a fresh-iframe workflow and measurement-only query options, so
a number could include initialization or instrumentation cost that a running application never pays. One definition,
sampled the same way in every cell, makes cells comparable and matches what a user of the page experiences. See
[benchmark trust](../benchmark-trust.md).

## Consequences

The fresh-iframe performance workflow and the Paragraph Stress measurement-only query options are retired.
`benchmark:presentation-performance` reports 30 warmup plus 120 measured intervals per cell. A CPU figure is never
presented as frame time, and a new timing must be named for what it wraps. The application boundary this relies on is
[the live-playground decision](./benchmark-app-is-one-live-playground.md).
