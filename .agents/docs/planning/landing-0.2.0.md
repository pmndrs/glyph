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

Complete through step 5: #325 merged on 2026-12-02 (`c40f9c55f`), and the [release runbook](release-0.2.0-runbook.md)
owns the rest. Written 2026-12-01; current at `sil-green-83`. The release candidate is draft PR #325 (`experiments/segment-indexed-layout`), the top of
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

## Decisions (Justin, 2026-12-01: "you are taking the lead")

- **#320** fixed at `sil-green-83`: `init()` retries on request, renders never retry.
- **#312** superseded: the baker subsets the CFF table itself (`sil-green-87`,
  [decision](decisions/cff-subset-outline-table.md)); one CJK character prepares 3,864 bytes, was 15.98 MB.
- **#315** keep the Tres example at three draws; close the PR as conflicting with our probe.
- **#313** moves to 0.3.0 (needs an oracle re-freeze).
- **API:** `glyphInfo` keeps its name and per-handle scope. Exposing the stable glyph id is deferred to 0.3.0: reading
  one more lane would push MSDF in indexed mode past WebGPU's default eight vertex storage buffers. PixiJS 3D decoration
  material format, draw-space origin, package-drawn caret and per-glyph decoration segments are 0.3.0.
- **Frozen `harfbuzz.json` references** stay. The `harfbuzzReferenceVersion` artifact field stays.
- **Pull requests #311, #314, #316, #319, #303** are closed when #325 merges, with #325 named as the PR that carries them.

## Sequence

1. **Done:** CI green on the branch (`sil-green-80`, `-83`, manual runs); `main` merged (`-78`); fix audit (`-79`);
   #321 note and bake error lines (`-81`); #318 R3F alpha.6 and the #323 lifecycle lane (`-82`); #320 (`-83`).
2. **Done since:** small fixes and the peer check in CI (`-84`); the #254 adapters suite (`-85`); abandoned-render
   latch (`-86`); real CFF subsetting (`-87`). **In flight:** the Slug curve-row end defect; CI's full performance suite.
3. **Then, alone on a quiet machine:** the comparison against v0.1.0 and `main` (#324): seven families, ordered blocks,
   absolute p50 and tails, plus the adapters suite. Rows to watch: Latin 15k sweep, ASCII frame, width sweeps, Geeza Pro
   edits (deliberately slower), browser headline after `-69`. Its result decides merge or fix.
4. **Version and notes:** set `packages/glyph` to `0.2.0` (it is still `0.1.0`), turn the changelog's "Unreleased —
   targets 0.2.0" into the release entry, final read of `MIGRATION-0.2.md`.
5. **Land.** Mark the stack ready and review #325. The lower layers conflict with `main` on their own (#310 is reported
   conflicting; only #325 carries the resolution), so try `gh stack merge` with merge commits first; if GitHub refuses,
   retarget #325 to `main` and merge it with a merge commit, which makes #292, #301, #302 and #310 merged by ancestry.
   Never squash: 742 commits with 112 merges cannot be replayed. Then close #311, #314, #316, #319, #303 and #315.
6. **Tag and publish** `0.2.0` after a green `main` run, as its own step.
   #325 merged on 2026-12-02 (`c40f9c55f`); the [release runbook](release-0.2.0-runbook.md) carries steps 4 and 6 from
   there.
7. **After 0.2.0.** Docs site and the Living Page hero (`experiments/sil-site-hero` carries both) as their own PR; #313,
   #269 (needs HarfRust `variations` restored), stable glyph id for materials, PixiJS 3D decoration materials.

## Known gaps accepted for 0.2.0

- CI's software GPU cannot see an MSDF trimming error below 23 of 255 levels; a hardware run can.
- `init()` retry is tested in Node, not in a real browser.
- PixiJS 3D decorations ignore the text material.
- GitHub has not started pull-request CI on #325 since its first run (merge state "unknown"); branch runs are manual.

## Known risks

- The branch had no CI until 2026-12-01.
- Breaking changes are larger than #253 assumed: thrown render failures, `overflow`, bake feature defaults (every font must be
  rebaked), TypeGPU Bitmap sampling, the Wasm ABI, removed `order` and `--yes`.
- Performance claims rest on loaded-machine runs until step 3.
