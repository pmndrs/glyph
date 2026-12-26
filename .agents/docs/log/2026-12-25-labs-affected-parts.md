---
type: Log Entry
title: 'Pull requests run every affected benchmark in parts'
generated:
  by: process:docs-new
  at: '2026-12-25T02:23:08Z'
---

A core change affects every benchmark, about 50 minutes of comparison, so such a pull request measured only `smoke`.
[Package Labs](../packages/benchmarks.md) now splits an affected set over 20 minutes into up to four parts, the longest
about 13 minutes, with `adapters` beside them. The 20-minute budget now applies to the longest job; `smoke` remains the
fallback when one exceeds it.
