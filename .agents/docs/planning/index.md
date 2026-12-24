# Planning concepts

## Product, API, and execution

- [Flat record contract for renderers](flat-record-contract.md) — what the flat paragraph engine publishes for 0.3.0, how each renderer treats empty rows, and partial lane uploads on WebGL2.
- [Flat engine lines, slots and cuts](flat-line-plan.md) — the four general parts that carry widths, measurement, alignment, cuts, columns, drop caps and exclusions in the flat engine, and their order.
- [What an edit in justified columns has to cost](flat-edit-cost.md) — the cost of each stage of an edit, the least work the result allows, and the order of building.
- [Publication frontier checklist](publication-frontier.md) — history of the held rope publication wave, merged with the [dense-stage layout refactor](segment-indexed-layout.md) in #325.
- [Release 0.2.0 runbook](release-0.2.0-runbook.md) — the remaining steps to tag and publish 0.2.0.
- [Project brief](project-brief.md) — product intent, merged v0, target v1, and later horizon.
- [Three.js text API](three-api.md) — authoritative `glyph.fontFace()`, `ThreeConfig`, `TextGroup`, and `Text` surface, including roots, font leases, ordering, and render-loop synchronization.
- [Planner-assisted detached glyph slices](detached-glyph-slice.md) — synchronous committed-record copies, independent Three.js `Glyphs` and decoration objects, matrix ownership, and first-frame upload invariants.
- [Failure inventory and dispositions](failure-inventory.md) — every failure of the text pipeline, where it surfaces, what state remains, how it recovers, and the test that scripts it.
- [0.2.0 package issues](issues-0.2.0/index.md) — local issue records for the hero and docs-site findings: reproduction, root cause, chosen fix, and status.
- [Migrating from 0.1.0](migration-from-0.1.0.md) — every breaking change since the published 0.1.0, for application authors and renderer integrators, with what to change.
- [Glyph integration API](core-api.md) — authoritative application and integrator API for fonts, measurement, GlyphConfig, Codec command data, CommandBufferView, DisplayList, renderer decode, handles, and roots.
- [Session handoff](session-handoff.md) — the decisions, corrections, and open questions from the API hardening session, including why measurement is two calls and what they should be named.
- [Example renderer](example-renderer.md) — why a non-Three consumer exists, what it proves about the public GlyphConfig contract, and how it divides work with the TypeGPU shader subpath.
- [Renderer integration guide](../guides/renderer-integration.md) — how to implement a custom engine through one inferred `GlyphConfig` using the same public contract as Three.
- [TypeGPU-first shader authority](typegpu-first-shader-authority.md) — exploratory package shape and falsifiable proof ladder for sharing complete raster kernels with direct WebGPU hosts, Three.js, and gpucat without changing core.
- [TypeGPU parity matrix](typegpu-parity.md) — what the TSL path supports, which TypeGPU surface matches it, each remaining gap with its size, and the ahead-of-time compilation state.
- [Architecture](architecture.md) — system ownership, import boundaries, and runtime flow.
- [External gpucat integration fitness plan](gpucat-integration.md) — public-surface mapping, external-package boundary, ordering/lifecycle plan, and remaining shader-reuse proof for gpucat.
- [Canonical roadmap](../roadmap/roadmap.md) — authoritative implementation order and exit gates.
- [Glyph alpha fast-follow implementation brief](api-alpha-fast-follow.md) — disposable post-merge prompt for the deferred Rust audit and remaining production-review findings; delete it when the accepted work is complete.
- [uikit integration](uikit-integration.md) — third-party retained-layout integration boundary.

## Data and extension contracts

- [Shaping data contract V0](shaping-data-contract.md) — reduced SFNT and Wasm shaping ABI.
- [Raster data contract V0](raster-data-contract.md) — raster records, texture resources, and paging.
- [glTF extension drafts](extensions/index.md) — core and companion extension schemas.
- [glTF registration draft](gltf-extension-registration.md) — proposed Khronos prefix/extension submission.

## Verification and tooling

