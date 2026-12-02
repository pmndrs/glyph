---
type: Log Entry
title: 'Build dense ordered roots in the existing layout and integrate main typography'
generated:
  by: process:docs-new
  at: '2026-10-18T16:30:28Z'
---

The [preparation/publication contract](../planning/decisions/retained-prepare-publish.md) continues to use one
synchronous Rust executor and the existing packed/SoA storage. The completed preceding request/iterator/binding wave
is documented separately in the [portable artifact and full-suite evidence](https://github.com/pmndrs/glyph/blob/8957be42dce88266b8e2753c1b89a6ff02b332d0/benches/reports/held-ropes-local-2026-10-18/combined-request-iterator-binding.md).
Its clean source is `57243ee5`, packed archive SHA-256 `ef8e4183b4bc61153c5e207abf797d5728fc7f42c3d4f9caeb9cb645c1707471`.
Its dense regression remains open; those measurements do not certify the following source.

The real gh-stack chain was rebased onto current main `4e25a96a`, retaining #292 → #301 → #302 → draft #310.
The extension required a manual repair of the lowest branch's old base; the four lowest commits were replayed from
its proven merge base, and `gh stack rebase --no-trunk --upstack --remote origin` replayed the dependent branches.
Conflicts were resolved by native Sol6 Medium implementors and scoped fresh Sol High source reviews. No main changes
were merged and no stack layer was merged or released. The lower #292 fixture/import correction belongs to its
native typography producer; source identities and the reviewed top patch were preserved across the subsequent restack.

Main's font dimensions, line typography, ABI-1 bootstrap and anchor semantics now use the retained prepared pipeline.
The Rust-generated semantic record is 84 bytes; its typography is compared in full-record equality. Borrowed query
lifetimes, requested-only summaries, independent split and lazy unqueried bounds remain. Three keeps desired and
accepted anchor placement consistent, preserves both owned references during a clean anchor-only adoption and applies
split offsets once. An explicit unknown-ink demand materializes owned prepared columns and derives ink from those
columns; it does not invoke a second semantic executor. TypeGPU passes the existing owned property snapshots to the
controller, so mutation of a caller's reused style/layout/constraints object cannot masquerade as an anchor-only edit.
Accepted ownership transfers precede fallible anchor/uniform work; a uniform failure queues the next explicit shape,
settles sibling text and retires storage through the existing owner. No hidden retry or speculative cache is added.

The dense ordered path admits a direct root build only after a complete physical scan proves every nonempty accepted
slot changed and validates physical/input correspondence. It constructs balanced 32-record leaves through a fallible
exact-count producer, without copying old leaves before replacing every row. It retains the original node/Arc format,
accepted snapshot and normal pending-generation ownership. Sparse and partial updates use the same ordered
copy-on-write updater as before. Construction is Θ(G) record work, O(G/32) nodes and O(log(G/32+1)) stack. There is no
full flat temporary, second persistent layout, cache, new executor, ABI change from this dense kernel, or segmented
storage migration. Old-row comparison and the second final `instance_state` derivation remain; they are not claimed
removed. The replaced dense old-leaf copy/overwrite traversal and eager pending clone are retired on the admitted path.

Independent flat constructor oracles cover leaf boundaries and multiple tree heights, summaries, forward/reverse
navigation, cursor, retained snapshots, and callback/summary failure. The downstream ordered oracle compares cold
full output for complete dirty physical order, sparse/partial changes and abort/retry; its old-leaf-copy count is zero
on the admitted full case. A same-height/different-cap/x-height cold oracle protects the integrated typography.
Fresh High dense-kernel, main-adoption, TypeGPU ownership and public API/ABI-source reviews found no unresolved issue.

Initial execution passed four focused Rust tests. The first full package check passed 1,101 Node cases and failed four
old query-first assertions about absent ink and positioning-query counts. Source already provides prepared ink; no
production work was added to emulate those counts. The two test files preserve public bounds/typography/anchor/cache
and edit-refresh oracles and now count actual preparations. Their 45 focused cases pass. The following package run passed1,140 Node tests and575native tests (one existing
ignored) before static-only findings. A shadowed test variable and equivalent Clippy spelling were corrected; the
complete standalone static gate then exited0. The earlier full command retains exit2. Full benchmark check exited0
through Portless:166Vitest cases,28workflow tests,16Chromium conformance cases, packed-consumer flow and final build.
The initial un-Portless sandbox Chromium denial, distinct successful escalated recovery, closed owned ports and
exact logs are retained locally. The build regenerated no tracked ABI-source changes. Final generated-artifact and
delivery/performance gates are recorded in the [compact frontier](../planning/publication-frontier.md) as they complete; this source record makes no
latency or no-regression claim. All seven families and dense correction remain open until the frozen candidate's
current-main and published 0.1.0 comparisons, size/memory, peer/lifetime and browser/hero evidence are complete.
The stack remains held and unmerged; no release, tag or demo merge.
