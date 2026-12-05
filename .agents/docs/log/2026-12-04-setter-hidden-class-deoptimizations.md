---
type: Log Entry
title: 'Close the bulk setter-only regression of 0.2.0 against 0.1.0'
generated:
  by: process:docs-new
  at: '2026-12-04T19:02:40Z'
---

Issue #337: against published 0.1.0 the `[setter only]` Labs rows read 34–50% slower (publish 1,024 texts 5.81 ms to
8.72 ms on CI) while the same workloads through a frame were faster. No work moved into the setter. A text setter
enters no wasm in either version and, once warm, costs the same: 0.85 ms for 1,024 setters on 0.1.0 and 0.83 ms on
`main`. See [glyph](../packages/glyph.md). This replaces the explanation in the
[2 December record](2026-12-02-reorder-tier-and-typegpu-move-cost.md), which put the cold-regime cost on short-lived
objects and a larger code path; `main` allocates 266 bytes per setter against 0.1.0's 272.

**Cause.** Labs forces a major collection before every sample, and these rows alternate two texts without ever
publishing. V8 holds a hidden class only through its live objects, and deoptimizes every function specialised on a
class the collection reclaims. Three objects on the setter path had a class of their own that no longer-lived object
shared, each proved with `%HaveSameMap` on a build patched to expose them:

- `forkResolvedTextWithText` built a text-only update's source with a spread; `snapshotTextOptions` builds a resolved
  one from a literal. Same keys, same order, different class. Since 0.2.0 the planner keeps the prepared value when a
  setter restores it and drops the fork, so every second pass left no fork alive.
- `replaceDesiredString` restated a Three `Text`'s desired state with a spread, against `normalizeDesired`'s literal.
- `reusablePlainTextUpdate` grew the `{ text }` update a property at a time; no update outlives its setter.

Over the last 40 of 100 forced collections of the 1,024-setter loop, `--trace-deopt` recorded 43 deoptimizations
("embedded weak objects cleared") across 12 functions on `main`, 11 on 0.1.0, and none after this change.

**Change.** `retainedTextSource` is the one site that builds a retained source and `desiredTextState` the one that
builds a desired state, each leaving an absent property absent; the text-only update is one literal. A forked source
whose predecessor stated no order now carries `order` in its canonical position rather than last. No public surface
changed.

**Measured** on a shared machine, Labs `batch` suite, 8 blocks, p50, candidate against the named baseline:

| Row                                                |        0.1.0 |              `main` |                                         this change |
| -------------------------------------------------- | -----------: | ------------------: | --------------------------------------------------: |
| publish 1024 retained Text instances [setter only] | 1.52–1.76 ms | +1.11 ms (4 blocks) | +0.03 ms, +0.59 ms (two runs); +0.22 ms in `stress` |
| rewrite 512 labels in one group [setter only]      | 0.91–0.97 ms | +0.44 ms (4 blocks) |                       −0.21 ms, +0.20 ms (two runs) |
| toggle one group containing 1000 retained labels   | 0.44–0.53 ms | +0.16 ms (4 blocks) | +0.02 ms, +0.27 ms (two runs); −0.04 ms in `stress` |

The two runs differ by the machine's other load, not by the build. Against `main` directly (8 blocks) the setter-only
rows are 19.5–31.9% faster, publish 1,024 through a frame is 6.1% faster, and no `[setter + read]` or frame row is
slower. CI has not run this change; its runners read `main`'s deltas on these rows at 1.6–2.6 times the local ones.

**What stays.** The first four or so samples of a row are still slower than later ones: the trace
shows "field type constness changed" deoptimizations at the first collection, which fits a fixture that constructs
thousands of texts before any setter writes their fields, and 0.1.0 shows the same. The toggle row
has no deoptimization in either version and is equal once warm (0.214 ms on 0.1.0, 0.217 ms here); its cold-window
difference was not attributed.
