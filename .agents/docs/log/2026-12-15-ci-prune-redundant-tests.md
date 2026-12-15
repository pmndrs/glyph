---
type: Log Entry
title: 'Prune dead harnesses and redundant tests'
generated:
  by: process:docs-new
  at: '2026-12-15T09:17:52Z'
---

Removed experiment harnesses, day-0 oracles and redundant tests that no longer guard the shipped package, its apps or
the reports CI posts. Each group was deleted with its evidence recorded in its own commit body. About 26,800 lines are
gone across 38 deleted files and the shaper's unit-test modules
([glyph](../packages/glyph.md), [benchmarks](../packages/benchmarks.md)).

- Harnesses: KTX runtime comparisons, the placement-representation lab, host-variant size evidence, shaper
  combination/ablation/memory builders, the engine kernel lab, archived codemod runs, the msdfgen MTSDF oracle evidence
  and unreachable benchmark modules.
- Oracles nobody ran: the frozen legacy-shaper Wasm fixture is replaced by a binaryen module that reports ABI 0. The
  glyph-outline skrifa oracle (integration tests that `cargo test --lib` never built) is deleted; the outline decoder
  has no remaining skrifa comparison. The HarfRust parity pass with `fork-default-features`, a configuration Glyph does
  not ship, is dropped; the shipped-configuration pass stays.
- Redundant tests: 339 shaper unit tests and three Node tests had no unique covered line and no unique kill in a
  sampled mutation matrix. Shaper covered product lines stay at 42,691 (aggregate `cargo llvm-cov`). The matrix's score
  holds at 229 of 295 viable mutants. `cargo test --lib` falls from 118 s to about 20 s on a shared 16 GB Mac.
  Node src union coverage is unchanged at 61,340 lines and 75,274 branches.

Not verified: per-case Node coverage (only per-file overlap was measured), the Wasm32 test build, and font-baker or
mtsdf Rust suites, which were not pruned.
