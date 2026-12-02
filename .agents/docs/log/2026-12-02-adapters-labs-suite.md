---
type: Log Entry
title: 'Package Labs adapters suite'
generated:
  by: process:docs-new
  at: '2026-12-02T00:33:40Z'
---

Added the standalone `adapters` suite to `benchmark:labs-package` for #254 (0.2.0 plan #253, step 3), described in
[benchmarks](../packages/benchmarks.md). It times React (Fiber 10.0.0-alpha.6 and 9.7.0), Vue through Tres 5.8.3 and
TypeGPU through their public entries from the installed artifact, with framework peers installed into each consumer
and identical for baseline and candidate. Seven checked rows per adapter separate one cold mount with a fresh font from
steady edits, style, reflow, churn, a 1,000-label edit and an equal-props re-render or position-only move. `full`
excludes the suite, so main-branch runs keep their time and their coverage check, now 220 identities.

`framework-publication.bench.ts` no longer imports `dist/vue/internal/*`, `dist/internal/desired-text.js` or
`dist/formatted-text.js`: its two rows that timed those helpers are retired in favour of the adapters suite, and its
public Three formatted-flow row stays. The TypeGPU recording root is shared by the `publication` and `adapters` suites.

While building the React host, `@react-three/test-renderer`'s `advanceFrames` was observed to call
`scene.onBeforeRender` without `onAfterRender` under Fiber 10.0.0-alpha.6. On the 0.2.0 candidate that leaves the Three
root's render-depth count raised, and no later scene traversal publishes; pinned main and 0.1.0 still publish. The
suite therefore never advances the test renderer's frame loop. The candidate behaviour is handed to review with a
minimal case; no package source changed here.

A first local run (branch artifact `1719a8df` against canary `e4e265b7`, then 0.1.0) passed every check on all arms.
The host was loaded by other builds, so its timings are not performance evidence.
