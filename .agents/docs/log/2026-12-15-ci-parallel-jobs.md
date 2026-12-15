---
type: Log Entry
title: 'CI checks run as parallel jobs over one build'
generated:
  by: process:docs-new
  at: '2026-12-15T06:50:49Z'
---

CI's single `Check` job ran every gate in sequence: 1,060 s on main run 49437629977, after the 50 s `Static checks`
job it waited for. It is now six jobs, and `Check` is an aggregate that needs all of them and `Static checks`, so
branch protection still requires one status. `Build` runs the [@pmndrs/glyph](../packages/glyph.md) `build` lane and
uploads `dist`; `Rust` runs the `rust` lane beside it; `Node tests`, `Peers`, `Browser checks` and `Applications`
download `dist` and start when `Build` ends. The package size job measures that same `dist` instead of building its
own.

The package `check` now has three lanes (`check -- --lane build|rust|node`); a local run takes all three in order,
with the same gates as before. Every crate's native tests and Clippy share one target directory, so a dependency
common to several crates builds once; the crates keep their own lockfiles, because their pins differ and one Cargo
workspace would re-resolve them and change the shipped Wasm. Rust tests build at opt-level 1, with debug assertions
and overflow checks on.

Peer checks now verify only the workspace's Three (0.187.0) and React Three Fiber (10.0.0-alpha.6), alone and with
React 19.3.1, through the new `glyph:peer-check --workspace-peers`. The floor run (Three 0.185.0, Fiber 9.7.0, React
19.0.0), Three 0.186.1 and Fiber 9.8.2 are no longer run, so the lower ends of the published peer ranges, which did not
change, are proven only by manual runs.

Checked on 2026-12-15 on an M-series Mac under a load average of 58 to 82 from unrelated work, so the times are loose:
the five shipped Wasm modules hash the same before and after. The shaper's 590 unit tests took 283 and 470 s
unoptimized and 10 and 33 s at opt-level 1, interleaved; a warm `glyph check` took 629 s before and 397 s after. Both
peer checks pass (238 and 34 tests each), and the `Browser checks` and `Applications` steps pass from a checkout
holding only the core `dist`.
