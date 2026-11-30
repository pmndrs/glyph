---
type: Log Entry
title: 'HELD ASCII anchor lint gate closure'
generated:
  by: process:docs-new
  at: '2026-11-30T16:51:41Z'
---

The ASCII-anchor policy groups the old edit bounds into a `Range<usize>` and iterates the bounded right-anchor slice directly. This resolves the `too_many_arguments` and `needless_range_loop` findings while retaining the existing bounded-window policy. The changed caller and policy tests cover the new bounds argument.

Validation on `experiments/held-rope-ascii-anchor-wip` passed the pinned shaper formatter, Glyph static check (including strict Clippy for all 11 Rust crates), full native shaper tests (512 unit and 13 integration passes; one ignored), and the full Glyph package check. The package check's JavaScript suite reported 1,111 passes and zero failures; its Rust tests, fixture checks, formatting, and strict Clippy also completed without reported failures. The package build produced the shipping JavaScript and Wasm distribution with pinned Binaryen 129. Receipts remain in the ignored checkout `.cache/held-continuation-2026-11-30/receipts/` directory.

This is a correctness and lint-gate checkpoint only. The new ASCII-anchor runtime has no complete-operation timing result; both-control parity across all seven fixed families remains open. Follow the [HELD rope performance handoff](../reports/held-rope-performance-handoff-2026-11-20.md) for the required 32-arm raw-tail protocol, artifact authentication, independent validation, and acceptance requirements.
