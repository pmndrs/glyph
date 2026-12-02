---
type: Plan
title: 'Landing 0.2.0'
description: 'The sequence to land 0.2.0 from draft PR #325 at sil-green-79: CI, owner decisions, remaining release work, validation, GitHub alignment and the stack merge.'
status: draft
generated:
  by: anthropic/claude-fable-5-2
  at: '2026-12-01T18:00:00Z'
---

# Landing 0.2.0

Written 2026-12-01 at `sil-green-79`. The release candidate is draft PR #325 (`experiments/segment-indexed-layout`), the top of
stack #292 → #301 → #302 → #310 → #325. It contains every lower layer and `main` at #317. This file replaces the sequence
in issue #253, which was written against the older `6668f9b7` snapshot.

## Where it stands

| Area            | State                                                                                                | Evidence                                            |
| --------------- | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| Correctness     | Layout oracle equal, native and wasm: 605 cases, 56,400 incremental-versus-cold requests, 0 unlisted | build log, `sil-green-73` (last Rust change)        |
| `main`          | Merged; #317 was already ported, built `dist` identical before and after                             | `sil-green-78`                                      |
| Release fixes   | #311, #314, #316, #317, #319, #322, #303 are in; #312 differs by design; #313, #320 open             | `sil-green-79`                                      |
| CI on #325      | Red at one step: MSDF distance proof on the software GPU (passes on Metal and on #310)               | run 46674989337                                     |
| Performance     | Edit rows measured per tag on a loaded machine; no both-control quiet run                            | build log; #324                                     |
| Docs site, hero | Separate branches; docs at `sil-green-77`, hero at `sil-green-69`                                    | `experiments/sil-docs-site`, `experiments/sil-hero` |

## Sequence

1. **Make CI green on #325.** Find why the MSDF proof differs on the software GPU and fix the renderer or the proof; then run
   the rest of the CI job to surface anything hiding behind it. Nothing else lands before this.
2. **Owner decisions** (each blocks one item below):
   - #320: `glyph.init()` retries after every rejection, or only after a transient one (fetch, compile), ABI rejection staying sticky.
   - #312: superseded on `experiments/sil-cff`: the baker subsets the CFF table, so one CJK character prepares 3,864 bytes
     and neither the whole-table copy nor `allowWholeFaceFallback` is needed
     ([decision](decisions/cff-subset-outline-table.md), proposed).
   - #315: keep the Tres example's three draws, or switch it to `batching="shared"` and expect two.
   - #313 (mixed-direction corrected breaks): 0.3.0, since it moves line breaks and needs an approved oracle re-freeze.
   - API names and surface added since `sil-green-70`: `glyphFacts`, `bitmapFilter` per handle, `pixelSnapping` getters,
     PixiJS 3D `'decoration'` material format, exposing the stable glyph id, a draw-space origin.
3. **Finish release work on #325** (independent lanes, each its own tag):
   - #320 fix once decided; #321 custom-Wasm ABI migration note (shaper ABI is 2, `main` is 1).
   - #318 R3F and test-renderer to `10.0.0-alpha.6`, keeping v9; then the R3F lifecycle scene #323 still asks for.
   - #254 adapters suite from installed archives (React, Vue/Tres, TypeGPU), replacing `dist/internal` imports.
   - `glyph bake --layout-features -mark` prints a raw stack trace; PixiJS 3D decorations ignore the text material.
4. **Validate the exact artifact.**
   - Quiet-machine comparison against v0.1.0 and `main` (#324): seven families, ordered blocks, absolute p50 and tails. Rows to
     watch: Latin 15k sweep, ASCII frame, width sweeps, Geeza Pro edits (deliberately slower), browser headline after `-69`.
   - Packed consumer, browser conformance, R3F and Tres routes, TypeGPU live check, WebGPU and WebGL2, Safari/WebKit.
   - Size: core shaper 527.6 kB gzip at `-73` (v0.1.0 501 kB, `main` 541 kB).
5. **Align GitHub.** Close as contained in #325: #311, #314, #316, #319, #303. Close as superseded: #138 (old docs site),
   #212 (old hero). Retire `experiments/held-rope-ascii-anchor-wip` (`8f072445` equals #325's first commit; `6668f9b7`
   touches deleted files). Rewrite #253's sequence to this file. Keep #269 and #313 for 0.3.0.
6. **Land.** Mark the stack ready, review #325 against the build log, then `gh stack merge` the five layers together. Tagging
   and publishing are a separate decision after the merge.
7. **After 0.2.0.** Rebase and open the docs-site and hero branches as their own PRs; #313, #269 (needs HarfRust
   `variations` restored), per-glyph decoration segments, package-drawn caret.

## Known risks

- The branch had no CI until 2026-12-01; more CI-only failures may follow the first.
- Breaking changes are larger than #253 assumed: thrown render failures, `overflow`, bake feature defaults (every font must be
  rebaked), TypeGPU Bitmap sampling, removed `order` and `--yes`. `MIGRATION-0.2.md` covers them; #321 does not exist yet.
- Performance claims rest on loaded-machine runs.
