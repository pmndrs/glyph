---
type: Log Entry
title: 'Removed dead tools, added codemod checks and a weekly fuzz run'
generated:
  by: process:docs-new
  at: '2026-12-24T19:12:50Z'
---

Removed three tools. The MTSDF baker profiler went with its `profiling` feature, its private TypeScript entry and its
recorded phase evidence; the phase numbers remain in the [2026-08-01 entry](2026-08-01-mtsdf-phase-attribution.md). The
Slug external parity capture could no longer run: it required five outputs from a split bake, which writes two. A split
Slug load stays covered by `tests/integration/compressed-rasters.test.mjs`; no test compares split and embedded pixels
on WebGPU or WebGL2. `glyph:adapters-check` repeated cases the package's Node lane runs.

Applications now checks `feature-tour-shared` and runs the PixiJS 3D, TresJS, TypeGPU and React Three Fiber tours'
`live:check`. The split-core load test now releases each face before the next, so every compression's companion loads.

CI's Static checks now run the codemod tests. A weekly `Fuzz` workflow runs the artifact validator and both cargo-fuzz
targets with a new seed, and never runs on pull requests. `fuzz-rust.mjs` accepts `-seed=` without losing its default
input limit, and both drivers print the command that repeats a run. See [benchmarks](../packages/benchmarks.md) and
[glyph](../packages/glyph.md).