- [V0 version pins](version-contract.md) — exact toolchain, oracle, schema, validator, ABI, format, and generator versions.
- [Portable font baker implementation evidence](font-baker-implementation.md) — package-owned Rust/Wasm/TypeScript core evidence; roadmap status remains canonical.
- [Layout rules the font baker loses](lost-layout-rules.md) — what skera 0.5.1 drops, one small font for each as a future test, and the route of a lost warning.
- [Wasm allocator experiment](font-baker-allocator.md) — allocator candidates, representative workloads, and selection gate.
- [Benchmark plan](benchmark-plan.md) — benchmark harness and performance evidence.
- [Conformance plan](conformance-plan.md) — correctness oracles and acceptance gates.
- [Tooling fixtures](tooling-fixtures.md) — reproducible sources, goldens, and validators.
- [Autoresearch protocol](autoresearch.md) — controlled optimization workflow.
- [Untrusted-resource validation library admission](untrusted-validation-research.md) — measured hand-validator, Zod Mini, Valibot, Ajv standalone, and TypeBox comparison.

## Shaping research

- [Retained text assignment and incremental invalidation](retained-text-assignment.md) — historical retained-assignment and rope plan, Xi/Rope Science and SWAR research, and Labs/cold-oracle gates; its held rope waves merged with the [dense-stage layout refactor](segment-indexed-layout.md) in #325.
- [Dense stages and local edits](segment-indexed-layout.md) — the layout refactor merged in #325, with its [build log](segment-indexed-layout-build-log.md).

- [Shaper VM research](shaper-vm-research/index.md) — sources on font engines, parallel matching, bytecode VMs and Wasm SIMD, with the log of every experiment.
- [Shaping compilation and execution research](shaping-compilation-research.md) — closed-corpus baking, semantic bytecode, per-font CPU/Wasm specialization, and WebGPU execution research.
- [Language-aware font units and physical bitmap strikes](language-and-strike-bundles.md) — coverage-first language delivery, CJK units, DPR selection, and independent strike residency.
- [Responsive editorial flow and mixed-raster composition](editorial-flow-layout.md) — research motivation, Pretext comparison, and benchmark concept for post-v1 editorial flow; implementation is owned by the fragment-relative reflow plan.
- [Fragment-relative reflow and LayoutRun placement](fragment-relative-reflow.md) — active Milestone 12 implementation and proof plan for stable run placement, polygon exclusions, projected objects, and same-source drop caps.
- [Paragraph-scoped preparation and synchronous layout queries](paragraph-query-preparation.md) — one-paragraph
  prepare/query, retained candidate adoption, and why it needs no third full buffer.

## Rendering analysis

- [Adaptive dirty-range uploads](dirty-range-upload-research.md) — three-flatland comparison, existing Rust upload-cost
  model, backend behavior, remaining per-buffer work, and measurement gate.
- [MTSDF generation research](mtsdf-generation-research.md) — primary literature, implementation/license survey, owned Rust boundary, and data-oriented optimization gates.
- [Grayscale bitmap hinting research](bitmap-hinting-research.md) — native pixel placement, hinted strikes, and four-phase grayscale packing gates.
- [Renderer capabilities](renderer-capabilities.md) — feature matrix and developer guidance.
- [Implementation difficulty](implementation-difficulty.md) — relative correctness and performance effort.
- [Payload budget](payload-budget.md) — serialized, decoded, and resident cost model.
- [Shaper and baker Wasm size reduction](wasm-size-reduction.md) — measured byte attribution for the distributed Wasm artifacts, the remaining levers, and the staged-table delivery model that keeps one runtime.
- [GPU compression and Rust container ownership](gpu-compression.md) — transport/GPU compression constraints plus the GLB/KTX2 serializer decision.
- [Slug audit](slug-audit.md) — prior-art findings and implementation disposition.
- [Wire needs from the renderer lane](wire-needs.md) — proposed per-span effect mask and engine-owned atlas residency records that would replace commit-time scans in the MSDF renderer.

## Governance

- [Decisions](decisions/) — one file per decision since D-372; list with `docs:list -- decision`.
- [Decision register](decision-register.md) — frozen D-001–D-372 architectural decision status.
- [Architecture decision records](decisions/0001-package-runtime-boundaries.md) — accepted rationale grouped by package/runtime, shaping/identity, raster/container, and verification/optimization boundaries.
- [Open questions](open-questions.md) — unresolved decisions and required experiments.
