---
type: Workspace Package
title: '@pmndrs/glyph-benchmarks'
description: Provides the shared interactive and automated benchmark product surface.
resource: ../../../benches
workspace_package: '@pmndrs/glyph-benchmarks'
documentation_type: reference
tags: [package, benchmarks, react, vite, product-e2e]
sources:
  - resource: ../../../benches/scripts/observe-application-memory.mts
    title: Untimed installed-package application memory observer
  - resource: ../../../benches/scripts/support/darwin-family-footprint.c
    title: Darwin process-family physical footprint sweep
  - resource: ../../../benches/labs/package/bulk-memory.observe.mts
    title: Bulk-write checkpoints and independent cold controls
  - resource: https://github.com/pmndrs/glyph/blob/8957be42dce88266b8e2753c1b89a6ff02b332d0/benches/reports/held-ropes-local-2026-10-19/README.md
    title: Authenticated current-machine full HELD evidence
  - id: manifest
    resource: ../../../benches/package.json
    title: Package manifest
  - id: vite-config
    resource: ../../../benches/vite.config.ts
    title: Benchmark development and preview server configuration
  - id: benchmark-plan
    resource: ../planning/benchmark-plan.md
    title: Benchmark plan
  - id: benchmark-ipsum
    resource: ../../../benches/src/workloads/benchmark-ipsum/scene.ts
    title: Canonical benchmark ipsum corpus
  - id: advanced-shaping-workload
    resource: ../../../benches/src/workloads/advanced-shaping/scene.ts
    title: Authored Advanced Shaping workload timeline
  - id: live-text-scene
    resource: ../../../benches/src/workloads/shared/live-text-scene.ts
    title: Public-API-facing live Text scene contract
  - id: live-text-scene-registry
    resource: ../../../benches/src/workloads/live-text-scenes.ts
    title: Single-paragraph workload scene registry
  - id: benchmark-font-assets
    resource: ../../../benches/src/workloads/font-assets/index.ts
    title: Canonical selected-technique font-asset adapter
  - id: benchmark-font-asset-contract
    resource: ../../../benches/src/workloads/font-assets/contracts.ts
    title: Typed fixture delivery request and result contract
  - id: benchmark-runtime-font-assets
    resource: ../../../benches/src/workloads/font-assets/runtime.ts
    title: Shared Glyph font loading, source-font path, and delivery instrumentation
  - id: runtime-fallback-parity-probe
    resource: ../../../benches/vitexec/runtime-fallback-parity.probe.ts
    title: Baked and runtime delivery parity probe
  - id: slug-role-scenes
    resource: ../../../benches/src/benchmark/targets/conformance/raster/slug-role-scenes.ts
    title: Slug release-role scene definitions
  - id: slug-role-scene-evidence
    resource: ../../../benches/fixtures/results/slug-role-scenes-chromium149.json
    title: Retained Slug release-role evidence
  - id: slug-outline-research
    resource: ../planning/slug-outline-research.md
    title: Slug outline architecture
  - id: slug-external-render-parity-probe
    resource: ../../../benches/vitexec/slug-external-render-parity.probe.ts
    title: Fully external Slug public-rendering parity probe
  - id: slug-external-render-parity-evidence
    resource: ../../../benches/fixtures/results/slug-external-render-parity-chromium149.json
    title: Retained fully external Slug rendering evidence
  - id: icon-grid-evidence
    resource: ../../../benches/fixtures/results/icon-grid-retained-evidence-chromium149.json
    title: Retained complete icon-grid traversal evidence
  - id: low-level-raster-reference
    resource: ../../../benches/src/benchmark/low-level/raster/source-outline-reference.ts
    title: Shared low-level source-outline oracle
  - id: external-raster-product-target
    resource: ../../../benches/src/benchmark/targets/product/external-raster-proof.ts
    title: External raster public-API product proof
  - id: react-text-product-target
    resource: ../../../benches/src/benchmark/targets/product/react-text.ts
    title: React Text reconciliation product target
  - id: v1-bitmap-proof
    resource: ../../../benches/src/v1-bitmap-proof.ts
    title: Target-v1 retained Bitmap browser proof
  - id: v1-mtsdf-proof
    resource: ../../../benches/src/v1-mtsdf-proof.ts
    title: Target-v1 retained MTSDF browser proof
  - id: msdf-distance-proof
    resource: ../../../benches/src/v1-msdf-distance-proof.ts
    title: MSDF distance-field numeric and custom-material browser proof
  - id: v1-slug-proof
    resource: ../../../benches/src/v1-slug-proof.ts
    title: Target-v1 retained Slug browser proof
  - id: v1-compose-proof
    resource: ../../../benches/src/v1-compose-proof.ts
    title: Target-v1 composed canonical-shader browser proof
  - id: slug-nonlinear-proof
    resource: ../../../benches/src/slug-nonlinear-proof.ts
    title: Nonlinear Slug material and independent rectangular pixel-area oracle
  - id: slug-nonlinear-fixture
    resource: ../../../benches/src/slug-nonlinear-fixture.ts
    title: Authenticated contour coordinates and derived numeric error bound
  - id: slug-footprint-control
    resource: ../../../benches/scripts/support/slug-footprint-control.mts
    title: Original-coordinate derivative negative control
  - id: paragraph-contracts
    resource: ../../../benches/src/benchmark/targets/conformance/paragraph-contracts.ts
    title: Public Rust paragraph conformance target
  - id: bitmap-text-product-target
    resource: ../../../benches/src/benchmark/targets/product/bitmap-text.ts
    title: Finite Bitmap public Text product target
  - id: mtsdf-text-product-target
    resource: ../../../benches/src/benchmark/targets/product/mtsdf-text.ts
    title: Finite MTSDF public Text product target
  - id: slug-text-product-target
    resource: ../../../benches/src/benchmark/targets/product/slug-text.ts
    title: Finite Slug public Text product target
  - id: bitmap-finite-scene
    resource: ../../../benches/src/benchmark/low-level/raster/bitmap-finite-scene.ts
    title: Shared finite Bitmap scene and exact CPU-reference capture
  - id: bitmap-conformance-line
    resource: ../../../benches/src/techniques/bitmap/conformance-line.ts
    title: Target-v1 committed Bitmap conformance paragraph
  - id: bitmap-conformance-capture
    resource: ../../../benches/src/benchmark/targets/conformance/raster/bitmap-capture.ts
    title: Target-owned finite Bitmap conformance capture
  - id: rgba-readback
    resource: ../../../benches/src/benchmark/low-level/raster/rgba-readback.ts
    title: Renderer-neutral RGBA8 readback normalization
  - id: bitmap-atlas-metadata
    resource: ../../../benches/src/techniques/bitmap/metadata.ts
    title: Bitmap technique atlas metadata inspection
  - id: mtsdf-raster-configuration
    resource: ../../../benches/src/techniques/mtsdf/metadata.ts
    title: MTSDF technique configuration inspection
  - id: slug-raster-configuration
    resource: ../../../benches/src/techniques/slug/metadata.ts
    title: Slug technique allocation inspection
  - id: bitmap-persistent-scene
    resource: ../../../benches/src/techniques/bitmap/persistent-scene.ts
    title: Bitmap live Text technique adapter
  - id: mtsdf-persistent-scene
    resource: ../../../benches/src/techniques/mtsdf/persistent-scene.ts
    title: MTSDF live Text technique adapter
  - id: slug-persistent-scene
    resource: ../../../benches/src/techniques/slug/persistent-scene.ts
    title: Slug live Text technique adapter
  - id: renderer-lifecycle
    resource: ../../../benches/src/renderer/webgpu-renderer.ts
    title: Shared renderer creation and disposal lifecycle
  - id: gpu-frame-timer
    resource: ../../../benches/src/renderer/gpu-frame-timer.ts
    title: Backend-specific GPU timing and readback retirement
  - id: presentation-workload-probe
    resource: ../../../benches/scripts/run-presentation-workload-probe.mts
    title: Sequential Presentation workload and backend-switch product probe
  - id: prebuilt-preview
    resource: ../../../benches/scripts/dev-built.mts
    title: Benchmark preview over already-built runtime artifacts
  - id: runtime-world
    resource: ../../../benches/src/benchmark/runtime-world.ts
    title: Koota benchmark runtime trait schema
  - id: workload-catalog
    resource: ../../../benches/src/workloads/catalog.ts
    title: Typed live-workload policy catalog
  - id: icon-grid-workload
    resource: ../../../benches/src/workloads/icon-grid/scene.ts
    title: Retained Icon Grid workload instance and public Text example
  - id: application-routes
    resource: ../../../benches/src/app.tsx
    title: Main and Presentation route entry
  - id: harness-route
    resource: ../../../benches/src/routes/harness-route.tsx
    title: Shared Main and Presentation provider identity
  - id: harness-controller
    resource: ../../../benches/src/controllers/harness-controller.tsx
    title: URL, preload transition, and live-scene controller
  - id: presentation-playback
    resource: ../../../benches/src/controllers/presentation-playback.tsx
    title: Presentation keyboard and timed-playback controller
  - id: workload-controls
    resource: ../../../benches/src/components/workload-controls.tsx
    title: Live workload and shaping controls
  - id: payload-inspector
    resource: ../../../benches/src/components/payload-inspector.tsx
    title: Package and GPU resource inspector
  - id: harness-scene
    resource: ../../../benches/src/surfaces/harness/scene.tsx
    title: Benchmark and conformance scene composition
  - id: persistent-harness-layout
    resource: ../../../benches/src/surfaces/harness/persistent-layout.tsx
    title: Persistent renderer provider and application layout adapter
  - id: harness-layout
    resource: ../../../benches/src/components/harness-layout.tsx
    title: Main and Presentation application chrome
  - id: bitmap-live-viewport
    resource: ../../../benches/src/surfaces/benchmark/bitmap-text-viewport.tsx
    title: Bitmap persistent live-text viewport controller
  - id: sdf-live-viewports
    resource: ../../../benches/src/surfaces/benchmark/sdf-text-viewports.tsx
    title: MTSDF and Slug persistent live-text viewport controllers
  - id: benchmark-surface
    resource: ../../../benches/src/surfaces/benchmark/benchmark-surface.tsx
    title: Authored workload and technique surface dispatcher
  - id: comparison-workload-viewport
    resource: ../../../benches/src/surfaces/benchmark/comparison-workload-viewport.tsx
    title: Retained comparison workload React viewport
  - id: raster-conformance-session
    resource: ../../../benches/src/benchmark/targets/conformance/raster/contracts.ts
    title: Low-level raster conformance session contract
  - id: mtsdf-conformance-capture
    resource: ../../../benches/src/benchmark/targets/conformance/raster/mtsdf-capture.ts
    title: Target-owned finite MTSDF capture lifecycle
  - id: slug-conformance-capture
    resource: ../../../benches/src/benchmark/targets/conformance/raster/slug-capture.ts
    title: Target-owned finite Slug capture lifecycle and role proofs
  - id: comparison-workload
    resource: ../../../benches/src/surfaces/benchmark/scenes/comparison-workload.ts
    title: Retained multi-technique workload scene
  - id: comparison-measurement-preview
    resource: ../../../benches/src/benchmark/probes/comparison-workload-preview.ts
    title: Isolated-canvas adapter for Slug performance measurements
  - id: tsl-conformance-target
    resource: ../../../benches/src/benchmark/targets/conformance/tsl-baseline.ts
    title: Deterministic TSL renderer conformance target
  - id: live-text-update-probe
    resource: ../../../benches/scripts/run-live-update-latency-probe.mts
    title: Input-to-visible-frame latency and glyph-transition probe
  - id: presentation-framerate-sweep
    resource: ../../../benches/vitexec/presentation-framerate-sweep.probe.ts
    title: Complete Presentation workload performance sweep
  - id: workflow-runner
    resource: ../../../benches/scripts/workflows.mts
    title: Specialized workflow runner
  - id: workflow-arguments
    resource: ../../../benches/scripts/workflow-arguments.mts
    title: Specialized workflow runner argument ordering
  - id: workflow-output
    resource: ../../../benches/scripts/workflow-output.mts
    title: Vitexec failure-output classifier
  - id: ktx-runtime-size-workflow
    resource: ../../../benches/scripts/measure-ktx-runtime-size.mts
    title: Reproducible baseline-to-candidate KTX runtime bundle comparison
  - id: ktx-runtime-performance-workflow
    resource: ../../../packages/glyph/scripts/benchmark-ktx-runtime.mts
    title: Reproducible KTX validation CPU and allocation comparison
  - id: labs-config
    resource: ../../../benches/labs.config.ts
    title: Packaged public API benchmark configuration
  - id: labs-package-suite
    resource: ../../../benches/labs/package
    title: Packaged public API benchmark suites
  - id: labs-package-workflow
    resource: ../../../benches/scripts/run-package-labs.mts
    title: Installed package artifact benchmark workflow
  - id: labs-sparse-assignment
    resource: ../../../benches/labs/package/sparse-assignment.bench.ts
    title: Large retained paragraph full-assignment workloads
  - id: labs-internal-config
    resource: ../../../benches/labs-internal/labs.config.ts
    title: Workspace-only Labs benchmark configuration
  - id: labs-internal-suite
    resource: ../../../benches/labs-internal
    title: Workspace-only engine, kernel, and generator benchmark suites
  - id: labs-internal-workflow
    resource: ../../../benches/scripts/run-internal-labs.mts
    title: Workspace-only Labs benchmark workflow
  - id: labs-summary
    resource: ../../../benches/scripts/support/labs-summary.mts
    title: Labs comparison Markdown job summary
  - id: labs-result-validator
    resource: ../../../benches/scripts/support/labs-result.mts
    title: Saved Labs result failure validator
  - id: width-layout-inspection
    resource: ../../../benches/labs/package/layout.bench.ts
    title: Exact measurement and owned-inspection layout workloads
  - id: cold-label-borrow
    resource: ../../../benches/labs/package/cold.bench.ts
    title: Cold mount and first borrowed-glyph Labs workloads
  - id: cpu-profile-summary
    resource: ../../../benches/scripts/summarize-cpu-profile.mts
    title: Saved V8 CPU attribution workflow
  - id: raster-technique-compare-probe
    resource: ../../../benches/vitexec/raster-technique-compare.probe.ts
    title: Realtime comparison product probe
  - id: raster-technique-compare-workflow
    resource: ../../../benches/scripts/run-raster-technique-compare.mts
    title: Headless MSDF and Slug sampling workflow
generated:
  by: openai-codex/gpt-6
  at: '2026-10-19T16:37:00Z'
---

# Package reference: `@pmndrs/glyph-benchmarks`

The core size fixture uses named root imports so it continues to measure core functionality independently of the
separately measured raster formats now exported from the same entry. Integration helper fixtures import `/core`.

The benchmark workspace is rooted at `benches/`, alongside `apps/` and `packages/`. The root `dev`, `build`,
`test`, `check`, and `scripts` commands include it explicitly. Fixtures and assets throughout the repository use
Git LFS, including historical versions; run `git lfs pull` before building or validating a fresh checkout.
CI downloads LFS objects during checkout. Fixture generators and validators continue to use the hydrated files
at their normal paths, and package digests are computed from those file contents.

The Vite and TypeScript configurations opt into the workspace packages' custom `source` export condition. Development,
build, and typecheck therefore consume current TypeScript sources without requiring a package rebuild; release-oriented
Node workflows continue to exercise built package exports.

`benchmark:dev-built` serves the benchmark app without rebuilding runtime artifacts. Its optional `PORT`, `HOST`,
and `PORTLESS_URL` detection supports local orchestration; these variables and Portless are not contributor prerequisites.
Presentation probes can pin `PRESENTATION_SHAPER_ARTIFACT` to an existing Wasm file while reusing `PRESENTATION_BASE_URL`.
Use JavaScript sources matching that artifact's ABI. The probe replaces fetched shaper bytes, reports SHA-256 and fails
if the artifact was not requested; URL-module imports remain untouched. When a screenshot directory is supplied,
failed probes also capture the page and print recent browser errors without replacing the original failure.

The optional `--wasm` profile override must contain function names and exactly match the installed artifact's ordered non-custom Wasm sections. Authentication happens before executing the profile, and its manifest records both Wasm hashes, the executable-section digest and function-index names. Produce a verified override with `glyph:shaper-profile-artifact --artifact <frozen.tgz>`; this workflow shares production optimization settings and writes only diagnostic artifacts. Once executable equivalence is established, the final function-index map can also annotate an existing numeric CPU profile without rerunning the workload.

The existing cold 100-label mount-and-borrow workload has the unique `@cold-borrow` tag. Select it with
`benchmark:labs-package --profile-tag @cold-borrow --cpu-profile-output <directory>` plus the frozen candidate and
output arguments. This profiles the actual cold callback, including mount, first reads and disposal; it is not a
steady-state edit or comparative timing run. The tag changes discovery only.
The `@width-inspection-publication` tag similarly selects the existing width-set, `glyphs()`, scene-publication
callback. Keep this distinct from the `width-reflow` diagnostic callback, which reads `measure()` instead.

`benchmark:shaper-live-memory` authenticates a `glyph:shaper-memory-artifact` manifest and either an installed package
or a frozen archive in a temporary consumer. The diagnostic feature wraps the same Talc allocator; feature-off bytes
must match the shipping shaper. Dense, sparse, count-changing and independent-copy phases report successful allocator
calls, requested live/peak bytes and Wasm pages separately, with semantic checks and input hashes before and after.
These are memory observations, not timings. They exclude physical fragmentation, transient internal realloc peaks,
JavaScript, GPU storage and separate font-decoder instances; the diagnostic feature is absent from normal builds. The artifact builder accepts an explicit `--one-caller-inline-max-function-size 0|default`, matching the named-profile builder: `0` remains the current default, while `default` omits that optimizer flag for historical archives. Both control and diagnostic use the selected policy, the manifest records it, and full feature-off byte equality remains mandatory.

`benchmark:bitmap-native-replay-capture` authenticates the frozen28fd installed package's actual1,024-label Bitmap
fixture without timing. It temporarily observes existing Wasm exports, copying registration bytes, root lifecycle,
requests and results into a fresh explicit output directory. It captures initial publication plus forward/reverse
setters and scene publication, checks successful committed fixture state, hashes the unchanged installed JS/Wasm
and observer/native sources, and invokes an explicit ignored native crate test. The replay uses the existing Rust
font/Codec/frame parsers, initializes the same engine scratch, reserves the native batch arena and compares every
encoded query/publication result exactly. F32 bits, identities, revisions and generations are not normalized.
One-root/one-entry batches are enforced; direct ordered engine-entry replay excludes native batch descriptor
processing and allocator attribution. This is neither a Three private host-buffer witness nor a timing/GC result.
The [authentication record](../log/2026-10-20-bitmap-native-replay-authentication.md) owns attempts, reviews and exact
source scope. Later work counters require the reviewed authentication boundary; a future product change requires
its own output and same-machine performance gates, not reuse of this fixed-source result as acceptance.

`benchmark:bitmap-native-work-replay` verifies the immutable full05 trace and all blob hashes without recapture or installation, then runs the same ignored native test with cfg(test) owner counters. Per-event reset/snapshot produces six preparation/publication totals while excluding interleaved setup; existing Codec histograms merge by record-count key. Source pre/post hashes, encoded byte equality and plan PATCH_WRITE totals gate the report. The [work ledger record](../log/2026-10-20-bitmap-native-work-ledger.md) describes independent review corrections and exclusions. Native scalar counts are not timings or actual Wasm SIMD frequency.

The existing edit-sized publication profiler also has a fixed `--phase-observer old-new-1024` mode for one source-matched main/published/HELD comparison. It preserves original archive shipping Wasm, authenticates three installed critical members and eight loaded source/asset inputs before/after, records separate10warmup/80timed wall-phase pairs with residual/bookkeeping disclosure, and verifies final committed topology outside timing. Ordinary named-Wasm profiling remains unchanged outside this mode. The [phase comparison log](../log/2026-10-20-held-old-new-phase-comparison.md) owns exact captures and limitations; sequential profiled phases and algebraic residuals do not establish seven-family parity.

The prepared-operation Labs matrix uses one changed first label among1/100/1000 retained labels. Setter-only,
set+measure and set+measure+scene-publication are separate complete operations; same-value assignments and two writes
before one publication expose eager preparation costs. Setter-only targets remain unqueried during timing. Cold-root
measurement oracles and unchanged-sibling assertions run outside timing. The cold oracle uses the same initial
published text and read-demand state, distinguishing cached rendered ink bounds from pending reads. Labs passes its
first untimed result to the generator. `benchmark:prepared-operations-check --package-root <installed Glyph root>`
drives that same generator for two and three invocations without timing; main, candidate andpublished0.1.0 each pass30
cases. Plain `measure()` may omit ink bounds even after a no-op publication; every present box is checked against
the published cold oracle, and all remaining paragraph/line fields are checked exactly.
Independent split also covers1/100/1000.

`benchmark:cpu-profile-summary --profile <capture> --output <report.md>` reports self and inclusive sampled time
from saved Node/Chrome captures. Frames retain URL, name and raw V8 location; recursive occurrences count once per
sampled stack. Different inclusive rows overlap and are not elapsed latency or FPS. Optional `--manifest` verifies
named shaper bytes and their function map; numeric names resolve only for the explicitly associated `--wasm-url`.
Optional `--artifact <tgz>` requires its SHA-256 to match the manifest, then reads that archive's source maps without
executing package code. Only installed `/node_modules/@pmndrs/glyph/dist/` URLs receive mapped source file/line/column;
raw function names and coordinates stay intact, and unrelated dist paths and unmapped/Wasm frames are preserved.
The benchmark dev dependency is the already-pinned trace-mapping library; runtime dependencies are unchanged.
Enclosing TypeScript member labels are omitted because the pinned compiler exposes no public standalone parser.
Browser module association still needs separate capture provenance; a name map alone does not identify a module.

Saved-profile summaries also recompute exclusive stage buckets from the raw samples. Browser HTTPS
URLs ending in a `.wasm` pathname are Wasm; query strings and `.wasm.js` names do not establish that
origin. Workspace `/packages/glyph/src/` and `/packages/glyph/dist/` paths identify Glyph JavaScript
without a checkout-specific prefix. Eight focused tests and static checks pass; corrected summaries
for eight saved Fjord profiles preserve all hotspot tables byte-for-byte. No profile was recaptured. Module origin takes precedence
over function spelling: Binaryen and exported Wasm frames remain Wasm, authenticated numeric function names are
classified after name resolution, Glyph JavaScript is separate from benchmark harness and external JavaScript, and
Node/inspector frames are host runtime. `js-to-wasm` bridge samples remain a separate unattributed category; they do
not claim work for a module whose executable sections were not authenticated. For the frozen `c42e70a6` bulk-write
capture (1,000 labels, 20 iterations, 5 warmups), preparation sampled 411,667 µs: 153,377 other Wasm, 70,288 shaping,
139,001 Glyph JavaScript, 4,542 allocation, and 44,459 host runtime. Publication sampled 505,375 µs: 164,582 other
Wasm, 64,960 shaping, 27,208 gather, 8,999 render-plan, 9,084 allocation, 176,335 Glyph JavaScript, 3,000 external
JavaScript, 1,541 benchmark harness, and 49,666 host runtime. Host runtime includes `node:inspector`'s `post` frame
(35,333 µs preparation; 37,459 µs publication), so it is profiling overhead rather than package program cost. The
publication profile's `wasm://wasm/00aa4bda` appears only as an inclusive JavaScript-to-Wasm transition and has no
self samples; it remains unauthenticated and unattributed. Corrected saved summaries are under
`.cache/retained-prepare-publish-wave1/planner-tail-prefix-profile-{preparation,publication}/cpu-summary-classified.md`.

`benchmark:edit-sized-publication-profile` also supports a `--case bulk-write` diagnostic with `--reads none|measure` and
`--publication-path engine|scene`. The defaults preserve the existing measure-read and engine-publication
workload; the no-read scene route isolates 1,024 setters from later scene publication, with correctness reads
counted after profiling. Its 2026-10-13 candidate and pinned-main captures are diagnostic, not paired Labs
evidence. Fixture setup publishes once before timing: the candidate leaves summaries unrequested, while the
main artifact materializes measurements for newly pending labels during that initial publication. This means
the timed setter loops begin from different measurement-cache states. A follow-up candidate capture uses a
named shaper whose executable digest matches the packaged Wasm, separating shaping, gather, and render-plan
samples; its profiler summary keeps the unrelated Wasm bridge unattributed. Exact source attribution, operation counts,
sampled stage totals, and the 20-sample p99 limitation are recorded in
`.cache/retained-prepare-publish-wave1/planner-demand-no-read-attribution.md`.

## Approved performance lanes

| Lane                  | Runner                         | Owns                                                                                            | Selection                                                                                                                   |
| --------------------- | ------------------------------ | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| CPU comparison        | `@pmndrs/labs`                 | Deterministic in-process Node work, including public package, retained engine, and Wasm kernels | Bench files plus shared `@smoke`, `@layout`, `@measure`, `@glyphs`, `@publication`, `@batch`, `@kernel`, and `@stress` tags |
| Browser observation   | Vitexec or Playwright Chromium | Browser V8, DOM, RAF/frame pacing, WebGPU/WebGL2, GPU timestamps, and input-to-visible latency  | The maintained browser workload and probe selectors                                                                         |
| Native/Worker profile | Dedicated profilers            | External-process builds, native-versus-Wasm phases, Worker startup, peak memory, and long bakes | Explicit profile case flags; never part of the default pull-request timing run                                              |

Correctness, deterministic artifact authentication, and conformance are gates, not performance lanes. They remain under
their focused checks because a byte or pixel mismatch is an exact fact rather than a timing distribution. Package size
is neither: it is pull-request review evidence from the size comparison and never fails a change. The CPU migration retires hand-rolled Node timers only after their Labs replacement has produced a
valid record; browser and native/Worker workflows are not renamed into Labs benchmarks they cannot faithfully become.

Borrowed-inspection benchmarks call `Text.readGlyphs()`. The shared package fixture aliases an older canary's
`withGlyphs` method to `readGlyphs` once before timing; the published package keeps no compatibility alias.

Package performance is measured from installable artifacts rather than workspace source. The `check` job builds
`@pmndrs/glyph` once, creates one package tarball with `pnpm pack`, and retains that tarball for the separate non-blocking
performance job. `benchmark:labs-package` installs the candidate tarball and an exact version resolved from the current
npm canary into isolated temporary consumers, then runs both through `@pmndrs/labs`. It never rebuilds either artifact.
Those consumers install the optional Three and TypeGPU peers exercised by the package workloads instead of relying on
the benchmark workspace's dependency graph.
The retained report includes native Labs JSON, comparison output, exact package manifests and lockfiles, and the candidate
tarball SHA-256. Saved candidate reuse checks artifact identity, environment and unchanged timing inputs. The two
standalone inspector entry points are excluded from harness drift detection: Labs discovers `*.bench.ts`, and these
inspectors are not benchmark dependencies. Changed benchmarks, shared fixtures, configuration and lockfiles still
reject reuse; unknown profiling modules do too.

New saved reports fingerprint actual benchmark inputs, including dirty tracked files, untracked helpers, hydrated
fixtures and tracked deletions. The digest is checked again after timing and on saved-candidate reuse. Legacy reports
retain the commit-based guard. Framework workloads support installed versions without the retired private span helper
through the existing authored-span fallback; the obsolete candidate-only assertion is removed. `benchmark:static-check`
runs the shared benchmark static gates without building or timing, with optional `--format`.

`benchmark:labs-package -- --sampling single-call` applies one explicit sampling policy to every workload and arm
through the pinned Labs 0.9.0 pnpm patch. The default remains adaptive. Fixed runs save one call per sample and replay
that policy across fresh blocks; every successful row must record `stats.plan.batch=false` and the requested finite
block medians. Manifests and saved-result reuse bind the policy and dependency-patch content as well as the existing
artifact, environment and harness identity. Old adaptive data cannot be relabelled as fixed data. The named
`benchmark:labs-sampling-protocol-check` proves config/CLI/worker forwarding with eight isolated blocks and deterministic
controls; its clock values are protocol evidence, not product performance. Labs' legacy 5% display labels do not set
an admission floor: retain the full confidence intervals, p-values and shifts, including changes labelled neutral.
For a comparison with explicit untimed warmup, add `--warmup fixed-20` to every `--sampling single-call` arm. Each fresh block performs 21 untimed callbacks in total: the initial result capture plus 20 additional calls, independent of callback duration. The iterator path includes its existing handoff in that total. The manifest, pilot plan and every block record the policy/count, and saved-result reuse rejects policy mismatches. Omitted warmup policy retains the historical conditional behavior; old reports are never relabelled. The protocol check verifies actual invocation counts and first-result/stateful behavior without using its timings as product evidence.

Fixed full-suite baselines default to complete identity coverage. The explicit
`--baseline-availability published-no-outlines` declaration accepts only the two documented outline identities absent
from published 0.1.0; it does not weaken main/E2 coverage or change candidate sampling. The declaration is recorded in
the arm manifest. Fixed-policy saved reuse always requires a matching harness digest, including actual patch bytes.

The runner also renders the comparison as Markdown (`summary.md` under the output directory, appended to
`$GITHUB_STEP_SUMMARY` when set): counts; a forest plot in a `diff` block, with each bench's Δ p50 inside its 95%
confidence interval against a zero line, plus p and Labs' baseline and candidate distribution sparklines (GitHub
colours slower `-` rows red and faster `+` rows green, while neutral rows stay plain; the axis caps at ±50% and draws an
arrow past it); a slower-first table of non-neutral benches with full names and absolute time changes; and the neutral and skipped rows folded
in `<details>`. It is parsed from the `labs compare` text, with names restored from the candidate result, and a
failure to write it only warns. On a pull request, CI also keeps
one PR comment current with the same Markdown, found by its `<!-- glyph-labs-report -->` marker, like the size and docs
reports. Fork pull requests get a read-only token, so for them the comment step may fail and the job summary carries
the report.

The same comparable rows now also produce old/new medians across workload p50s, cumulative counts below 1/2/3 ms,
and the five largest candidate workload timings, including statistically neutral outliers. Excluded timing modes,
clock-confounded skipped rows and new-only cases do not enter this distribution. Each workload counts once; this is
neither a frame-time estimate nor an application-weighted performance score, and unrelated workload times are not summed.
Absolute differences use the rounded p50 values printed by Labs. The release-comparison gate covers mixed units,
zero/unsupported values, exclusion accounting, neutral outliers and median/threshold behavior.

The default package suite is a common-use smoke comparison: cached `measure()`, measurement and publication after a text
change, exact-width reflow, paint-only style publication, and font-size relayout. It deliberately excludes per-glyph
inspection and high-scale stress work. Four fresh-process blocks are the smallest Labs comparison that can reach the
configured five-percent significance threshold, keeping the pull-request signal concise. A pull request runs `smoke`
unless it carries one `benchmark:<suite>` label. `benchmark:full` overrides focused labels; otherwise multiple focused
benchmark labels are rejected as ambiguous. A push to `main` runs `full` on the candidate alone: the canary release
published for that same push would otherwise be installed as its own baseline. Manual dispatch exposes the same suite
choice and compares with the canary. Available focused suites are `layout`, `measure`, `glyphs`, `publication`, `spans`,
`batch`, `style`, `reflow`, `stress`, `cold`, `edit`, `assignment`, `edit-sized`, `multi-owner`, `bulk-1024-profile`,
`frontier` (a small cross-section of batch, stress and prepared-operation rows), `prepare-spans`, and the standalone
`adapters`; `spans` isolates the 1,000-label trailing-span mutation, while
`edit` types one character into a long Inter or Fredoka paragraph and measures it or publishes a frame.
The `assignment` suite isolates one 18,432-unit paragraph with 8,192 alternating paint spans. The same declaration helper now runs both Inter and authenticated DotGothic16 fonts; the six original names remain unchanged and six monospaced rows are added. Font loading and scene input generation remain outside timed full assignments. The mono fixture declares both authenticated strikes16/32; partial16-only configuration does not match its baked raster key. It compares unchanged,
scattered-character, and broad-character full assignments in paired setter-plus-immediate-measurement and
setter-plus-scene-publication cases. Both include public `Text.set()` normalization, request encoding and synchronous
Rust preparation. Authored inputs keep scene generation outside timing; untimed checks verify text and positive glyph
count for preparation, and rendered glyph semantics plus draw glyph count for publication.
These checks are benchmark sanity checks, while independent warm-versus-cold integration tests own correctness evidence.
Two additional `@material-lease` scattered-assignment cases reuse that same executor with one explicit Three material
shared by all8,192spans. They isolate repeated binding ownership in setter/measurement and setter/publication boundaries.
Desired values are authored outside timing; both cases compare final observable output against independently mounted
cold paragraphs. The original12case names and inputs remain unchanged. Four-block7f→df5 comparison reports2faster/
12neutral/0skipped, with no correctness mismatches; candidate18.5%clock drift and9.3%between-run difference are visible
in the retained report. New shared-material rows improve by7.88ms preparation and6.65ms publication; this does not
establish release-wide parity or frame rate.
`full` does not run browser observations, native/Worker profiles, or correctness and release gates.

The standalone `adapters` suite (`benchmark:adapters`, or `--suite adapters`) times the React, Vue and TypeGPU adapters
through their public entries from the installed artifact. `full` names every bench file except those carrying the
`@adapters` tag, so main-branch runs and the 220-identity full coverage check are unchanged. For this suite the runner
adds React Three Fiber and `@react-three/test-renderer` 10.0.0-alpha.6, Vue 3.5.46, Tres 5.12.0 and happy-dom 21.0.4 to
each consumer (the versions `benches` pins; a workflow test holds them equal), and installs the same artifact a second
time beside Fiber 9.7.0 and test renderer 9.1.1, the declared Fiber 9 minimum, passed as
`GLYPH_LABS_FIBER_V9_PACKAGE_ROOT`. Every consumer receives a one-line `labs-consumer-import.mjs`, so a bench imports
`@pmndrs/glyph/react`, `vue` and the peers with Node's ESM conditions and the package `exports` map, as an application
would; no adapter row reads `dist/` paths. Both lockfiles are preserved in the report.

Four adapters run the same rows: React under Fiber 10.0.0-alpha.6 and under 9.7.0 (React 19.2.8 for both, through the
test renderer with `frameloop: 'never'` and memoized label components, as Vue's are), Vue through a real `TresCanvas` in happy-dom with a stub renderer, and TypeGPU
through `defineTypeGpuConfig` on the publication suite's recording root. Labs runs in Node, so no row touches a WebGPU
device: TypeGPU rows measure CPU adapter and publication work, and React and Vue rows publish each commit with one
explicit Three frame (`updateMatrixWorld` plus the scene render hooks) instead of a real renderer. The test renderer's
mock calls `scene.onBeforeRender` without `onAfterRender`, so its frame loop is never advanced. Rows: mount 100 labels
with a freshly loaded font (tagged `@adapters-cold`; Wasm initialization is a process singleton and stays outside
timing), edit one label's text among 100, change one label's font size among 100, reflow one paragraph by width,
mount and unmount 10 labels beside 100, edit one label's text among 1,000, and either re-render 1,000 formatted labels
with equal fresh props (React and Vue) or move 1,000 labels by position only (TypeGPU). Each steady row renders both
states in setup, requires them to differ in glyph count, height or line count, requires every timed call to advance
the changed label's committed revision (or the TypeGPU publication count), and compares the final scene with the
recorded expectation. Cold and churn rows check every call's mounted-text count and drawn glyphs. The re-render row
checks that all 1,000 label components rendered on every call and that the candidate republished nothing; the
position row requires 1,000 position writes per call and, for the candidate, no publication. Only APIs present in
0.1.0, main and the 0.2.0 candidate are used (`split`, `onError`, `onLayout` and canvas `gl`/`renderer` props are not
exercised), so no version shim is needed. A missing consumer variable fails the row instead of skipping it.

The `publication` suite includes 1,000 retained labels receiving equivalent style, layout, and constraint snapshots.
It uses the installed package's Three instance through the shared fixture, warms the update before timing, and checks
glyph identities/positions and realized draw counts afterward. It also measures position-only updates of 1,000 TypeGPU
labels through a recording host: CPU adapter and publication work, not GPU execution. Artifact role is passed to the
workloads so older canaries may publish while the candidate must keep semantic publication idle. One framework-shaped
workload remains here: equivalent formatted flow updates at the shared Three normalization boundary, guarded by warm
setup and untimed glyph checks. The rows that imported `dist/vue/internal/*` and `dist/formatted-text.js` (Vue
snapshot reuse and framework span binding) are retired; the `adapters` suite times those paths through public entries.
The trailing-span oracle inspects the realized scene after timing, including text and glyph counts, borrowed positions,
draw topology, and the selected red or blue Bitmap paint lane. `benchmark:publication-profile` runs that same installed-
artifact workload with separate set/stage and commit timings plus V8 CPU and sampled-heap profiles.
The `layout` suite also compares single-paragraph, 1,000-paragraph and order-only request-arena encoding from installed
artifacts, with full encoded-byte equality checked after timing; it measures wire preparation, not engine layout.
Two `reflow` controls encode the same 22,000 UTF-16-unit payload into Wasm and ordinary-array destinations. The
shared request writer and an independent Node UTF-16LE payload oracle distinguish destination costs from layout work;
setup and full-byte assertions remain outside timing. Older packages allocate and copy through their existing writer.

Each suite holds workloads that time alike. Labs decides per run whether to batch iterations or time single calls from
the cost of the first calls, so a workload whose first call is first-time work can be timed differently on each side
of a comparison, and the delta then measures the timing mode rather than the package. Steady workloads therefore
perform their operation once during setup, and every workload whose timed call pays a first-time cost on freshly
mounted state lives in the `cold` suite. The comparison still reports any workload timed in different modes on the two
sides as not comparable instead of printing its delta. A candidate must pass every benchmark check; a baseline may
fail checks that guard behavior it predates, and those workloads are reported as not comparable rather than aborting
the comparison. Both lists are recorded in the retained manifest.

Status: ✅ Milestone 10 renderer-neutral extensibility and retained Presentation are complete

The application now also contains focused target-v1 browser proofs for Bitmap, MTSDF, Slug, and Worker preparation while
the full Presentation remains on the explicit merged-v0 harness subpath. Each raster proof renders through the maintained
Three adapter on native WebGPU and forced WebGL2, mutates the retained text, and asserts draw plus storage identity rather
than treating first pixels as sufficient evidence. Each raster proof also reports the retained `Text.gpuBytes` and fails
when a visibly populated draw claims no GPU residency, so the accessor is proven against live engine resources rather than
a unit fixture. The Worker proof distinguishes call-time snapshots, later desired state, supersession, abort, progress,
and one reusable module Worker.

The MTSDF proof also reads signed distances and screen-space range from a two-layer constant atlas at two scales,
including a rotated quad. Independent numeric expectations distinguish RGB median from alpha and reject clamped
coverage or a constant atlas range. The real Inter material reconstructs the canonical fill with exact pixel equality,
then uses true distance for a glow that lights pixels beyond the original coverage. Caller-material comparisons start
from the untrimmed default graph and are exact; the default material's trimmed quads are held to the untrimmed fill
within the rasterizer's vertex placement error, which the proof measures (`src/renderer/raster-vertex-grid.ts`).
These cases run through
`benchmark:v1-bitmap` on WebGPU and WebGL2, with `--typegpu` selecting the experimental shader bridge.

`benchmark:material-position` is a browser conformance proof for custom Three material coordinates. It draws a
center-anchored Slug paragraph under a translated, rotated, nonuniformly scaled ancestor with stable TSL and TypeGPU
shaders, on asserted WebGPU and WebGL2 backends, in direct and indexed transform modes. Its `composed` case reads the
paragraph and draw-local positions in the fragment stage, with and without a vertex displacement; its
`fragment-gradient` case maps a paragraph-space (u, v) gradient whose only position reads are fragment reads. The colour
target is compared with an independent `glyphs().inkBounds` and inverse-world-transform oracle. Page and console errors
fail the run, and `--case=<name>` selects one case. It measures coordinate correctness, not performance.

`benchmark:frustum-culling` holds automatic Three frustum culling to unculled draws pixel for pixel on WebGPU and
WebGL2 in indexed and direct transform modes (Bitmap, MSDF effects and Slug). It covers view edges, shear, grazing
perspective, edits, removal, split glyphs and a second pass; draw bounds retained across same-count and
length-changing edits, mounts, removals, reorders and opt-outs, each with a stale-bound negative control; caller
materials culled by their declared padding, with an undersized-padding negative control; `frustumCulled: false`
materials; and Three's `frustumCulled = false` on `Text`, `TextGroup` and `Glyphs`. An R3F lifecycle lane steps frames
through Fiber's own scheduler and shares the pixel oracle module (benchmark lint forbids the
`@react-three/fiber/webgpu` and `/legacy` entries). `--cost` instead times publication and frames for culling on,
unculled and opted out per `TextGroup` and per material over many mostly off-screen labels and one large text,
interleaved over rounds, with every lane required to be pixel-identical.

`benchmark:three-storage-lifetime` probes Three storage retirement on one persistent renderer against an exact Three
version (`--three-version=` 0.185.1, 0.186.1 or the default 0.187.0) in `single`, `multi`,
`renderer-disposed-first`, `compile` and `sibling` scenarios with pixel readback; `--glyph-tgz` with `--expect-leak`
or `--expect-sibling-failure` turns a packed pre-fix archive into the negative control.

`benchmark:headline-bidi-edit` (`headline/bidi-edit.ts`) times the mixed-bidi editing headline, 15,000 units of
Latin and Arabic in Amiri Bitmap 16 (type at the end, insert, delete and paste in the middle), as complete
GPU-completed frames, building isolated consumers of a baseline and a candidate archive and alternating them over
`--rounds` (default 3).

The Vite dependency scan reads only top-level `*.html` entries (`optimizeDeps.entries`), so a stray nested tree cannot
pre-bundle a second copy of Glyph or Three.

`benchmark:text-shadow` is a browser conformance proof that Three text with `castShadow` casts its ink and with
`receiveShadow` is shaded. A text stands in front of a lit wall parallel to it under an orthographic camera at one
unit per pixel. Under the directional light, at 45 degrees, the shadow of the ink is the ink moved down by the wall's
distance; under a spot or point light it is the ink scaled about the light. The expected shape is the text's own
coverage, read from a frame without the wall, never a stored reference: the darkened wall pixels must overlap it by
at least 0.85 (intersection over union under the directional light; the share of both shapes' pixels within one
pixel of the other under a scaled one) and fill at most 0.75 of the ink's box, every wall pixel must be lit before
the flag is set, none may be dark after it is cleared, and setting it again must darken the same pixels. A second
text that never casts stands beside the caster. Every frame's draw calls are compared with the scene's visible
meshes: the shadow passes must draw each casting mesh once per light face whose frustum meets it. It runs Bitmap,
MSDF and Slug with the TSL and TypeGPU shaders on asserted WebGPU and WebGL2 backends:

- the flag on a `Text` in direct and indexed transform modes, and a caller material with no shadow mask that
  displaces every vertex;
- style opacity 0.6 and 0.5, which must darken exactly the pixels the opaque text darkens, and 0.49, which must
  darken none;
- a caller material that draws the technique's opacity scaled by a uniform: the ink at 1, nothing at 0.1;
- MSDF only: a transparent fill inside an opaque outline, whose shadow is the ring, and a 2D drop shadow, which must
  not cast;
- an underline, which is a draw of its own and casts with its text;
- the text turned to show the light its back, a spot light, a point light and a variance shadow map;
- a lit caller material on a text under another object's shadow, in direct and indexed transform modes: the
  shadowed ink goes dark only while the text has `receiveShadow`, and the ink outside the shadow never does;
- five texts in a row that share one draw, of which every other one casts, then one alone, then every other one
  again: the row stays one draw mesh in every frame, the shadow passes draw it once, the frame's draw calls return
  when nothing casts, and no wall pixel goes dark in the column of a text that does not cast, which stands between
  two that do;
- the same row over two raster formats in alternation: two draw meshes throughout, both in the shadow pass while
  each holds a caster and only one while a single text casts.

The negative control is a material whose `maskShadowNode` keeps every fragment, which is what a shadow pass draws
without glyph coverage; the same judgement must reject it. Each frame is rendered from Three's animation loop,
because Three redraws a shadow map once per camera per frame of that loop. Page errors, console errors and console
warnings fail the run; `--technique`, `--backend`, `--shaders` and `--case` select a subset and
`--output=<directory>` saves the frames.

The public paragraph-contract target now passes its complete exact matrix through the retained Rust path: two bidi
layouts, nine line-policy layouts, twelve CJK layouts, and one UIKit-shaped measurement/layout seam. The UIKit fixture
models the frame ABI's f32 style input rather than the deleted TypeScript engine's JavaScript-double input. Its final-line
baseline and centered glyph row are derived independently from the f32 line box followed by f64 accumulation and one final
f32 publication; the exact full-layout hash remains a deterministic byte contract rather than a tolerance assertion.

A fifth proof covers material customization over the canonical Bitmap command-buffer path. It renders one paragraph with
the default Bitmap material, then renders the same Rust-produced draw with a `defineTextMaterial` factory that starts from
`createDefaultMaterial()` and changes only its final colour. The verification compares the two passes on the same page
rather than against a stored golden: an identical lit-pixel set proves the custom material inherited canonical placement,
snapping, and coverage, and an empty green channel proves it still emitted its own output.

The same compose stage tests Slug `coverageAt()` with the nonlinear inverse map `q(s) = s + a*s²` on the authenticated
Inter `I` rectangle. Decoded curves and the compiled plane rectangle must match the fixture's four straight edges.
The normalized input `s = (screenCoordinate.x - 1)/190` comes from exact fragment pixel centers; `a = (1-r)/r²`,
where `r = (96.25-1)/190`, places the warped right edge at the independently chosen 96.25-pixel position. The carrier's
dilated quad has exact 1/16-pixel vertices wholly inside the target. This removes interpolated-X precision from the
rectangular pixel-area oracle. The 24 RGB samples retain a one-byte bound derived before rendering: finite-difference
linearization contributes less than .280 byte, bounded float32 propagation less than .104 byte, and linear RGBA8
quantization at most .5 byte. Chrome Canary 157 returned zero byte delta on WebGPU and WebGL2 in both Three
configurations on Apple Metal and on verified SwiftShader. `benchmark:v1-bitmap -- --compose-only` selects this
material stage; `--typegpu` selects the bridge, and `--software-gpu` requires SwiftShader identity captured from the
renderer's actual live device or WebGL context before disposal. Every `benchmark:v1-bitmap` run includes this stage,
so CI exercises it on Linux with and without `--typegpu`.
`--slug-original-footprint` changes only the derivative input to the analytic inverse of the tested map, preserving
warped band and root evaluation. It fails the nonlinear assertion with a 64-byte delta in all eight hardware/software cases, while identity
and outside-coordinate checks still pass. `benchmark:compose-check` owns its focused type, lint, and format gate.

The finite Bitmap conformance lane drives that adapter directly. `bitmap-finite-scene` builds its paragraph with `Text`
and reads the CPU reference from a compatibility view reconstructed from the compiled binding and portable payloads.
The canonical technique decodes once; no wrapper impersonates its ID and no second raster load occurs. A committed
`Text` replaces the awaited readiness promise: the paragraph is parented, `updateMatrixWorld` reconciles it, and a
preparation failure surfaces as a thrown error rather than an empty frame. The migrated lane reproduces the CPU compositor in zero mismatched bytes and returns the merged-v0
full-frame hash `a47930d3…e893` with the same 5,930 lit and 3,473 half-coverage pixels and `[68, 18, 313, 112]` ink
bounds, so the oracle changed renderer without changing what counts as correct. Both `bitmap-text-webgl2` and
`source-outline-bitmap-webgl2` consume this scene, so both moved together.

The three live technique scenes moved to target-v1 next. `techniques/{bitmap,mtsdf,slug}/persistent-scene.ts` now build a
standalone `Text` — an implicit batch of one, deliberately left off `TextGroup` so the single-paragraph adapter path stays
exercised and their `drawCount` stays directly comparable with merged v0 — from the `LoadedFont` that
`workloads/font-assets` already produced, commit it by parenting and forcing `updateMatrixWorld`, end the frame as a render
does (`endFrame`, which throws what it found), and read explicit `measure()` or `glyphs()` results instead of awaiting readiness. Flat merged-v0 properties become `style`,
`layout`, and `constraints`; the paragraph measure uses an exact width constraint and the live colour is `#ffffff`, which
resolves through the same transfer function as the numeric constant it replaces. Desired-state validation is atomic at
`Text.set()`: a rejected update leaves current desired state untouched, while renderer failures surface without restoring
stale authored inputs.

Their presentation transitions are application-owned consumers of the detached-copy API. Merged v0 exported
`captureBitmapGlyphPositions` and `createBitmapGlyphPositionTransition`, which combined identity matching and live-buffer
overrides for Bitmap only. `techniques/shared/glyph-origin-transition.ts` now reads local matrices through
`measureGlyphs()`, refreshes the source world matrix once at that explicit boundary, composes committed world matrices,
updates the source layout, calls `split()` for one independently rendered `Glyphs` branch, hides
the live source, updates the detached root once per frame, converts each interpolated world matrix through a hoisted
world inverse, and writes complete position/quaternion/scale matrices through `setMatrixAt()`. It matches
records by the package-owned `GlyphKey`, disposes the copy at settle, and restores source visibility. No benchmark keeps a
mutable glyph snapshot applied to live text, and no benchmark depends on the removed `snapshotGlyphs()` / `applyGlyphs()` /
`restoreGlyphs()` API. Bitmap keeps host-driven progress; MTSDF and Slug advance the same smoothstep on their frame clock.

Whether a reflow may interpolate at all is decided once, in `glyphOriginPolicy`, and keyed to the kind of change rather
than the technique. `GlyphKey` survives a reflow that moves glyphs and not one that reshapes them, and its cluster
component says nothing about visual order: under bidi, inserting one character reorders a whole run, so a typewriter reveal that kept matching
slid glyphs across their neighbours toward positions they never travelled through. A change to the source text — or to
the fixture, script, or features that decide which glyphs the text shapes into — therefore snaps without creating a copy
so the committed layout stays authoritative and reporting zero matches rather than a count it did not animate. Geometry
and style changes leave the shaped run and its visual order intact, so font size, layout width, anchor, and device pixel
ratio still interpolate. A snapping reflow also skips `captureGlyphOrigins` entirely, so it never builds the snapshot
it would not have read. All three viewports publish `data-presentation-transitioned` beside the matched and target
counts, and the bitmap viewport's host-driven timeline runs only when the scene reports that it transitioned.

The live update itself is synchronous. `update` applies and shapes one generation in the caller's own turn, so an
ordinary text, font-size, layout-width, anchor, or device-pixel-ratio change is visible on the next frame the host
draws. The promise belongs on loading: a font fixture whose bytes must be fetched and decoded is staged through
`loadFontFixture`, which lets a fixture swap load behind text that stays on screen, and `RetainedFontFixtureController`
splits into that asynchronous `load` and a synchronous transactional `commit`. Nothing in front of `update` coalesces,
debounces, or defers, because such a queue drops shaping work during continuous animation: the framerate stays pinned
while the presented paragraph lags the state the surface is already rendering from, which is how an expensive reshape
stays invisible until someone watches a workload. `probe:live-update-latency` measures that directly from the presented
canvas through stable `/three`; setting `PROBE_SHADERS=typegpu` repeats the same live-update scenarios through experimental
`/three/typegpu`, and `PROBE_BACKEND=webgl2` selects the fallback renderer. Its typewriter observation opens on the very task
that pauses a full-speed reveal, so every further distinct frame is the harness still catching up rather than new content.

The benchmark-only font asset module is the sole test-instrumentation exception to the application FontFace path. It calls
Glyph's private loader to inject the harness fetch transport, byte limits, gzip accounting, and runtime-bake timings, then
hands the resulting immutable Font to the same public Three API. No published entry point or product example exposes that
loader, and benchmark call sites import only the harness-owned `loadBenchmarkFont` operation.

Every benchmark surface now loads through the shared Glyph font graph and renders through the `/three` adapter. A scene binds the
canonical `loaded` Font and reads CPU-oracle compatibility data reconstructed from its exact registered RasterCodec.
Bitmap, MTSDF, and Slug therefore exercise the same named bindings and retained resources an external renderer sees
without publishing internal decoded Font data. A fresh matrix after the move rendered all seven workloads visibly for
Bitmap, MTSDF, and Slug on WebGPU and forced WebGL2 with one renderer per case.

The raster-format-generic comparison workload layer has moved off that harness path. `ComparisonWorkloadEntry` holds
the concrete `Text<RasterFormatMetadata>` values supplied by its scene entry, and every workload factory receives the canonical `Font` the shared Glyph graph produced,
so no comparison scene names or loads a raster module. The workload boundary exposes only the common raster-format
capabilities its consumers need; each concrete font type remains intact at the loading boundary. The shared Rust root and
renderer Codec derive each draw's raster format from the host-owned font binding.

Batching is a per-workload policy on the definition rather than a host-wide rule. Text ladder, Zoom text, Icon grid,
Off-axis / 3D, Dynamic layout, and Paint & effects mount under one shared `TextGroup`, so every paragraph in the workload
enters one root publication and shared command-buffer update; compatible Codec packets may share physical storage and one
draw. Icon grid's recycled icon and label Texts share that root across two font fixtures because both load through
the one registry-scoped runtime. Paragraph stress stays standalone: it is a single `Text` holding a large repeated-ipsum
body, already a root of one, and keeping it standalone holds both adapter paths under test. The group takes a `grow`
capacity so its retained staging and output regions settle for the workload rather than repeatedly growing.

Batching shares preparation and GPU resources, not draws. Target-v1 emits one mesh per packed glyph run and a run never
spans paragraphs, so the shared group leaves the draw topology of each paragraph exactly as it was. Measured at the
settled workload mount, every deterministic cell of the technique-by-backend matrix reports the same `drawCount` before
and after the move — Text ladder 35 for Bitmap and 19 for MTSDF and Slug, Off-axis / 3D 12 and 1, Dynamic layout 20 and
3, Paint & effects 18 and 1, Paragraph stress 1,120 and 1, Zoom text 1 throughout. Icon grid is the one workload whose
count is not comparable between runs because it auto-pans from mount, so its visible window differs by sample instant.

Publication replaced readiness. Target-v1 has no per-`Text` promise: parenting a workload under its batch root and
calling `updateMatrixWorld` shapes, lays out, and packs it synchronously, after which `layout` is readable and ending the
frame (`endFrame`) throws any failure. A rebuild therefore stages its root off-scene, publishes once, positions from the committed layouts, and only
then swaps the live scene. The retained font-fixture swap collapsed from an asynchronous two-phase rollback to
`set({ font })` plus one publication, because the replacement `LoadedFont` is already resolved when the swap begins.

The visible-pixel counts printed by `benchmark:presentation` are not a regression gate. The matrix samples live animated
scenes at whatever phase the soak happens to end on, and two runs of identical code disagree in roughly half of the 42
cells — Paragraph stress alone ranged from 25,339 to 40,708 across two untouched merged-v0 runs, because the harness
animates that workload's own font size and measure. What the matrix proves is its per-case line: all seven workloads
visible, one renderer per case, across every technique and backend. Deterministic regression evidence lives in the
headless conformance suite and its stored frame hashes.

The primary product surface is a continuously rendered live-workload browser organized by technique, backend, and workload. Finite conformance, capture, and comparison remain automated workflows and explicit target modules rather than competing human screens inside the performance application. Main exposes only Scene and Controls on compact layouts; Presentation keeps its focused scene chrome.

MSDF and Slug sampling conformance stays outside the live playground. `benchmark:raster-comparison` runs each technique's finite target through WebGPU and forced WebGL2, using the same target registry and isolated headless runner as the complete conformance suite.[^raster-technique-compare-workflow]

The external-raster target is the product gate for the private `glyphExample` extension package. It starts from the public
source-font fallback so source bytes are legitimately available, runs the package runtime baker and generic artifact
attachment, publishes a cold `Text`, then replaces its text through the warm matrix-update lifecycle. WebGPU and forced WebGL2
must retain the draw object and geometry, submit one draw, produce visible pixels, and return the same deterministic readback
hash. The focused workflow is `pnpm scripts run benchmark:external-raster`; it fails on page, console, shader, backend, pixel,
or lifecycle errors.

Conformance inspection distinguishes retained GPU capacity from submitted logical content. In particular, React paint
validation walks only `InstancedBufferGeometry.instanceCount`; unused slack records are allocation capacity, not visible
glyphs or paints.

Font delivery is an explicit benchmark axis. **Baked asset** exercises the normal sibling asset, while **Runtime bake** passes `{ source, runtimeBake }`, downloads the source font, builds the core font in the serial core-baker Worker, then builds the selected Bitmap or MSDF raster in its serial lazy Worker. The inspector distinguishes the always-loaded runtime/shaper graph from the conditional core and raster baker host, Worker, and Wasm graphs; it reports source download bytes, generated core/raster CPU bytes, bake durations, and atlas GPU memory. The runtime-fallback conformance workload renders both delivery paths through the same public pipeline and requires an exact RGBA frame match. The headless conformance suite always runs baked delivery, so `benchmark:runtime-fallback` is the lane that exercises runtime delivery: canonical Inter matched exactly for Bitmap, MTSDF, and Slug on hardware WebGPU, each reporting `1/1 exact` with zero mismatched bytes, zero changed pixels, and zero maximum error. The observed cold MSDF raster bake was roughly 114 seconds on this host and remains an observation, not a portability threshold.

The benchmark manifest exposes only `build`, `dev`, `test`, `check`, and the package-owned `size` producer. Specialized maintenance files declare their own names, requirements, write behavior, arguments, and runner; the root `pnpm scripts` command validates and indexes that metadata. The runner removes pnpm's one conventional `--` delimiter and places forwarded Vitexec options before its injected module, while ordinary Node workflows retain script-first argv order.[^workflow-arguments] Vitexec can exit zero after an injected module or page failure, so the runner forwards and inspects its captured output and rejects `[error]` or `[page error]` records; focused negative controls prove both markers while ordinary logs remain accepted.[^workflow-runner][^workflow-output] An ordinary build consumes the checked-in package-size display snapshot without rewriting it for the current host. `release:size:generate` (the package `size` command with `--write`) is the sole repository writer; the plain `size` command and `benchmark:package-size` only print, and no test enforces a size ceiling or snapshot freshness. `benchmark:presentation` runs every sequential workload through Bitmap, MTSDF, and Slug on WebGPU and forced WebGL2 using stable `/three`; `--workload`, `--technique`, and `--backend` select one maintained cell, while `--typegpu` exercises experimental `/three/typegpu`. `benchmark:demo` runs the timed sequence; `benchmark:raster-comparison` runs the four finite MSDF/Slug sampling targets; and `benchmark:presentation-performance` records frame-start deltas for 120 consecutive animation frames after a 30-frame warmup while one persistent renderer runs the ordinary demo. Its separately labeled CPU summary wraps the ordinary render-loop body over the same 120-frame count, matching stats.js rather than redefining frame time. The focused Paragraph Stress workflow uses the same sampler and unmodified workload. Startup, input latency, GPU query time, and Rust/Wasm microbenchmarks retain separate names and units. `fixture:japanese-showcase:check` authenticates the frozen Japanese subset without any HarfBuzz tool. React Doctor remains a manual review tool rather than a package or CI script; when requested, run `mise exec -- pnpm --dir benches dlx react-doctor@0.7.2 . --scope full --blocking warning --verbose --no-supply-chain --no-color`.[^presentation-framerate-sweep]

The internal Labs `engine` suite keeps measurement, positioning, and publication attribution reproducible.
`position-query` adds the positioning tail to measurement without gathering or publishing. `adopt-position-query` first
prepares that borrowed layout, then measures adoption, retained gather, plan compilation, and publication; every
active-width sample must emit a nonempty patch. `adopt-measure-query` remains the combined
positioning-plus-publication counterpart because a measurement-only speculative transaction deliberately does not
position glyphs.

`pnpm scripts run benchmark:demo` exercises the complete 60-second timed sequence through a focused control on WebGPU and forced WebGL. Off-axis / 3D and Icon Grid each receive two seconds before Paint & Effects begins at second four; the more visual Zoom Text and returning Icon Grid scenes receive longer holds than Dynamic Layout. Advanced Shaping resets to CJK and reveals one complete five-case cycle at 180 grapheme units per second. Playing case transitions begin the next script at its first grapheme; a font-changing handoff deliberately blanks the live line until that generation commits instead of showing mismatched old-script state. Zoom Text pre-shapes all 16 fixed-Inter, language-tagged words during cold scene preparation and retains one node per word; animation performs only scale, opacity, and visibility changes, so it continues its normal word cycle without an animation-time readiness boundary and cuts after three complete default-speed drops. Text Ladder receives the derived 7.2 seconds required for its default-speed vertical travel and 1024 px marquee to pass completely through the left edge before the nine-second Icon Grid return. A final 8.016-second Off-axis / 3D scene supplies the closing frame. The probe requires window-capture Space handling, exact workload defaults after preload, advancing telemetry, a retained canvas, exactly one renderer, both Icon Grid entries, the configured backend throughout, and the final Off-axis / 3D scene.

The retained MTSDF live-text registry derives its artifact admission ceiling from the largest exact uncompressed byte length in the authenticated fixture manifest. This admits the 94,640,148-byte Amiri artifact used during the Advanced Shaping cycle instead of incorrectly applying the generic 64 MiB ceiling. Exact manifest length and SHA-256 verification remain mandatory before registration; the derived ceiling does not accept changed or unauthenticated bytes.

The application mounts one live activity and one persistent renderer host for the selected backend. There is no hidden conformance activity, report screen, export screen, or capture action whose visibility transition can tear down and recreate the renderer. Automated conformance targets still borrow an explicitly created renderer in their own workflows and retain their existing deterministic capture contracts.

The Vite build runs the pinned React Compiler preset and emitted production bundles import React's compiler runtime. The benchmark application uses Koota only at its application boundary. Four coherent world traits own view, layout/workload, animation, and paint controls; a fifth owns the published telemetry snapshot. The world instance lives in a dedicated module so React Fast Refresh does not allocate a replacement world. Controls stream values directly into those traits, while scene and telemetry consumers subscribe only to the traits they use; no timer debounce or parallel React control state sits between a range input and the retained scene. Koota does not enter `@pmndrs/glyph`, shaping, layout, baking, raster packages, or their public contracts.[^runtime-world]

Main and Presentation are exclusive URL-selected root presentations. Presentation owns the scene and floating chrome directly: it does not render Main's header, workload rail, control aside, compact sheets, navigation, or hidden Conformance Activity. Each route owns one persistent render host, canvas, animation loop, GPU timer, and telemetry ring for its backend generation. Workload and technique changes activate a replacement scene while the committed scene continues rendering, then atomically swap and dispose the old scene resources; compatible font changes update retained `Text` objects in place. React Suspense owns genuinely cold asset loading, while scene selections are committed with `useTransition` after preloading so warm transitions do not replace the visible scene or reset the graphs. Runtime diagnostics and the live workload probe require one active renderer, one active canvas, and a peak concurrency of one through rapid presentation, workload, and technique changes. Main enters Presentation through one accessible expand-corners icon rather than a text label. Presentation's workload, font, and shaping-case selectors use the official shadcn Base UI `Select`; Base UI owns portal placement, outside-press dismissal, Escape handling, focus restoration, and keyboard listbox behavior, while the application renders selected human labels explicitly instead of exposing stored keys. A fixed left-edge viewport slot top-aligns one compact shadcn `ButtonGroup`, so workload-specific controls grow downward or scroll without moving the dock anchor. Each dynamic value owns a shadcn `Popover`: global GPU/GL and DPR selectors, workload sliders and toggles, Advanced Shaping selection/text/timeline panels, and MTSDF-only stroke/shadow controls. Informational descriptions and controls unavailable to the selected technique do not enter the Presentation dock. MTSDF paint starts with zero stroke and shadow disabled. One 1.5× presentation-scale boundary enlarges the top controls, telemetry, dock, and payload labels; inverse-scale viewport constraints, group-specific transform origins, and a 32 CSS px safe area keep every floating group clear of host-frame corners and on-screen without overlap at 1,280×1,280. Presentation surfaces use restrained shadcn-radius corners, plain 80%-black composition without a backdrop filter, and opaque borders. The graph rail owns one continuous background with opaque dividers instead of exposing translucent seams between child charts. Canvas render captions and navigation status remain Main-only. No visible exit action competes with the compact top-right telemetry stack, and Escape returns to Main. The comparison workloads retain framework-neutral `Text` objects behind the active presentation. Paint & Effects advances one circular per-word chromatic sequence directly on the renderer RAF through the synchronous paint-only batch path; shaping, paragraph layout, geometry, and React do not drive individual color frames. Its source span topology and update object are retained across animation frames, while `Text` retains the glyph-to-paint index plan. Animate, speed, hue, opacity, shadow, stroke, and layout-bounds controls mutate retained scene state and never enter the scene-rebuild path. Ordinary font-size and paragraph-volume changes may replace a generation because they alter glyph geometry or authored text. Resident layout-width, compatible viewport-width, font-size, font-fixture, and Dynamic Layout changes stage every affected `Text`, publish through Three.js matrix traversal, and reposition only after the complete synchronous lifecycle publication; `ready` remains a cold/error observation channel rather than warm control flow. Rapid controls pass through a latest-value serialized drain so obsolete intermediate values are never staged.[^comparison-workload] Live controls invalidate only an explicit capture, not the continuously updated typed-array telemetry, so metric labels and graphs do not disappear while a slider moves. Font selection retains the active benchmark shell and its last telemetry rather than showing an intermediate empty metric frame; comparison workloads additionally retain their canvas while the next font prepares. The live probe observes causal, monotonically increasing paint revisions, rejects layout work or batch replacement during paint updates, and proves comparison-workload font switching preserves canvas identity and never empties the CPU metric. Dynamic Layout stages all three paragraph reflows as one batch and positions the complete trio after lifecycle publication; it never recenters a mixture of old and new layouts. Neutral inspection frames remain default-on and share the same typed configuration boundary.

The maintained all-workloads live probe also owns the Presentation control smoke: it changes Icon Grid size through the retained popover, verifies outside dismissal and the human workload label, switches to Off-axis / 3D with zero missing glyphs, and checks the authored 200% layout-width ceiling. The former standalone control probe was removed so those assertions execute in the same real route sequence that already proves technique transitions and exclusive renderer ownership. Static dependency boundaries share one filesystem scanner, while exact renderer lifecycle, state restoration, and target-resolution behavior remain covered by focused executable tests rather than source-text assertions about function names or call spelling.

Every live benchmark identity resolves through one typed catalog under `benches/src/workloads/`. The catalog owns labels, descriptions, exact Main and Presentation defaults, font policy, controls and ranges, pan/zoom capability, preload policy, and surface kind; URL parsing normalizes an unknown workload inside its selected mode before font or control policy executes. Main and Presentation derive scene descriptions, amount labels, font selection, preload grouping, and pan/zoom capability from that authority rather than repeating workload-ID switches. Benchmark Ipsum and Advanced Shaping keep their authored corpus and timeline in the same workload hierarchy as Text Ladder, Zoom Text, Icon Grid, Off-axis / 3D, Dynamic Layout, Paragraph Stress, and Paint & Effects. They project their complete anchor, direction, feature, fixture, language, measure, text, alignment, glyph expectation, and timeline intent through the small `LiveTextScene` contract; the route only supplies runtime font size and selects a technique adapter. Advanced Shaping derives the font fixture from the authored case itself, preventing the displayed script and fixture from drifting. The seven retained comparison definitions own construction, layout, animation, and retained configuration hooks; no workload-specific dispatch switch remains for those phases. Icon Grid additionally owns one per-mount instance containing virtual-window epochs, pool assignment and recycling, scroll and auto-pan state, frame smoothing, refresh suspension, visibility, and metrics. The host exposes only generic cold pool resize/readiness, scene attachment, and disposal; renderer, canvas, RAF, GPU timer, font transactions, and telemetry history remain route infrastructure. Each workload mount explicitly initializes the shared scene transform, preventing Text Ladder's authored offscreen exit or Icon Grid pan from polluting the next workload. Their technique-invariant content-width, text-style, and color-cycle utilities live below `workloads/shared`; a source-boundary test rejects static or dynamic imports from any workload module back into renderer implementation files.

The root `app.tsx` owns runner detection, shell Suspense, and URL route selection. `controllers/harness-controller.tsx` owns URL revisions, asset-preload transitions, and live-scene composition; `controllers/presentation-playback.tsx` owns presentation timing and keyboard behavior. Persistent renderer provisioning lives in `surfaces/harness/persistent-layout.tsx`, the live scene in `surfaces/harness/scene.tsx`, application chrome in `components/harness-layout.tsx`, and Koota binding in `components/runtime-controls.tsx`. Render configuration, workload controls, and package/GPU inspection are separate components. The three persistent Bitmap, MTSDF, and Slug live-text viewport controllers live under `surfaces/benchmark`, keeping their host lease, synchronous update path, staged font-fixture loading, loading state, telemetry, and probe contract beside the rendered surface. Their renderer imports remain literal dynamic boundaries: type-only references use `import type`, so the production build retains separate technique chunks rather than pulling renderer implementations into the route entry. Authored scenes load fixtures through `workloads/font-assets`: one discriminated adapter selects only the requested Bitmap, MTSDF, or Slug lane through literal dynamic imports. Each lane loads through the shared Glyph font graph using the public raster format and `@pmndrs/glyph/runtime-bake` entrypoint. Authenticated baked artifacts stay as bytes instead of being republished through temporary Blob URLs; runtime delivery passes the measured core baker as the request's `runtimeBake`. The benchmark's custom fetch, progress, and runtime-bake instrumentation enters through its private font asset module; ordinary applications use `glyph.fontFace(...).load()` from the root. The adapter owns source-font URLs, gzip and SHA-256 authentication, runtime progress, and delivery metrics; renderer modules retain only live GPU lifecycle, configuration, and statistics. Direct font-baker imports and Wasm URLs remain prohibited from this workload-facing path. Conformance React composition lives under `surfaces/conformance`: both the retained comparison and finite captures can receive only the host-owned renderer, while executable low-level work lives below `benchmark/targets/conformance`, `benchmark/targets/product`, and `benchmark/targets/measurement`. The realtime MTSDF/Slug comparison, runtime-fallback capture, external raster proof, React reconciliation target, and finite Bitmap/MTSDF/Slug product lifecycles are owned by those explicit target trees rather than `renderer`. The finite product targets accept the runner's renderer and abort signal, lazily load their public `Text` scenes, render deterministic frames, and dispose only resources they own. Shared Bitmap line construction, exact CPU-reference composition, renderer-state restoration, and RGBA8 readback normalization live below `benchmark/low-level/raster`; MTSDF and Slug product scenes remain target-owned because they are executable benchmark examples. Pure CPU raster and source-outline oracles live in the same low-level tree, so renderer-adjacent finite capture code can share primitives without importing executable targets; a source-boundary regression prohibits renderer-to-target dependencies. Advanced Shaping lives in the conformance target hierarchy behind the registry's literal selected-target dynamic import. Bitmap, MTSDF, and Slug conformance dispatch now enters technique-owned target modules rather than live renderer files. MTSDF and Slug sampling plus source-outline targets implement the same warm session contract, preserving `load → capture → dispose` reuse and forwarding the borrowed renderer and abort signal unchanged; Bitmap's thin target wrapper reuses its neutral low-level finite scene. The target modules own CPU comparison, renderer-state restoration, standard visual captures, and Slug role/external-resource proofs; renderer modules retain only live persistent-scene and font/configuration infrastructure. The targets share the explicitly named `targets/shared/direct-wasm.ts` dependency adapter only after target selection. The public missing-sibling loader Worker is conformance because it proves authenticated Worker bytes and loader fallback behavior; it is not a rendering product target. Boundary tests reject workload imports back into renderer implementation, reject renderer imports of executable targets, authenticate literal selected-target imports, preserve selected-technique asset chunks, and reject direct font-baker or Wasm URL imports outside the shared adapter, preventing raw tooling from leaking into the normal Presentation module graph.

The external raster product proof renders a competing transparent cover and public `Text` under different parent Groups on
WebGPU and WebGL2. The external package's static policy and font binding run through the Rust command-buffer path; its
renderer factory receives only plan-selected buffers. Framebuffer differences prove caller-owned Group order through
actual Three.js sorting, while the baseline toggles public `Text.visible` to prove one indexed instance can disappear
without splitting the shared draw or rerunning layout. Two samples per backend reproduce the same RGBA SHA-256
`0231a1849628dbe5ceba9a0539020624dbfbbc825ff3908b10c80567a00d022d`; the workflow rejects both within-backend and
cross-backend divergence, while the exact hash remains a dated Chromium observation.

`benchmark:render-technique-lab` measures CPU-side generic and first-party Three plan realization through one public
runtime; it does not measure renderer submission. The reviewed equal-12-instance, 101-sample Chromium run measured the
external technique at 3.13 ms cold and 0.070/0.105 ms median/p95 retained, versus Bitmap at 3.71 ms cold and
0.050/0.065 ms retained. Both kept one non-empty draw and the same geometry through all updates; timing remains
observational while equal nonzero instance count, draw count, and identity invariants fail the workflow.

The external TypeGPU renderer lab uses one public configured root and a real offscreen WebGPU target. Its retained width
change must alter visible pixels while matching a cold root at the same final width exactly, preserve nonempty draws, and
leave no GPU submission on an idle publication. Submission timing is sampled only after recovery on a fresh device; an
injected rejection must not mutate the last accepted framebuffer or resource set.

Timed playback compares each frame with the latest requested location rather than the last committed scene, so an in-flight preload receives exactly one request and cannot be superseded by a duplicate transition that skips workload-default initialization. Presentation captures Space at the window capture boundary to start or stop timed playback even while a button, switch, slider, select, or combobox owns focus; matching key-up activation is suppressed, while inputs, textareas, and editable text retain ordinary space entry. Arrow navigation remains disabled on interactive controls.

Icon Grid auto-pan integrates a bounded exponential average of observed frame deltas so a delayed display frame does not become a visually abrupt catch-up jump. This affects motion only: the virtual window still traverses the complete 1,402-glyph catalog, retains its overscanned pool, and requests content reassignment after crossing a complete cell pitch. Its second timed appearance, after Text Ladder, starts at a different catalog position and reverses both axes. The orthographic camera owns scrolling, leaving retained text transforms stable instead of invalidating every world transform through a moving scene root. Recycled strings are staged together and published once; nominal one-em icon-cell alignment avoids a synchronous layout query. Icon Grid telemetry reads draw and glyph counts from realized command-buffer geometry and never calls `measure`, so observing the demo cannot trigger a second full-batch semantic query. Query-gated DevTools measures expose update, publication, and renderer-submit phases without entering customer builds by default.

Clean Chrome/WebGPU samples on the 120 Hz development display, after a server restart, reported Bitmap at roughly 116 FPS with 9.17 ms p95 and 16.59 ms p99 frame intervals, MSDF at 120 FPS with 9.23/16.65 ms p95/p99, and Slug at 120 FPS with 9.07/9.27 ms p95/p99. Median CPU submit time was 2.67/2.78/1.27 ms and median GPU time 0.85/1.05/3.74 ms for Bitmap/MSDF/Slug. These are host observations rather than CI thresholds. The core 684-paragraph, 200-cycle regression owns the sustained-retention gate that prevents the former status-7 failure and multi-gigabyte line-scratch amplification from returning.

Rapid Presentation controls compose against a requested-location revision rather than the last React commit, so a workload selection made while a technique preload is pending retains both requested changes and only the newest preload may commit. Retained Bitmap, MSDF, and Slug controls may arrive before cold scene activation; an activation gate releases them to a latest-value serialized queue, preventing animated text from starving layout completion. Bitmap's exact glyph assertion is committed with the workload instead of leaking from Benchmark Ipsum into Advanced Shaping, and zero-glyph intermediate generations are hidden from GPU submission.

Workload-local view state does not belong to the persistent renderer generation. Every workload transition installs its complete view, layout, amount, animation, and paint default snapshot; the outgoing Paragraph Stress RAF stops writing as soon as another workload is requested. The retained comparison scene atomically swaps the workload-appropriate orthographic or perspective camera with the prepared scene, resets scene pan, camera zoom, animation epochs, and virtual-grid cursors, and preserves those values only for same-workload edits. Text Ladder keeps its final 1024 px specimen visible during ordinary interactive looping; active timed playback alone enables the authored marquee exit so the scene can cut after the specimen clears the left edge. The sequential Presentation product probe operates the actual Base UI selector through all seven workloads, retains one canvas and renderer, rejects browser warnings, validates applied defaults and camera projection, and samples canvas identity, dimensions, renderer count, glyphs, and draws throughout each complete workload interval. After each capture-free interval, one headless DPR-2 framebuffer crop proves visible foreground pixels so nonzero telemetry cannot mask an off-screen or black result; avoiding continuous full-page capture also prevents Chromium's hardware-compositor screenshot path from flashing the observed canvas. The separate headful timed-demo probe performs no screenshots. The same workload probe is parameterized across Bitmap, MTSDF, and Slug. A requested screen grid with zero generated vertices remains hidden during the temporary 1×1 pre-layout surface, preventing an empty WebGPU draw warning without suppressing validation output.

Conformance uses the same route-owned renderer instead of allocating a parallel renderer. The realtime MSDF / Slug comparison is a retained host scene that restores render-target, clear, viewport, scissor, and automatic-clear state after each frame. Finite Bitmap, MTSDF, Slug, source-outline, and runtime-fallback captures run as exclusive borrowed-renderer jobs; their state transaction restores the host renderer after success or failure, and capture disposal releases only capture-owned text, font, raster, and render-target resources. Standalone capture callers retain the existing create-and-dispose behavior when no renderer is supplied.

Live CPU, FPS, and GPU telemetry share frame timestamps, one RAF-driven presentation clock, and one fixed eight-second display window. Its fixed typed-array rings derive frame slots arithmetically rather than allocating per-frame tokens or churning `Map`/`Set` entries. Empty GPU polls share one immutable result and chart drawing selects typed series without descriptor objects. GPU query polling remains backend-specific and asynchronous; resolved durations backfill their original frame slots while the most recent resolved duration forward-fills later slots. Renderer disposal awaits the benchmark timer's outstanding WebGPU timestamp resolution before the persistent host asks Three to release renderer buffers. Three 0.185 owns the query pool and mapped buffer, but its synchronous `WebGPURenderer.dispose()` does not await the pool's asynchronous disposal before destroying the device; the application therefore owns the ordering around its own `resolveTimestampsAsync()` call while Three retains resource cleanup. Genuine readback failures still enter the renderer error channel. The chart head is presented 250 milliseconds behind the current RAF timestamp so delayed measurements usually settle before their aligned CPU/FPS/GPU position becomes visible. This is display latency only: it does not delay rendering, alter samples, add timers, or make benchmark measurements synchronous. The FPS series applies a 250-millisecond time-based exponential average to frame duration before converting it to a rate, reducing reciprocal clock jitter while preserving the unsmoothed CPU and GPU timings and the observed refresh-rate ceiling. Typed histories continue to update on every renderer RAF, while the Koota telemetry trait publishes a new React-facing summary only at the configured 250-millisecond report boundary. Controls, scene evidence, shell metrics, and Presentation overlays share that trait; the root application does not receive per-frame stats or prop-drill them through the tree. Renderer CPU timing begins after GPU-query setup and closes before asynchronous resolution, so it measures only the synchronous workload update and `renderer.render()`. RAF frame time is the elapsed interval between consecutive animation-frame timestamps and is the headline pacing measure. Vite development and preview responses carry `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`, making the benchmark cross-origin isolated so Safari does not reduce these CPU measurements to whole milliseconds. All runtime fonts, Wasm modules, and module Workers are Vite-owned same-origin resources; remote fixture downloads remain offline maintainer workflows. Text-update and reflow histories likewise write scalar durations into fixed rings and refresh cached summaries only at the bounded reporting boundary, using one retained quantile scratch buffer. The host reuses one synchronous frame-context record, and Icon Grid retains its viewport and reads scalar scroll state without allocating wrapper objects during ordinary frames.

The presentation backend-switch probe observes timer state at the host's retirement boundary and requires a healthy
replacement renderer with no collected errors. A timestamp read may settle before the switch; its pending count is
diagnostic rather than a timing-dependent pass condition. Deferred timer/host unit tests separately prove that disposal
waits for a pending read. The recorded Chromium run observed one pending read, without requiring every browser to do so.

The responsive shell reserves the three-column rail/main/control layout for viewports at least 1,200 CSS pixels wide. The wordmark toggles the workload rail at desktop size and opens the workload drawer below desktop. Main mode keeps technique selection above independently scrolling workloads and presents font fixtures as buttons below them. The fixture panel remains content-height when its buttons fit, grows only as they require, and caps at half of the post-Technique rail region; only then does its button list scroll with the same contained overscroll and directional edge fades as the workload list. Compact Main controls use the same fixture buttons, while Presentation keeps its intentionally compact custom dropdown. Tablet and phone keep the live scene mounted, carry the shared Bitmap/MSDF/Slug switcher in a compact header with explicit separation between techniques, and present controls as a scrollable floating panel capped at 60% of viewport height; they do not replace the scene with a bottom-tab flow. Form controls inherit only the design-system font family, leaving their explicit Tailwind size and line-height utilities authoritative. The scene header stacks before its chips on narrow widths, and control labels stay at or below 13 CSS pixels without clipping while interactive controls retain at least 28 CSS pixels of height. Shared range controls remove text-field padding and draw their visible rail exactly one half-thumb radius inside each edge, so the minimum and maximum rail endpoints equal the native thumb-center travel. An accent segment fills from the minimum to the controlled value over the remaining neutral rail. Component tests distinguish range and text geometry, normalize and clamp fill progress, and the live product probe verifies zero horizontal padding, the explicit inset, visible fill/rail layers, and both numeric endpoints. The responsive product probe owns technique switching, drawer and panel interaction, retained-scene visibility, the 60%-height panel cap, and horizontal-overflow gates at 390, 1,024, and 1,280 CSS pixels; its in-process Vite lifecycle resolves the compiler from the application workspace, selects an available local port, and closes both browser and server after success or failure.

This application owns the shared target/scenario runner, responsive live-workload interface, URL state, deterministic synthetic target, real portable-baker target, real public loader/Worker-fallback target, real HarfRust shaping-conformance target, real paragraph measurement/positioned-layout/policy/CJK targets, the dual-backend TSL shader baseline, the public `Text` bitmap target, and the public React `Text` reconciler target. Validation, reports, exports, and finite captures remain headless or maintainer workflows rather than interactive product screens. The TSL baseline proves the retained storage lookup and shader graph on both backends without depending on the retired stable-indirect planner. Forced WebGL2 and hardware WebGPU both return 16/16 red pixels with hash `fec0f57d…c77`. The runner disposes partial target state when loading fails. Browser headless CLI, Vitest, Vitexec, and Playwright call the same strict registry execution module. Inter 4.1 remains the default fixture; Amiri 1.002 owns complex-script evidence; Noto Sans CJK JP 2.004 owns the maximum-cardinality universality lane. Each is immutable, licensed, hash-authenticated, and paired with checked HarfRust/HarfBuzz evidence. Chromium 149 runs the bounded conformance suite through forced WebGL2, including exact bitmap readback and deterministic React reconciliation; the maintainer-local lane repeats the bitmap frame on hardware WebGPU. The CJK result fixes thirteen corpus cases, four paragraphs, twelve layouts, eight plans, one direct shape call, four paragraph shape calls, zero reshapes, 10,622 output bytes, and the exact composite hash `a1a833f2:fbe2aa07:922f9a2e:8c977f4d:85a2f640:fd42b9f7:53d8ec89:8cb3050c:bbfd039d:837a2b43:2f450f5e:9900b4af:c49f3e68`; Vitexec repeats it with WebGPU active.

Milestone 9 adds deterministic package-owned Slug GLB fixtures for all seven visual families and one copied-and-adapted Three.js/TSL benchmark adapter. The fixtures compose the shared core artifact with embedded analytic curve, exact header, and exact reference resources, authenticate raw and gzip identities, and publish bake plus decoded-GPU totals in one checked manifest. The adapter supports baked and serial runtime delivery, reports curve/header/reference allocations separately from the framebuffer, and exercises the public Slug raster through the same retained `Text`, dual-backend renderer, frame readback, and live telemetry boundaries as the established raster targets. Slug is a genuine third technique across all seven live comparison workloads, the independent CPU sampling comparison, source-outline fidelity, and baked/runtime parity surfaces. Its imports remain dynamic so selecting Bitmap or MTSDF does not load Slug. Deterministic WebGPU and forced-WebGL2 product, sampling, and source-outline probes pass. The shared hardware-WebGPU product probe covers Bitmap, MTSDF, and Slug over Text Ladder, Zoom Text, Icon Grid, Off-axis / 3D, Dynamic Layout, Paragraph Stress, and Paint & Effects. Paint & Effects limits Slug to animated fill and opacity and disables both outline and shadow controls; MTSDF retains both effects. The retained quality and performance matrices use authored Latin, Arabic, Devanagari, and Japanese specimens instead of sending every font through Latin fallback. The packed-hull experiment retains exact dual-backend quality, timing, payload, and residency evidence but is rejected and removed from the shipping tree because no source clears the performance gate on both backends. The root-contribution experiment likewise retains its precommitted manifest, complete 28-cell quality result, final-program identities, and 140 paired sessions while removing its temporary graph selector and probes. All pixels and resources remain exact. Final Three programs prove that the baseline already lowers `select` to eight root-condition branches across both axes, while the candidate coalesces the same work into four but adds 304 generated bytes on each backend. No source clears 5% on both backends: median paired deltas across the seven sources are +0.84% on WebGPU and -1.56% on WebGL2, with an 8.43% CJK WebGPU regression and 11.22% Inter WebGL2 regression. The applicable older-fork baseline and retained challenger queue are complete for Milestone 9; new hypotheses remain future measured research.

The fully external release gate freshly bakes canonical Inter into five files: one core GLB, one Slug companion, and separate curve KTX2, header, and reference resources whose roles, lengths, and SHA-256 identities are retained. The shared Glyph font graph preserves URL/fetch provenance and public `Text` renders all-external resources byte-identically to the embedded fixture: hash `f879dd9a…b4ecf` on WebGPU and `b34a6866…bed0` on forced WebGL2. Both forms evaluate 84 glyphs and 470,202 curves. The request log requires one fetch each for the core and companion and two each for the three page resources because public `Text` and the independent CPU-reference decode consume them separately; the capture removes its transient bake directory in `finally`.[^slug-external-render-parity-evidence]

The Zoom Text workload fixes its font identity to the authenticated Inter 4.1 fixture because the repository has no universal Noto Sans raster trio; its Noto CJK fixture is an intentionally incomplete 155-glyph showcase subset. Sixteen unique noun translations of “Shape” cover English, French, Spanish, German, Portuguese, Polish, Turkish, Greek, Russian, Ukrainian, Vietnamese, Icelandic, Romanian, Welsh, Serbian, and Kazakh across Latin Extended, Greek, and Cyrillic. Every scalar is present in the hash-authenticated Inter source. One session order is created when the module loads: English `Shape` remains first and a Fisher–Yates pass permutes the remaining unique strings without replacement, shared by Bitmap, MTSDF, and Slug. Every language-tagged `Text` is shaped once before publication. Exactly one centered entry is visible, and its retained object transform follows a cosine cycle from 8 pt (10.67 CSS px) to the largest word-specific scale that fits the current viewport; phrase identity changes only at the minimum-size boundary. Resize recomputes each committed layout's center and fit bound without shaping, reflow, or pan. Live WebGPU and forced-WebGL probes cover Bitmap, MTSDF, and Slug with one draw, zero missing glyphs, one initial text-update sample, zero animation reflows, and stable retained configuration while scale and language advance.

The Icon Grid workload adds the complete licensed Font Awesome Free Solid 6.7.2 catalog as 1,402 named glyphs through Bitmap, MTSDF, and Slug. It lays the catalog out on one 38-by-37 two-dimensional coordinate plane, keeps labels centered at a fixed 11 CSS pixels, scales icons logarithmically from 8 to 1,024 CSS pixels, and supports pointer panning in both axes. A viewport-sized pool with three overscan rows and columns recycles only after replacement content is ready, preventing partially updated slots from flashing during pan, resize, or font replacement. Overscan assignments remain warm for recycling but only tiles intersecting the exact viewport are visible to Three's render traversal. Static tile, icon, label, and generated-mesh local matrices are updated when their layout changes and otherwise opt out of per-frame local matrix recomputation; the panned scene transform remains dynamic. Each pooled tile owns separate icon and label `Text` generations: icon-size changes regenerate only the one-glyph icon batches, preserve the fixed-size label generations, and grow or shrink the existing pool incrementally when viewport coverage changes instead of replacing the complete scene. Each visible tile still submits its icon and label as separate draws; renderer-level batching across compatible independent `Text` objects remains future work rather than an application-local special case. Closing a comparison workload stops its renderer loop before draining outstanding text work, so a hidden or replaced scene cannot keep submitting background frames. The retained product probe reaches icon 1,401 and returns to the origin with zero missing glyphs for all three techniques; at the standard probe viewport it uses 143 pooled entries rather than retaining the entire catalog. The icon font and label font share one registry but remain separate registered fonts, exercising the public multi-font renderer boundary without introducing a React-only registry abstraction. The workload's fixture controls expose only the packed Font Awesome icon font; the fixed label family remains implementation metadata. Live DOM evidence, captures, and reports identify Font Awesome as the primary icon fixture and the selected family as the label fixture; payload and GPU-resource totals include both fonts rather than attributing the combined scene to its labels alone.

The retained release-role matrix adds 36 focused Chromium 149 observations: six large-size, extreme-scale, complex-script, and viewport-clipping scenes plus one copied-and-adapted affine transform and one same-geometry 1×/8× projection-zoom scene, repeated at DPR 1 and 2 through WebGPU and forced WebGL2. Flat scenes compare the candidate with both the independent scalar Slug sampler and the current browser's source font; transformed scenes use the source font as visual authority and explicitly mark a transformed scalar oracle as not applicable. Three Flatland revision `2935a89f…` supplies historical transform and zoom invariants only. Candidate hashes are exact across DPR within each backend, clipped scenes touch the physical viewport boundary while unclipped scenes do not, and the centered Inter `I` retains a measured one-physical-pixel partial-coverage fringe at both zooms. This evidence proves host viewport clipping under the current renderer boundary; it does not claim the older toolkit's arbitrary per-instance clip-plane API.

Roadmap item 6.0 uses only `WebGPURenderer` and the public `three/webgpu` plus `three/tsl` exports for runtime values and types. App lint rejects the legacy root, internal source paths, addons/examples paths, and R3F's deprecated `/webgpu` and WebGL-only `/legacy` entries (from Fiber 10.0.0-alpha.6 the root entry renders with `WebGPURenderer`) so this boundary cannot silently drift. Direct calls to installed public scalar TSL operators keep clean TypeScript 7.0.2 checks below one second; vector/scalar overloads and method chains remain measured recursive-expansion hazards. A repository-owned `@types/three` patch gives `modelViewProjection` its runtime `Node<'vec4'>` type, with a compile-only regression until the correction is upstream. The same graph produces the exact SHA-256 `fec0f57de0b19bc7dacb5b0fc3de7b56fc68dfdbeeebc8f9f4c506bf6e821c77` through an asserted WebGPU backend and forced WebGL2 fallback, three measured runs each after one warmup. The oracle rejects any non-red pixel, carries an intentional wrong-pixel negative control, and compacts the 256-byte row alignment retained by Three.js's WebGPU readback before comparing it with WebGL2's compact bytes. This is a real dual-backend shader workload, but the synthetic plane is intentionally not mislabeled as the first rendered font frame; item 6.1 owns that claim.

The application's browser and script projects use the repository-pinned TypeScript compiler directly. Compiler-sensitive TSL changes begin with the package's focused `NodeExtras` regression before expanding to this complete application; the patched declaration graph keeps the benchmark project below 300 MiB on the recorded validation run without a process guard.

Every measured call receives its actual zero-based sample index; warmups remain outside the reported sample sequence. Controls reject invalid sample/warmup counts and non-finite, non-positive, or greater-than-4 DPR before target loading. The existing 1×/2× scene buttons now select the actual renderer density, initialize from the user's display class, and invalidate stale results. Automated probes and the headless CLI always pass DPR explicitly. Successful summaries include the V0 schema marker and exact controls, so timings, framebuffer bytes, and pixels cannot be compared without their density. The deterministic headless lane runs its cases sequentially through one Chromium/Vite session while opening an isolated page for each case; explicit readiness, launch, navigation, and execution deadlines identify a stalled lifecycle without using time as a readiness signal.

GitHub CI uses the Ubuntu runner's rolling system Chromium as a deliberate compatibility canary instead of downloading Playwright's pinned browser. The workflow discovers an executable, prints its version, fails if none exists, and exports only `PMNDRS_GLYPH_CHROMIUM_EXECUTABLE_PATH`. One shared launcher conditionally supplies that exact path to all five direct Playwright launch sites; without the variable, local commands retain Playwright's managed executable. The example Vitexec lane runs through `benchmark:with-browser`, which launches the same selected Chromium as a temporary Playwright browser server, supplies its WebSocket endpoint to the child command, and closes it when that command exits. This prevents Vitexec from attempting a second browser download in CI. Every launch reports `browser.version()` to stderr, and headless benchmark summaries retain that exact value as `browserVersion` beside the browser-provided user-agent string, whose Chromium minor/build components may be reduced. The packed-tarball consumer declares a data-URL favicon so its synthetic document makes no browser-implicit network request; browser error diagnostics retain console source locations and failed HTTP status, resource type, and URL. It also imports the packed diagnostics module as untransformed native browser ESM with no `process` global. Historical fixture filenames and goldens remain tied to their recorded captures rather than being relabeled by this rolling lane.

The canonical package-size lane measures the initial public JavaScript graph, lazy font validator, runtime Worker boundary, baker and shaper JavaScript/Wasm, and representative font artifacts without zero-byte placeholders. Static entry closures and dynamic chunks are separated from Rollup metadata rather than conflated; Core, Three, and React adapter measurements externalize the package's declared Three.js, React, and R3F peers, and package-owned Wasm URLs are externalized from JavaScript measurements regardless of their owning package. The production R3F hello-world row separately sums every JavaScript chunk emitted by the existing application build, including its consumer-owned React, R3F, and Three graph; each independently delivered chunk is compressed independently. This catches package changes that duplicate a peer entry graph while keeping adapter-only attribution honest. The graph gate also requires runtime baking and explicit FontFace transfer reconstruction to remain dynamically reachable while excluding both implementations from the initial Core, Three, and React closures. The detailed record retains its measurement platform, architecture, SHA-256 payload identities, and raw/minified/gzip/Brotli measurements. Package size is pull-request review evidence rather than a gate: no byte budget or committed-report freshness check fails a change, `pnpm size` prints without writing, and the committed `src/generated/package-sizes.json` is the harness's display snapshot, refreshed only by `release:size:generate` during release preparation ([package-size review evidence](../planning/decisions/package-size-review-evidence.md)). The human summary is deliberately smaller: the benchmark UI and the size-limit-styled pull-request comment use one fail-closed projection containing only gzip for Core JS, Shaper Wasm, Three.js, React and Vue adapter JS, the production R3F hello-world and Tres playground applications, Inter plus Font Awesome across Bitmap, MTSDF, and Slug, and each optional validator, runtime-bake, font-baker, and raster-baker JS/Wasm payload. It publishes neither arithmetic runtime/delivery totals nor alternate compression columns. This keeps each displayed number attributable to one emitted payload and avoids presenting external peers or a chosen font combination as a universal application total. No third-party size action runs: CI measures the head with `benchmark:package-size`, takes the base from the exact-SHA main artifact or a fallback base build, and `benches/src/benchmark/package-size-comment.mts` writes one balanced `Surface | gzip | Surface | gzip` table to the job summary and creates or updates the single `## size-limit report 📦` pull-request comment; every summary surface appears exactly once, and it reports without ever failing on growth. The inspector's runtime and resource cards remain separate workload telemetry rather than inputs to the pull-request size summary.

`glyph:ktx-runtime-size` is the focused source-revision comparison for changes to the lazy KTX reader. It extracts only
the two revisions' Glyph TypeScript sources and build configurations, requires those configurations to be identical,
compiles both with the installed pinned TypeScript and tsdown versions, and feeds generated entries into the same
production Vite/Rolldown helper as the canonical package-size lane. The default root and per-format Three entries report
initial static and complete dynamic graphs; a private entry reports the KTX-reader closure. Optional peers and every Wasm
URL remain external in both revisions. The workflow rejects `ktx-parse` in every candidate graph, runs the compiled KTX
oracle/corruption tests, uses a stable ignored build path so chunk identities and compression are reproducible, removes
that path on exit, and writes evidence only to stdout. Baseline and candidate compile and bundle sequentially at that
same path, so source-location differences cannot enter the byte comparison.

`glyph:ktx-runtime-performance` owns the matching runtime-cost evidence. It authenticates three real Inter raster GLBs,
extracts and preloads all twelve KTX2 pages before timing, and requires the baseline and candidate to return identical
zero-copy payload views. One suite represents the six admitted GPU formats; the real-page suite covers the complete R8,
RGBA8, and RGBA16F production fixture set. Each cold sample uses a fresh process but starts timing only before the
implementation import, so process launch, fixture construction and I/O, GLB parsing, and gzip are explicitly excluded.
Warm samples alternate implementation order over preconstructed inputs. Separate fresh processes use V8 statistical
heap-allocation sampling and observe automatic GC without counting the explicit pre-run collection. The whole workflow
runs under the shared nonblocking `/private/tmp/glyph-perf-measurement.lock`, removes its ignored fixture pack on exit,
and writes versioned JSON evidence to stdout.

The current Darwin arm64 record reports a 318,898 minified / 80,416 gzip / 67,065 Brotli peer-externalized browser graph. The validator, runtime-bake host, runtime-bake Worker, font-baker host, font-baker Wasm, and shaper Wasm report 584,223 minified, 13,994 minified, 47,571 minified, 8,274 minified, 1,073,628 raw, and 1,195,483 raw bytes respectively. Their gzip sizes are 137,957, 6,089, 13,242, 2,610, 386,250, and 465,801 bytes. A fresh same-host exact-main comparison puts the candidate browser core at +0.60% raw/+0.87% gzip, shaper Wasm at +0.93% raw/+1.18% gzip, and Three adapter at +0.51% raw/+0.72% gzip. Those three release-facing payloads remain inside their reviewed ceilings, but the positive deltas are reported rather than called free. Several small optional host graphs move by larger percentages: the runtime-bake Worker is +6.71% raw/+7.61% gzip and the Slug baker host is +5.34%/+6.32%; their absolute deltas and ceilings remain independently visible in the generated record. Bitmap, MTSDF, and Slug baker hosts measure 4,876, 5,597, and 4,411 gzip bytes; their Wasm modules measure 231,072, 215,539, and 183,643 gzip bytes. Static Node project discovery is excluded from the direct font-baker host graph, and dynamic raster modules are excluded from the initial Worker graph because each has its own independently visible row. Bitmap-only and MTSDF-only size entries inspect their initial module closures and fail if Slug runtime, shader, baker, or runtime-baker modules enter either graph. Paragraph layout hashes and the Codec composite hash share one implementation over the actual normalized layouts; the generator, benchmark target, unit tests, and Vitexec probes no longer maintain parallel digest logic.

The local Worker-queue Vitexec probe authenticates every output and reports observations rather than asserting machine-sensitive timing. Two Chromium runs measured a three-font queued burst at 30.8–32.0 ms and three separately initialized sequential Workers at 68.3–88.6 ms. The correctness suite separately proves one active post, FIFO completion, queued cancellation, and active-cancellation recovery without timers. The combined live lane runs its performance observation before interaction and conformance probes so accumulated renderer work cannot contaminate cold/steady telemetry.

Item 6.1 replaces the bitmap placeholder with the harness's first real rendered font frame. A checked-in composed Inter GLB loads through the public registry, shapes and positions the five-line diagnostic specimen through HarfRust and the paragraph engine, decodes its embedded R8 KTX2 pages, and renders 120 visible glyphs in one instanced draw. The separate paragraph-scale live workload renders 1,151 glyphs in one draw. Public font size is logical CSS geometry: changing 1×/2× DPR does not resize a paragraph. The integration supplies `rasterPixelRatio`; bitmap targets `CSS size × ratio`, selects the nearest declared physical strike, and exposes selected ppem plus the resulting quality ratio. Every representative fixture now carries independent 16 and 32 ppem strikes: 16 CSS px selects 16 ppem at 1× and 32 ppem at 2×, while the inspector reports each strike's transfer and GPU residency separately. The screen-space ladder always spans 8–1024 CSS px. Live canvases are opaque and render the design-token background themselves. The optional 16 CSS px grid is one screen-space opaque mesh rebuilt only on resize, so text transforms, panning, DPR, and font scale cannot move or rescale it; grid-off skips that draw rather than exposing a compositing layer behind the canvas. Report capture disables the inspection grid before collecting timed evidence, so the decorative pass cannot contaminate benchmark samples.

The live telemetry loop owns one 1,024-frame, fixed-capacity timestamp ring shared by CPU submission, FPS, and GPU duration. CPU and FPS advance on every renderer RAF and never wait for a GPU query. WebGPU enables Three's `timestamp-query` feature and attempts one asynchronous resolution whenever the prior resolution is complete; Three's resolved renderer-frame identity maps the result back to the corresponding application frame. Every frame receives the most recently resolved GPU duration immediately, and a newer resolution retroactively refreshes the still-pending frame slots, matching three-flatland's sample-and-hold model instead of drawing a lower-resolution sparse series. The product calls its fallback backend WebGL; internally that backend owns an `EXT_disjoint_timer_query_webgl2` query per frame on its WebGL2 context, polls `QUERY_RESULT_AVAILABLE` and `GPU_DISJOINT_EXT` on the renderer RAF, and discards disjoint results. Neither backend creates a timer or a second animation loop. Unsupported timing remains visibly unavailable and is never replaced with CPU submission time. React summary publication stays bounded, while the three canvases read the mutable rings on one shared presentation RAF. Their common eight-second timestamp window scrolls continuously at display cadence without interpolating or reshaping measured sample heights. FPS retains numeric precision internally but renders as whole frames; millisecond metrics retain fractional precision. Quantiles use in-place nearest-rank selection over preallocated scratch storage rather than sorting a newly allocated prefix view; extrema scan the same finite retained samples with indexed loops.

The graph surface owns one animation frame for all three canvases. It reads the aligned cursor directly and paints FPS, CPU, and GPU at identical timestamp-derived x coordinates. FPS uses an ascending fixed `0..refreshRateHz` domain, placing zero at the panel floor and the estimated display rate at the top; CPU and GPU share `0..(1000 / refreshRateHz)` milliseconds, so a missed display budget reaches the same vertical limit in both time graphs. Browsers expose no standard normal-display refresh-rate property. After an eight-sample warmup, the estimate uses the 25th percentile of the retained RAF periods so dropped frames do not lower the ceiling and a single short startup interval cannot permanently push a 60 FPS line toward the floor. Until then it uses 60 Hz. Each current value appears immediately beside its compact label, while the same-tone observed minimum–maximum range remains at the top right. Sub-centisecond nonzero values are reported as `<0.01 ms`, and the canvas fills its cell so the fixed zero domain maps to the visible panel floor. The backing stores still use each graph's fractional CSS bounds and physical display density, then draw through the exact rounded backing-store scale. History collection and drawing do not grow arrays, shift elements, build SVG strings, rerender React per frame, or use independent chart clocks. The live scene keeps the three wider graph cells beside equal, narrower glyph/draw and missing-glyph cells.

The application shell is fixed to the dynamic viewport and disables document scrolling plus scroll chaining. Desktop, tablet, and phone pass one definite remaining height through the active scene, benchmark surface, and realtime viewport; the canvas therefore expands or contracts instead of forcing the page taller. Workload rails, controls, reports, exports, and compact sheets own their local scrolling with contained overscroll, while the page itself remains stationary above the phone navigation.

The user-requested captured report owns renderer initialization, font registration, core/raster bake, text readiness, first-submit, upload-completion, first-GPU-frame, total-startup, artifact, and retained-GPU details. The right panel exposes rendered device size and proportional layout width; a changed content box commits a real paragraph reflow through the retained public `Text` object, while camera-only viewport changes retain the committed layout. A separate benchmark-owned fixed-capacity sampler measures synchronous text-update scheduling, combined public `Text.ready` work (font cache resolution, shaping, layout, and raster batches), application scene update, and total elapsed time without adding profiling code or branches to the shipped library. Captured reports present P50 and P95 update, CPU-frame, and GPU-frame costs with explicit update and frame sample counts. Live capture copies the frame rings only at the user-requested snapshot boundary and records the browser environment. Runtime-delivery paths additionally consume the public structured bake-progress channel: a determinate overlay remains visible from queue admission until the new font is committed, and development-console output is coalesced to phase changes and ten-percent buckets. The maintained Presentation workload probe records the timer state at the persistent host's retirement boundary as a diagnostic (a real read may already have settled, so it requires no pending count; deferred unit tests prove the ordering), and then proves clean Editorial replacement through the application control to forced WebGL2 without sleeps or retries; its backend-specific matrix lanes separately require live timing samples where supported.

The bitmap baker now retains Zeno's actual integer mask placement with `planeUnitsPerEm` equal to the strike ppem, rather than stretching the integer mask over analytic outline bounds. The TSL vertex graph snaps projected quad edges to physical framebuffer pixels. The shared target now constructs the public framework-neutral `Text` object rather than maintaining a second paragraph/shaper/batch path. A benchmark-only CPU compositor independently places authenticated atlas texels and must match every byte after WebGPU row-padding and WebGL row-origin normalization for both the full frame and a resized clipped frame. A one-quarter-device-pixel unsnapped object origin proves the snap is exercised without ambiguous half-tie rounding through the nested object transforms. WebGPU and WebGL2 agree on the complete frame: hash `a47930d3…e893` at 1× and `95b20e05…a34d` at 2×, with 3,473 half-coverage pixels at each density and respective bounds `[68, 18, 313, 112]` and `[260, 82, 505, 176]`. Framebuffer bytes are 196,608 at 1× and 786,432 at 2×; total tracked bytes are 891,904 and 1,481,728. Determinism, zero missing glyphs, exact strike/scale, CPU/GPU equality, full-frame boundary rejection, resized clipping, empty-output rejection, draw count, and GPU-memory contracts are hard gates. Hinted grayscale and four-phase coverage packing are documented research; LCD/ClearType rendering is out of scope. Bitmap and Slug support fill/opacity and reject outline/shadow explicitly. MTSDF owns scalable fill, opacity, bounded outline, and hard shadow.

Benchmark mode exposes the same seven specialized workloads for Bitmap, MSDF, and Slug: Text Ladder, Zoom Text, Icon Grid, Off-axis / 3D, Dynamic Layout, Paragraph Stress, and Paint & Effects. Benchmark Ipsum and Advanced Shaping use the same bounded-content policy through their technique-specific renderers. Screen-bounded paragraphs preserve an explicit authored minimum width on narrow canvases, where the existing pan interaction reveals overflow, then expand inside a shared 24 CSS-pixel viewport inset. A resize updates the surface and camera immediately but reshapes only when the resolved content width changes. Off-axis / 3D authors one continuous paragraph, starts at the viewport-neutral 100% content width, and exposes a distinct 40–200% control in both Main and Presentation. The control therefore owns wrapping and can extend the line beyond the viewport before perspective projection instead of preserving forced line breaks. Text Ladder and Icon Grid retain intrinsic world geometry and pan rather than fitting; centered Zoom Text deliberately retains its specialized no-pan viewport-fit behavior. Icon size remains a logarithmic zoom control over the grid while labels stay at 11 CSS pixels. Scaling remaps the fractional grid row and column under the viewport center into the new non-uniform tile pitch, so the icon being inspected remains centered unless an outer grid boundary requires clamping.

Grouped workload changes reuse one `TextGroup` and replace its children in one retained Rust publication, avoiding a
second set of session arenas while the outgoing command buffer is live. Stale stats no longer erase an update failure,
and non-abort failures reach the browser console. Draw/glyph telemetry traverses the realized batch root once because
Rust-planned meshes are siblings of authored entry nodes. The shared TSL/TypeGPU Presentation probe rejects every
zero-glyph cell and enforces the workload's draw topology both at settled mount and after the visibility soak. The
complete 60-cell correctness sweep covers all ten workloads in Bitmap/MTSDF/Slug on WebGPU and forced WebGL2. Icon Grid
retains two draws, Rich Text retains five draws instead of 36, Editorial retains one (three until clipped columns stopped splitting draws), Camera Billboard retains one,
and the other workloads remain within their established 1–3 draw topology. Private Vite probes ask the operating system
for unused loopback ports, so browser workflows can run alongside the maintainer's ordinary development server. Camera
Billboard receives the host's active perspective camera on every animation frame, computes distance ranks in TypeScript, and
passes them as child `Text.renderOrder`; a focused regression proves the orbit and a depth-crossing rank reversal. No
benchmark adapter sorts paragraphs or glyph records before the Rust publication.[^presentation-framerate-sweep]

Rich Text derives publication eligibility from an unscaled 60 Hz logical clock inside its rAF hook. High-refresh frames
that remain in the same tick do no work, delayed frames publish only the latest state once, and each eligible tick derives
one continuously rate-scaled emphasis/tint state. `animationSpeed` therefore changes content progression without changing
the publication budget or causing duplicate authored updates at the 0%, 50%, or 100% controls.

One aggregate CPU sweep could not serve as an A/B: exact remote main retained its 1,024-frame telemetry ring across
workload replacement, while the candidate reset scene-local telemetry. The accepted comparison instead ran seven
rotated repetitions per workload, each in a fresh visible same-origin scene with its own renderer and telemetry ring.
After 30 warm animation frames, an explicit capture records exactly 120 finite CPU durations and 120 finite completed
GPU query durations. These are two independent post-boundary streams because WebGPU timestamp queries resolve
asynchronously; their medians must not be described as same-frame pairs. Candidate/current-main Bitmap CPU and GPU
medians in milliseconds were Off-axis / 3D `0.705/0.695` and `0.505/0.499`, Dynamic Layout `0.750/0.755` and
`0.515/0.509`, Paint & Effects `1.025/0.955` and `0.572/0.555`, Icon Grid `0.475/0.535` and `0.661/0.646`, and Rich
Text `0.250/0.530` and `0.565/0.561`. Paint's CPU means were approximately equal despite the median difference, and
the small GPU deltas are below the evidence needed for a directional claim. The evidence supports a faster two-draw
Icon Grid CPU path and rejects a hidden twofold core regression. Rich Text reduced CPU by about 53% while reducing 36
draws to five; its GPU result was effectively flat. Camera Billboard,
which exists only on the stacked candidate, now exercises its orbit and retained rank publication rather than a dormant
static scene. Its final Bitmap/MTSDF/Slug pass measured 2.030/2.120/2.065 ms median CPU submit and retained one draw for
2,722 glyphs; the reusable distance-rank records allocate only when the label high-water grows. These are same-host
observations, not portable budgets.

Paragraph Stress can opt into Chrome User Timing with `?textTimings=1`. Its retained update is split into authored
property staging, Rust update plus demanded measurement, clean publication, renderer submission, and the package's
internal Three phases. The production path performs no timing calls while the option is absent. The workload now asks
for layout metrics before explicit scene publication, so the semantic mask shares the pending mutation and the later
matrix traversal sees clean Rust state. Automated width and font motion runs inside the workload's existing renderer
frame hook and writes the retained Text directly; it no longer publishes Koota control state and rerenders the React
control/chart tree on every rounded step. The frame hook reuses one motion record, skips identical steps, publishes one
synchronous retained update when width or size changes, and reports the actual animated size and measure through the
same live attributes. Editorial similarly measures each Text once per reflow and reuses its transform as temporary
stacking state rather than reconciling the same two Texts six times. Every workload shares one root, because a paragraph
batches its own spans and no workload states a compositing mode.

Two direct Chromium 149/WebGPU/DPR-2 Paragraph Stress comparisons retained 11,510 glyphs and one draw in every case.
Candidate/main retained-update medians were 0.665/0.795 and 0.750/0.785 ms; update-plus-measure medians were 0.510/0.580
and 0.565/0.605 ms. The latest renderer-submit medians were 0.370/0.390 ms. One short candidate retained-update history
contained a 2.510-ms p95 outlier versus main's 1.655 ms, while the longer isolated pair improved p95; medians and repeated
direction therefore establish no regression and lower common-case CPU, not a portable tail guarantee. A normal phase
capture attributes most changed-frame CPU time to the single Rust
`pmndrs_glyph_engine_update`; TypeScript preparation, semantic readback, plan application, and renderer submit are smaller.
A symbol-preserving diagnostic did not provide honest finer Rust attribution because LTO inlines most warm work into the
export, so internal phase timers are required before claiming a particular Rust loop is dominant.

Editorial is the retained projected-flow integration workload. Its body owns a shaping-safe three-line drop cap with a
caller-authored normalized contour and two explicit flow regions; a rotating Three box is conservatively projected from
perspective camera space into each region as
one keyed exclusion. Every changed frame records property staging, synchronous publication, and post-publication layout
separately, while the focused Presentation workflow can select Editorial, one raster technique, and one backend without
running the complete matrix. The focused Chromium 149 matrix passes Bitmap/MTSDF/Slug on WebGPU and WebGL2 through both
native TSL and experimental Three/TypeGPU shaders. Each of the twelve cells retains three draws through 64 sampled
reflows. TSL median end-to-end reflow spans 0.950–1.580 ms and its p95 spans 1.445–2.345 ms; TypeGPU medians span
1.185–1.720 ms and p95 spans 1.510–2.350 ms. Publication dominates the median at 0.740–1.230 ms for TSL and
0.965–1.320 ms for TypeGPU, while post-publication scene layout remains about 0.005 ms. These are fixed-host observations,
not portable budgets. A refreshed run with the authored cap contour passes all twelve cells and retains the same three
draws through every 64-sample reflow sequence; its stdout timing is evidence for this host rather than a portable budget.
The obstacle mesh and material are disposed with the workload generation.

Paint & Effects is one live paragraph whose per-word hue advances continuously; opacity is shared, bounded white outline and hard shadow are MTSDF-only, and Bitmap plus Slug disable both controls. Paragraph Stress treats text volume as a topology change: moving its volume control immediately rebuilds the repeated corpus, while controls that only alter retained animation or paint state avoid replacement layouts. Dynamic Layout derives its initial three phase-offset widths from the same elapsed animation clock as subsequent frames, awaits every paragraph layout, and publishes the trio atomically; the first visible frame therefore continues directly into animation instead of flashing a uniform-width staging layout. One benchmark-owned interaction component gives navigable live canvases mouse drag and two-finger touch pan; Off-axis additionally enables pinch and wheel zoom. It translates gestures into renderer-neutral view commands and does not put DOM listeners in `@pmndrs/glyph`. Workloads are deliberately not React Activities. They are framework-neutral retained scenes behind the route-owned render host, so a swap releases the old scene's text and font/raster residency without replacing the host canvas, renderer, timestamp timer, or telemetry history. Only the Benchmark and Conformance modes retain React state as Activities. The shared multi-technique workload implementation remains a dynamic chunk; Benchmark schedules a cancellable no-timeout idle import, while pointer hover or keyboard focus warms it immediately. Unsupported idle-callback hosts simply retain interaction warming, so the chunk never enters the initial graph and ordinary Benchmark startup never waits for it. The host serializes scene activation and retains the current scene until its replacement is ready, preventing an asynchronously initialized workload from publishing partial text or inheriting the prior workload's configuration. Renderer-published configuration revisions make product probes causal rather than reflections of React props. Dynamic layout separately reports one completed three-paragraph reflow cost and count instead of hiding reshape work inside the CPU-submit graph. The MTSDF base-level scene and sampling paths require deterministic pixels within each renderer invocation, authenticated artifacts and resource counts, and bounded error against the independent scalar reconstruction. Hardware Apple Metal and headless SwiftShader framebuffer hashes remain labeled observations because filtered analytic coverage is not byte-portable across drivers. The current SwiftShader comparison reports `0.0957/255` mean absolute error, maximum error `10`, and 3,233 pixels above its threshold, all inside the reviewed `0.25/255`, `48`, and 2% envelopes. The current direct WebGPU observation reports framebuffer hash `4da56d…`, 14,400 changed pixels, 2,420 colors, and a 6,798,412-byte compressed artifact; its scalar comparison reports mean absolute error `0.0184937`, maximum error `1`, and zero threshold error pixels. The gate names base-level behavior rather than the removed generated-mip path.

Cross-technique fidelity is the final conformance workload. It renders the selected Bitmap, MSDF, or Slug candidate through the real public `Text` pipeline, then independently rasterizes the same pinned source TTF/OTF, authored lines, physical size, direction, and paragraph baselines through browser Canvas2D. The synchronized candidate/reference/difference panels share pan and zoom. Chromium 149 WebGPU records canonical Inter at `7.393` mean error and `5,852` pixels over `2/255` for the native 16-device-pixel Bitmap strike, and `6.884` / `19,326` at the MTSDF 64-device-pixel base level. The retained Slug matrix covers all seven font sources at DPR 1 and 2 through both renderer backends: its independent analytic CPU comparison records mean error from `0.0032` to `0.0838/255`, zero severe pixels for every ordinary outline, and 27–54 severe pixels for DotGothic16's grid-aligned pixel outlines. Ordinary Canvas comparisons retain the `12/255` mean gate; DotGothic16 has a separate `24/255` pinned-browser envelope because Canvas applies a materially different hinted pixel-style raster, while its analytic comparison remains bounded to at most 64 severe pixels. Every source retains the common 20% over-tolerance-pixel gate, and unit negative controls prove the ordinary and pixel-style envelopes fail independently. Canvas2D is a pinned-browser source-outline reference, not a claim of cross-browser bit identity, while the separate pipeline-accuracy cases continue to own exact Bitmap reconstruction and scalar MTSDF/Slug sampling.

The committed raster performance observation uses the live Paint & Effects workload at explicit 1× DPR on Chromium 149 and Apple WebGPU. A preflight draw separates CPU submit, wall-clock upload-frame completion, and the timestamp-query duration of the render pass; twelve later causal reports establish steady CPU/GPU values without readback or conformance work. The recorded Bitmap/MTSDF/Slug observations respectively measured `24.0/28.3/11.4 ms` first-draw CPU submit, `27.6/46.3/18.1 ms` upload-frame completion, `0.065/0.063/0.242 ms` first render-pass GPU time, `0.3/0.2/0.2 ms` median steady CPU submit, and `0.344/0.158/0.333 ms` median steady GPU time. Slug's same-workload record contains its 618,487-byte compressed artifact and 3,162,112-byte analytic GPU allocation, split into 2,097,152 curve, 376,832 header, and 688,128 reference bytes. Upload-frame completion deliberately includes compilation, queue completion, and timestamp resolution rather than pretending browser WebGPU exposes an isolated texture-copy timer. These are environment-labeled observations, not portable budgets. The same record embeds exact isolated size entries for browser core, shaper Wasm, all three raster runtimes, and all three unloaded optional baker Wasm modules so performance evidence cannot hide bundle composition.

The Slug-specific 1,500×950 Text Ladder matrix retains twelve raw causal CPU/FPS/GPU reports for all 28 backend/DPR/source combinations. Every authored specimen renders zero missing glyphs, 810–2,160 analytic glyph instances, and eighteen draws. Across this Apple/Chromium observation, median CPU submit spans `0.4–0.8 ms`; median GPU time spans `0.310–3.194 ms`; startup spans `46.5–263.0 ms`; compressed artifacts span `96,145–3,639,781 B`; and analytic curve/header/reference residency spans `376,832–21,970,944 B`. WebGPU's DPR-1 median GPU range is `0.310–1.120 ms` and DPR-2 is `0.755–2.972 ms`; forced WebGL2's corresponding ranges are `0.507–1.209 ms` and `1.042–3.194 ms`. Different specimens and source payloads make this a guard matrix, not a claim that font families are interchangeable microbenchmarks. The raw histories and exact resource components establish the immutable baseline for interleaved prior-art optimization challengers.

The removed Slug outline benchmark established why the feature is absent rather than a supported slow mode. Its 268-glyph Inter scene measured outlined totals at `2.44×–4.33×` fill-only GPU time across WebGPU/WebGL2 and DPR 1/2. The benchmark-specific CPU stroke oracle, capture scripts, generated shaders, and retained result payloads were deleted with the runtime; the [outline research record](../planning/slug-outline-research.md) preserves the mechanism, summarized measurements, external evidence, and replacement gate.[^slug-outline-research]

The first retained challenger doubles every glyph from 16 to 32 bands without changing the format or shader. All 28 quality cells remain byte-identical and scalar traversal falls by 12.0–19.4%, while five-round DPR-2 A/B observations show median GPU changes from −5.3% to −10.4% across Inter and the Japanese showcase on both backends. Fixed 32 is calibration rather than a production policy: gzip grows 14.4–21.6%, Slug GPU residency grows 13.0–20.3%, and Japanese WebGPU pairs cross zero. The retained artifact generator, raw runs, exact hashes, and result note make adaptive per-glyph bands the next bounded challenger instead of silently accepting a universal memory trade. A precommitted `{16, 32, 64}` policy targeting at most six mean references per band is rejected before GPU measurement: it escalates too many glyphs to 64, grows gzip by 9.7–30.2%, and grows residency by 8.6–25.0%. Its exact artifacts and glyph-count distributions prevent the failed threshold from being rediscovered. A separately precommitted `{16, 32}` cap preserves all 28 exact quality cells and lowers scalar traversal 2.7–13.5%, but adds 6.5–17.0% gzip and 5.7–14.6% runtime residency. Across 140 alternating DPR-2 runs, DotGothic16 regresses 14.9% on WebGPU; the Noto CJK WebGPU signal crosses zero and its WebGL2 median reaches only −3.5%. The complete dual-backend guard therefore rejects the universal capped policy.

Six authenticated full-font fixtures cover sans, serif, script, Arabic, Devanagari, and Japanese stress. A seventh, frozen Noto Sans CJK JP subset covers only the authored Advanced Shaping Japanese corpus so the visual default uses a conventional sans rather than DotGothic16's intentional pixel style. Its source is `38,092 B`; its Bitmap GLB is `65,996 B` on one page; and its MTSDF artifact is `1,044,110 B` gzip / `3,172,756 B` raw / one page / `3,162,112 B` exact padded base-level GPU memory. The full Noto CJK font remains the shaping oracle and Milestone 13 paging target. DotGothic16 remains an explicit full-face raster stress fixture, not the representative CJK visual default. A streaming test authenticates all fourteen artifacts, embedded source hashes, complete fixture-local glyph counts, page totals, and exact padded base-array allocations without rebaking them. The production build emits and links one exact font-notices artifact containing every redistributed license.

Bitmap, MTSDF, and Slug technique modules expose only persistent-scene construction, scene-update contracts, and their own raster metadata. The obsolete standalone preview constructors and their duplicate renderer, RAF, GPU-timer, telemetry, resize, and disposal lifecycles are removed; one source-boundary regression rejects their return.

Canonical font loading is owned exclusively by `workloads/font-assets`. Bitmap atlas, MTSDF configuration, and Slug allocation inspection live beside the corresponding persistent adapter under `techniques`; finite scenes, CPU references, readback normalization, and direct ABI work remain under `benchmark/low-level` and `benchmark/targets`. Generic `renderer` modules own only the persistent host, canvas/view state, activation, telemetry, timing, renderer configuration, and state restoration.

Each runnable example owns one `workloads/<id>/` directory. Its `definition.ts` declares route metadata, controls, font policy, interaction, and Main/Presentation defaults; `scene.ts` is the framework-neutral public `@pmndrs/glyph` and Three.js example. Consumers import the exact file they need rather than routing through workload barrels, and the root catalog only preserves order and lookup. Shared structural contracts live under `workloads/shared`, while comparison-only contracts and registry wiring live under `workloads/comparison`.

The multi-technique retained implementation lives under `surfaces/benchmark/scenes/comparison-workload` and consumes those authored scene factories. It can use only an allowlisted set of generic host, canvas, telemetry, and activation primitives from `renderer`; it cannot create a renderer, animation loop, or GPU timer. Slug performance observations that require an isolated canvas enter through `benchmark/probes/comparison-workload-preview`, which owns one `PersistentRenderHost`, activates the same workload scene, and guarantees host disposal after release. The app and workload rail preserve the literal lazy scene chunk boundary. Keeping this 1,300-line host scene outside `workloads` leaves each workload directory as readable authored content and policy rather than mixing renderer borrowing, telemetry, font transactions, and route activation into the examples.

True product, conformance, and measurement targets remain under `benchmark/targets`. Reusable finite scenes, CPU references, and readback primitives remain under `benchmark/low-level`. The realtime raster comparison is a route-owned retained scene under `surfaces/conformance/scenes`, not a benchmark target.

`app.tsx` is a 37-line route entry with no controller or viewport implementation. `routes/harness-route` supplies the one shared component identity, `controllers/harness-controller` owns the route-independent state machine, and `surfaces/harness` owns renderer-aware layout and scene composition. `surfaces/benchmark/benchmark-surface` dispatches an authored workload to the selected technique, while `comparison-workload-viewport` owns the retained comparison activation, progress, errors, and causal probe attributes. Main and Presentation intentionally render the same `HarnessRoute` component type; separate Main and Presentation wrappers would remount the provider and violate canvas, renderer, and telemetry retention.

The deterministic TSL renderer baseline is an executable conformance target under `benchmark/targets/conformance`, not renderer infrastructure. The latest-value async queue is local to `surfaces/benchmark`, where the three React viewport controllers use it to serialize scene commits and collapse obsolete pending inputs.

The route controller wraps each cold scene in both Suspense and a route-keyed error boundary. Pending assets retain the
loading view; rejected engine, font, or scene work displays the actual failure and reports it through the harness status
instead of remaining indistinguishable from pending work. Changing backend, delivery, technique, font, or workload
remounts that boundary and creates the explicit recovery attempt.

### Benchmark ipsum corpus

The corpus is an executable fixture, not display copy. Its five lines isolate ordinary Latin rhythm, numerals, kerning pairs, punctuation, standard ligature candidates, and compact mathematical notation. Inter must shape every scalar without glyph 0; the renderer rejects the corpus before upload if coverage regresses. Every selectable family receives the identical diagnostic and paragraph source text. The live surface reports source length and missing glyphs, so fixture coverage differences remain visible and comparable instead of being hidden by font-specific copy.

| Lane                | Canonical text                  | Primary signal                                                                                                                               |
| ------------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Latin               | `Lorem ipsum dolor sit amet.`   | Common word rhythm and spacing                                                                                                               |
| Numerals            | `Hamburgefontsiv 0123456789.`   | Mixed round/stem forms and tabular sequence                                                                                                  |
| Kerning             | `AVATAR To Wa Yo — “quotes”.`   | Strong kerning pairs and punctuation                                                                                                         |
| Ligature candidates | `ff fi fl ffi ffl; (brackets).` | Repeated join candidates and spacing; this Inter frame does not itself assert substitution, which belongs to structured shaping conformance. |
| Mathematics         | `x²+y²≈z²; 0≤α≤1; ±×÷∞√∑π→←.`   | Superscripts, Greek, relations, operators, and arrows                                                                                        |

Milestone 7.2 owns a product-facing advanced-shaping showcase over this same rendering path. It makes Arabic joining, Indic reordering, bidi, ligatures and marks, and CJK line breaking visible while paragraph-scale text streams into one stable measure. The showcase loads playing from its empty authored boundary. Play/Pause, Reset, and direct scrubbing provide deterministic transition points for Vitest, Vitexec, and visual evidence without sleeps or timer tolerances. Playback loops at the authored boundary; scrubbing pauses until the user explicitly resumes.

The showcase corpus is an immutable TypeScript discriminated union with exact integer timeline state. Each case now owns a focused conformance sequence and a longer live sequence. Grapheme segmentation keeps combining marks and complex-script clusters intact; seeking does not depend on JavaScript code-unit slicing. The live benchmark exposes edit, play/pause, reset, and scrub controls over the retained public `Text` object. Automatic playback reveals one grapheme on every application animation frame at a stable width, making continuous 60 Hz shaping and layout the default workload on a 60 Hz display rather than throttling updates to a slow typewriter cadence. Bitmap and MSDF center the paragraph measure in both viewport axes while keeping its text start-aligned, so the box has a stable horizontal origin and each line grows naturally before wrapping. Resident updates publish through ordinary Three.js matrix traversal; `Text.ready` is observed only to publish causal probe/telemetry completion and to report genuinely cold or failed preparation, not to make the renderer advance the text. The maintained GPU probe renders every authored case with zero missing glyphs, confirms the fixed anchor and measure, and requires multi-line wrapping; a separate exact conformance matrix deliberately retains its bounded source and historical hashes.

The CI-safe advanced-shaping target derives all 68 finite frames from that same corpus and sends each through the public `Text` object and bitmap batch construction at an explicit 800 CSS-pixel viewport and 16 px font size. Its exact Chromium 149 record covers five cases, 709 laid-out glyphs, 625 rendered instances, 63 draws, zero missing glyphs, 17,362 normalized layout bytes, and composite hash `ae66ee48`; a wrong hash and a missing-glyph mutation are negative controls. The three recorded 8.5–11.3 ms durations describe this machine's end-to-end conformance execution only. They are neither live renderer costs nor portability thresholds. Hardware GPU pixels remain owned by the exact bitmap readback lane, while the admitted Vitexec product probe proves that each authenticated showcase fixture reaches the live WebGPU canvas.

The foundation closure gate executes 111 Vitest cases and 16 isolated headless Chromium targets from the current
manifest, including forced-WebGL2 Bitmap/MTSDF/Slug, conformance, source-outline, React reconciliation, Worker fallback,
paragraph contracts, advanced shaping, and rich spans. A package-owned live Paragraph Stress timing run retains 11,510
glyphs in one draw at 121 RAF FPS: frame p95 is 8.66 ms, renderer submission median/p95 is 0.405/0.905 ms, and the public
text update-and-measure median/p95 is 5.725/7.405 ms. This attributes the remaining live CPU cost to text preparation
rather than GPU submission; it is one local observation, not a portable budget guarantee.

The retained bidi/policy/UIKit and full CJK paragraph contracts again have executable generators. Both use the public
Rust-plan `Text` API, keep each multi-width paragraph resident, and run in deterministic `--check` mode from the ordinary
benchmark test and bake-fixture gate. Historical measurements produced before the f32 ABI retain their original numeric
literal only when the regenerated public value is exactly f32-equivalent. D-359's outward publication deliberately
re-derived the UIKit content height and unconstrained Japanese CJK width; the UIKit seam now checks its retained public
exact-height result directly. Any material number, layout array, hash, identity, call contract, or document-shape change
still fails generation.

The separate live performance observation runs the human WebGPU surface at explicit 1× DPR on Chromium 149 and an Apple `metal-3` adapter. Each paragraph-scale script lane must settle its exact authored state with zero missing glyphs and then publish twelve causal FPS and GPU-report intervals; there are no sleeps or timing thresholds. The refreshed run observed 119.46–120.16 FPS, 0.2–0.3 ms median CPU submission, 0.3–0.5 ms CPU P95, 0.679–3.457 ms median GPU time, and 3.261–5.033 ms GPU P95 across 112–278 glyphs and one to fifteen draws. Initial public `Text` readiness was 7.2–22.0 ms and total startup 17.0–122.9 ms; the first cold Inter fetch dominates the high end. `Text.ready` includes shaping, paragraph layout, and bitmap-batch publication, so it is not mislabeled as a pure shape call; the dedicated HarfRust target owns that narrower metric. These machine observations are authenticated evidence, not cross-device budgets.

The package-size lane measures the item 8.1 MTSDF kernel separately from the coverage-capable item 8.6 baker and every initial browser or unrelated raster graph. The validated generator host is 11,543 raw, 8,466 minified, 2,658 gzip, and 2,364 Brotli bytes; the corrected optimized scalar kernel is 52,633 raw, 23,115 gzip, and 19,660 Brotli bytes. The complete MTSDF baker adds Fontations, bounded face-resolved coverage, and artifact packaging behind the optional subpath and measures 552,025 raw, 215,030 gzip, and 168,758 Brotli Wasm bytes plus a 26,940 raw / 19,117 minified / 5,530 gzip / 4,908 Brotli host. The Bitmap baker with the same coverage contract measures 626,940 raw, 234,735 gzip, and 180,503 Brotli Wasm bytes. The private TypeScript diagnostic entry is neither packed nor reachable from production graphs, and Rust profiling remains a non-default feature; the size lane rejects diagnostic code in shipped baker graphs and profiling/timing Wasm boundaries. The complete recovered batching branch moves exact remote main's browser-core graph from 326,939 / 318,913 / 80,421 / 67,034 to 330,873 raw / 322,816 minified / 81,361 gzip / 67,647 Brotli bytes. Three's complete adapter moves from 503,418 / 492,138 / 124,178 / 102,105 to 509,077 / 497,748 / 125,445 / 102,981. The shaper Wasm moves from 1,195,483 raw / 465,801 gzip / 363,306 Brotli to 1,197,589 / 466,385 / 362,294. Baker hosts and Wasm artifacts remain byte-identical. The internal Labs `mtsdf-generator` suite reports compile, initialization, initialized-plus-corpus, and retained-generator observations only after all seven independent oracle hashes pass; it is generator evidence, not frame-rendering performance. Rejected SIMD variant reports remain historical decision evidence rather than maintained browser capture workflows.

Inter and Amiri retain their established roles. A pinned static Noto Sans Devanagari face adds the Indic lane without weakening the baker's explicit variable-font rejection. Advanced Shaping recommends a script-appropriate font for each case but exposes every baked fixture so a human can inspect coverage failures instead of having the selection silently locked. The CJK default is a frozen HarfBuzz 13 subset of the authored Noto Sans CJK JP case; DotGothic16 remains available and explicitly labeled as pixel style. The subset is showcase evidence, not an answer to complete CJK distribution: the full 65,535-glyph Noto face remains the authoritative shaping/paragraph oracle and Milestone 13 owns chunked raster paging.

The Japanese showcase subset and the `harfbuzz.json` shaping references are frozen HarfBuzz 13.0.0 output; the repository no longer provisions, builds, or runs any HarfBuzz command-line tool, and CI downloads none. `fixture:japanese-showcase:check` authenticates the committed subset rather than rebuilding it: font size, SHA-256 and source fingerprint against its manifest, license against the source license, the full Noto source against `derivedFrom`, and the Advanced Shaping corpus against `corpusSha256`, so a corpus change fails with a note that the subset cannot be regenerated in-repo. The baker's own preparation subsets the same 74 code points from Noto Sans CJK JP to the same 155 glyphs in 37,440 bytes against the committed 38,092 ([decision](../planning/decisions/cff-subset-outline-table.md)), but as a different file, so the fixture stays frozen. The `benches/fixtures/shaping/*/harfbuzz.json` files can no longer be regenerated in-repo either; `src/benchmark/fixtures.test.ts` still compares them statically with the HarfRust references, and the paragraph contracts keep them as `independentOracle` pointers that `fixture:paragraph-contracts:check` authenticates. [Decision](../planning/decisions/remove-harfbuzz-tools.md).

Cross-renderer pixel checks use Three on WebGPU as the reference, at the same 832×600 camera and fixtures and a default channel tolerance of 8/255. `benchmark:typegpu-parity` compares direct TypeGPU with Three for every scene (MSDF, Slug, Bitmap, flow regions, mixed-format spans, plain and snapped decorations) with no pixel allowed over the tolerance, plus saved captures under `render-reference/typegpu-start` for nine MSDF scenes; a pixel may leave its capture only towards Three. The Bitmap scene has no saved capture: since the TypeGPU Bitmap read became the linear sample Three makes, it equals Three and is held to it alone. Unless `--shader-hash` is passed, the run also reads glyph info back through TypeGPU's callbacks and a Three MSDF material in indexed mode, failing when fewer than 55 glyphs are read, any disagrees with `glyphs()`, or fewer than 600 underline pixels of the Three and TypeGPU texts carry the interpolated decoration index and their line's first-glyph origin. `benchmark:pixi3d-parity` compares PixiJS 3D on WebGPU and WebGL2 with Three for 11 MSDF, 10 Slug and 11 Bitmap scenes, with budgets only where a difference is intended (0.05% for Three's trimmed MSDF effect quads and WebGL Slug edges, 2% for WebGL Bitmap edges). The PixiJS side is published by `app.render()` alone. The page then judges two checks of its own, with no Three frame (`--checks`): `culling` requires a culled frame to equal the unculled one in every pixel with texts crossing each edge of the view, and `lighting` requires default lit text to be lit from its face, dark from behind and under another mesh's shadow, and lit again with `receiveShadow: false`. `--cost` reports, per scene, the GPU draw calls of one frame and the median whole `app.render()` time including the GPU's completion, with every text on screen and off. `benchmark:three-shader-parity` (2026-12-14) draws the same scenes, plus cases for material outputs, direct transforms and glyph info, through Three with the TSL and then the TypeGPU shaders, on WebGPU and on WebGL2, with no pixel allowed over the same tolerance. The scenes, fonts and Three capture of both live in `src/parity-scenes.ts`. No harness compares TypeGPU with PixiJS 3D directly, Three on WebGL2 is never a reference, and CI runs none of the three; CI's `benchmark:v1-bitmap` renders Three only. Both parity harnesses and the v1 Slug proof also hold Slug to MSDF on Inter glyphs whose curve end point is the last texel of a curve row (`src/row-end-coverage.ts`): at most 16 pixels may be lit by only one technique, against a measured 0 or 1 and 6,416 (200 px) or 655 (96 px) when those curves end at the glyph origin.

The browser product also carries the React 19 subpath proofs. A shared registry target mounts public nested `<Text>` through a real React Three Fiber root backed by `WebGPURenderer`, retains one forwarded core object through width reflow and canonical restoration, matches pinned natural/narrow paragraph oracles, verifies two span paints in one draw, and submits a real renderer frame over three deterministic samples. Teardown explicitly disposes that retained paragraph before its target-owned font because R3F defers ordinary host disposal to idle priority; the later host disposal is idempotent. The live pending-resource probe intercepts the exact composed Inter request behind a manually released promise, observes the Suspense fallback before publication, releases the request without a timer, then proves the registered font key and all 2,937 glyphs before deterministic cleanup. The test renderer remains confined to package integration evidence and does not enter the product registry or application dependencies.

The initial deterministic browser probe is admitted with a checked-in record: 100 executions across 10 fresh GPU-friendly Chromium/Vite lifecycles, zero retries/failures, unique causal completion identities, and wrong-expectation plus withheld-completion negative controls. Probe exit status and every parsed lifecycle/environment field are validated before publication. Browser scripts navigate only through DOM readiness and then wait on the product's own completion promise or visible state; they do not use network-idle heuristics. Exact contract comparison rejects non-finite numbers, exotic objects, key-order differences, and missing or additional fields without JSON coercion. The current live probe executes the exact TSL graph on asserted WebGPU and forced WebGL2 backends before paragraph measurement, positioned-layout, bidi/policy, CJK, and mobile Playwright flows. This proves a real GPU shader workload while reserving the rendered-font claim for item 6.1.

Roadmap item 10.3 leaves browser core, every baker host, and every Wasm artifact byte-identical. Relative to the warm-publication baseline, bounded retained capacity adds 5,155 raw / 2,779 minified / 627 gzip / 598 Brotli bytes to the optional Bitmap closure, 6,038 / 3,148 / 778 / 762 to MTSDF, and 9,309 / 4,976 / 1,238 / 1,204 to Slug. A dedicated regression bounds those increments independently from the accumulated pre-coverage baseline. All three remain below the existing absolute 425,000 raw / 325,000 minified / 95,000 gzip / 75,000 Brotli renderer ceilings, so no absolute runtime, baker-host, or Wasm budget changes.

The portable grouped-resource follow-up measures the Three adapter at 581,779 raw / 363,980 minified / 94,281 gzip /
78,517 Brotli bytes and its largest technique runtime graph at 559,969 / 350,423 / 91,290 / 76,152. The corresponding
renderer-neutral core graph shrank to 330,709 / 209,530 / 55,042 / 46,099; TypeGPU remains an external peer.

A successful baked Presentation preload retains one application-lifetime `Font` owner per artifact and exact raster request. Short-lived scenes still acquire and dispose independent ref-counted leases, so switching away cannot evict a warm decode; HMR deterministically releases the retained preload owners. Rejected preloads are evicted immediately so a later request can retry.

The Presentation workload probe checks Billboard labels at its authored density of 100, so its settling predicate holds after switching from Icon Grid.

## Package scripts

`benchmark:renderer-recovery -- --artifact <archive.tgz> --expected-sha256 <sha256> --output <new-directory>`
checks the installed packed package through the default Three renderer without a GPU or timing run. A 1,024-label
Bitmap fixture rejects a warm publication after decoding, proves accepted host bytes remain unchanged, and retries
only at the explicit checkpoint. Prepared queries, borrowed-view expiry and exact cold host output are independent
checks. The cold oracle is left untouched; installed JS/Wasm hashes are checked before and after. This is a CPU
renderer-recovery gate, not browser/GPU lifetime or visual acceptance.

`benchmark:application-memory-observe -- --artifact <archive.tgz> --output <directory>` observes an installed package without timing its workload. Node mode alternates eight 1024-label scene publications and checks final output against independent cold controls; browser mode forwards the existing command after `--`. Darwin physical-footprint evidence records complete non-atomic process-family sweeps. Checkpoint JS heap, RSS, Wasm capacity and process-family footprint are distinct views, never a sum or an exact simultaneous peak. Failure paths retain original command errors and observations, terminate known descendants, and remove temporary consumers only after cleanup is proved. Unknown surviving identities retain the consumer for inspection.

The retained-upload probe can write an optional `GLYPH_RETAINED_UPLOAD_DELIVERY_PROOF` proof for actual installed entry requests and served Wasm bytes. Its framebuffer digest is a noncryptographic regression oracle, not retained full pixel arrays. Browser cleanup is bounded; partial initialization and shutdown failures retain their original causes. The four-archive [19 October evidence](https://github.com/pmndrs/glyph/blob/8957be42dce88266b8e2753c1b89a6ff02b332d0/benches/reports/held-ropes-local-2026-10-19/README.md) records fixture, memory, delivery and measurement limits.

`pnpm scripts run benchmark:presentation-screenshots` retains one MTSDF screenshot for every verified workload on WebGPU and forced WebGL under the ignored benchmark cache.

`pnpm scripts run benchmark:retained-uploads` runs one multi-color ASCII-rich retained `Text` through WebGPU and forced
WebGL2 in project Chromium. It separates text scheduling and publication time from render submission, counts retained
attribute and PBO-texture upload calls and bytes at Three's common managers, verifies framebuffer readback after content,
count, capacity, draw-topology, and transform changes, and requires unchanged attribute versions. The default candidate
expects version-driven `StreamDrawUsage`; `--usage=dynamic` is the baseline mode. An optional
`GLYPH_RETAINED_UPLOAD_PACKAGE_ROOT` points the same harness at a built installed package. The workflow acquires the shared
performance advisory lock and reports synchronous CPU cadence separately from upload traffic; it does not claim GPU
execution or display-presentation timing. `PORTLESS_URL` optionally overrides the browser origin; without it,
the workflow uses the local server origin. Portless is not a package prerequisite.

| Script  | Purpose                                                                                                                                |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `build` | Build runtime prerequisites once, build the Vite product, and validate font notices.                                                   |
| `check` | Build prerequisites once, then run types, lint, format, tests, and the production build.                                               |
| `test`  | Reuse one prepared build for paragraph fixture checks, Vitest, script tests, headless conformance (on `PORT` when set), and packaging. |
| `dev`   | Build the Glyph package and start the Vite application on `PORT` (default 5273).                                                       |

Run `pnpm scripts list benchmark` from the workspace root to discover current benchmark maintenance workflows.

CPU comparisons use two fresh-process `@pmndrs/labs` lanes. `benchmark:labs-package` installs packed or registry
artifacts and measures the public API; its default smoke suite covers common layout, measurement, style, and retained
publication work. Its `edit-sized` suite isolates first and last same-length, length-changing, and color-only edits in
10-, 100-, and 1,000-label roots, plus batched and interleaved edit-read paths for 100 edits in 100- and 1,000-label
roots. Edits in the larger root are spread across its ordered labels. Untimed glyph snapshots distinguish both edited
outputs and verify untouched labels retain their accepted output. Warm setup and untimed semantic checks surround every
timed mutation. Paired immediate-measurement cases perform the same 100 assignments and `measure()` reads with and
without explicit renderer publication, retaining cold measurement oracles and untouched-label checks. Each cold oracle
performs the same publication boundary as its timed case, because publication can add positioned ink data. Full edited
measurements are compared structurally rather than relying on JSON property order. These semantic
reads are distinct from the placement columns returned by `measureGlyphs()`.
The focused `multi-owner` suite changes three separated labels before one publication in 100- and 1,000-label roots.
Its eight cases pair balanced/unbalanced grow-shrink edits and a space transition with engine and scene publication.
Cold measurement comparisons and unchanged-label glyph snapshots run outside timing. It uses the ordinary public
assignment and publication APIs and is selectable locally, by `benchmark:multi-owner`, or manual CI dispatch.
`measureGlyphs()` queries prepared desired layout independently of renderer publication on the retained pipeline;
the suite inspects it after publication for parity with the older controls.

`benchmark:edit-sized-publication-profile` installs one packed artifact
and optionally substitutes a named shaper Wasm, then emits a CPU profile, timing summary, and manifest for shaping,
gather, render-plan, serialization, allocation, host-JavaScript, and other-Wasm attribution.
The timing summary always includes `elapsedMs.iterations`, the raw chronological complete-callback durations
in milliseconds, and `elapsedMs.p90` alongside its existing mean/p50/p95. The p90 uses this profiler's existing
percentile array-index policy; nearest-rank values in Labs acceptance reports are separate. The output change adds no
timed reads or callback work. The [HELD boundary reconsideration report](https://github.com/pmndrs/glyph/blob/8957be42dce88266b8e2753c1b89a6ff02b332d0/benches/reports/held-boundary-reconsider-local-2026-10-22/README.md)
contains one authenticated frozen 1024 named-Wasm profile pair, its unstable main tail, and portable raw evidence;
it is diagnostic evidence, not a replacement for the fixed seven-family Labs admission.
Its `--case prepared-read --count 100|1000 --boundary preparation|publication` profiles the same 100 scattered
assignments and immediate semantic measurements as the paired Labs cases. Both boundaries use identical edited strings;
only the publication boundary calls `glyph.shape()` after each assignment. Cold measurement oracles and untouched-label
checks run outside the sampled loop. Existing profile cases retain their explicit-publication behavior.
The `multi-owner-balanced` and `multi-owner-unbalanced` profiles use the same three-separated-owner publisher as Labs, with `--count 100|1000 --boundary publication`. Each iteration performs three assignments and one engine publication, without measurement reads. Untimed cold measurements validate the final three labels. These profiles attribute the exact workload; they do not replace elapsed A/B or scene-boundary validation.
The `inter-edit` and `fredoka-edit` profiles share the typing benchmark's matching corpus and font fixture, alternately
inserting/removing one midpoint character at width 600. Both use one typing loop and a fresh final-text measurement
oracle outside profiling. Use `--count 1 --boundary preparation` for assignment plus measurement; `setter` excludes
reads and `publication` adds explicit rendering. Preparation excludes renderer publication.
The `width-reflow` profile uses the existing 22k-glyph paragraph fixture and the Labs width sequence
`420 + iteration / 64`, with one paragraph attached to a real Scene. Preparation reads `measure().glyphCount`;
publication additionally traverses the Scene, including its private publication root. The publication lane asserts
committed output before cold-control queries. A fresh paragraph receives the final width and equivalent read demands,
including optional ink inspection, before complete measurements are compared outside the sampled loop.
The `font-size` profile mirrors the 22k-glyph Labs font-size publication callback: one style assignment at
`12 + iteration / 256`, then Scene traversal and the existing error check, with no timed measurement. It requires
`--count 1 --boundary setter|publication`; preparation is rejected because it would introduce a read absent from that
workload. Warmups continue the same progression; the report retains their count, final font size and ordered timed
callback durations. It does not claim the Labs warmup schedule is identical. After capture, a cold paragraph at the
final size is published and both owners demand glyph metadata before full measurement and placement comparison.
Cross-mount stable IDs, font handles and the outline callback are excluded from placement equality; positioned columns
remain checked. This profile attributes a saved tail concern; absence of that tail in a diagnostic capture does not
clear the earlier full-suite result.
A standalone TextGroup matrix traversal is not a semantic publication fence; legacy rows using only that traversal
must not be interpreted as publication performance. Profiles are attribution evidence, not statistical release comparisons.
The common-operation and 22k-paragraph publication cases now mount through the shared `createPublishedParagraph`
fixture, traverse its Scene, and assert committed edit state outside the timed loop. Measurement-only and cached-read
fixtures retain their detached setup. Historical timings from the corrected publication cases require fresh runs of
both artifacts; they cannot be reused as equivalent workloads. Cold paragraph publication and the 1024-Text batch
now traverse real Scenes too. The cold first-edit case applies the edit before the first Scene publication. Cold cases
capture committed status before disposal and assert it after timing; the batch checks every Text after timing.
The shared detached paragraph fixture remains unchanged for measurement-only and cached-read workloads.
Visibility-toggle validation restores the group after timing when the calibration-selected call count leaves it hidden;
the retained-draw checks do not assume an even number of timed toggles.
`benchmark:labs-internal` is reserved for workspace-only implementation experiments that cannot ship in
the package artifact. Its `engine` suite preserves the raw retained-engine invalidation classes across selectable Bitmap,
MTSDF, and Slug artifacts and Latin, bidi, and CJK corpora. Its `kernel` suite measures the scalar,
compiler-vectorized, and explicit-SIMD artifacts at 22k and 86k target scales, preserving exact output-hash and
no-warm-memory-growth checks outside the timed region. Its `mtsdf-generator` suite separately measures Wasm compilation,
host initialization, initialized-plus-corpus work, and retained-generator corpus work while preserving every oracle hash.
Browser frame, GPU, and input-latency observations remain Vitexec or Playwright workflows, while package size and
conformance remain deterministic gates rather than timing benchmarks.

The installed-package publication suite includes warm retained-label normalization, framework-shaped formatted-flow
updates, TypeGPU position-only updates, and raw trailing-span changes; framework components are timed by `adapters`. The batch suite also toggles
one authored boundary containing 1,000 retained labels. Each case warms once before its timed yield and checks its
semantic result afterward with package-owned counts, encoded bytes,
borrowed glyph checksums, or draw topology. Compatibility probes and old-canary adapters run once during fixture setup;
candidate-only helpers are required before timing begins.

| Need                                  | Command                                                                                                                 |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Common installed-package signal       | `pnpm scripts run benchmark:labs-package -- --candidate <package-or-tgz>`                                               |
| Focused/full installed-package signal | add `--suite <name>` for any suite listed above (for example `edit-sized`, `assignment`, `adapters`), or `--suite full` |
| Edit-sized stage profile              | `pnpm scripts run benchmark:edit-sized-publication-profile -- --artifact <tgz> [--wasm <named-wasm>] --case <case>`     |
| Raw retained-engine signal            | `pnpm scripts run benchmark:labs-internal -- --suite <engine-case>`                                                     |
| Kernel signal                         | build with `glyph:kernel-lab-build`, then select `kernel`, `pack`, `break`, or `bidi`                                   |
| Generator signal                      | `pnpm scripts run benchmark:labs-internal -- --suite mtsdf-generator`                                                   |
| Browser/GPU/frame signal              | select the maintained `benchmark:*` or `glyph:kernel-lab-browser` workflow from the index                               |

Both Labs runners inspect the saved result and fail on an empty selection or any recorded benchmark-body error; Labs
0.9.0 can otherwise print such an error and still exit zero. Generator fixture scripts may print elapsed progress while
writing authenticated fixtures, but those wall-clock messages are not comparison benchmarks. The MTSDF baker profiler
remains separate because it compares native, direct Wasm, Worker transfer, and peak-memory phases that an in-process Labs
callback cannot represent faithfully.

CI routes the installed-package lane by event. Pull requests default to the four-block `smoke` suite. One
`benchmark:layout`, `benchmark:measure`, `benchmark:glyphs`, `benchmark:publication`, `benchmark:spans`, `benchmark:style`,
`benchmark:batch`, `benchmark:reflow`, `benchmark:stress`, `benchmark:cold`, `benchmark:edit`, or other
`benchmark:<suite>` label naming any runner suite selects that focused eight-block suite;
`benchmark:full` selects the complete matrix and overrides focused labels. Pushes to `main` always run `full`. Manual
dispatch offers every suite except `bulk-1024-profile` and `frontier`, plus an optional `baseline_version`. Set `suite=full` and
`baseline_version=0.1.0` to compare the selected branch's packed package against that exact published release; blank
keeps the canary baseline. When main already has a full result, set `candidate_run_id` to its CI run ID to reuse both
its saved timings and exact package instead of benchmarking main again. Reuse requires matching package SHA-256,
Labs version, suite, block count, CPU model, architecture and Node version; mismatches stop before benchmarking the
baseline. Separate jobs still have machine variability even when those properties match. The Actions job summary and `glyph-package-performance` artifact contain absolute baseline
and candidate timings, deltas, confidence intervals, and cases that cannot be compared. Full release comparisons have
90 minutes for both eight-block package runs. For local reuse, add `--saved-candidate <saved-report-directory>` with that report's exact candidate archive. They are advisory evidence; a green CI job alone does not establish that
performance improved. Record this full comparison against the previous stable release before publishing a release,
and retain its exact source commit and artifact identities with the release notes.

The summary excludes workloads whose saved Labs plans use different timing modes (batched versus single-call).
Candidate block medians resolve truncated-name collisions when a sibling workload was skipped; ambiguous identities
remain truncated and excluded from verdicts rather than receiving another workload's name. `benchmark:labs-summary -- <report-directory>` rebuilds
Markdown from preserved results without rerunning timings or changing their manifest. Report paths are relative to
`benches/`, matching the package Labs workflow.
They remain listed as skipped with a timing-mode mismatch reason, rather than entering regression counts or plots.
Raw comparison artifacts are preserved for inspection.

Locally, use `pnpm scripts run benchmark:labs-package -- --baseline @pmndrs/glyph@0.1.0 --candidate <exact-package.tgz>
--suite full --blocks 8 --output <report-directory>`. This runs the same harness against both installed packages; it
does not build workspace source. Report individual workloads and absolute changes rather than averaging unrelated
benchmark percentages into one overall speedup. This routing changes only the installed-package timing report;
correctness, browser, payload, and conformance lanes retain their own workflows.

The `@glyphs` suite also times glyph outlines (`labs/package/outlines.bench.ts`): `glyphs()` after a text change on Inter
baked with outlines, beside the same paragraph on the plain font in `inspection.bench.ts`, and reading every outline from
an unchanged copy. Labs times synchronous work only, so the decode at font load is recorded in the package reference. The
fixture registers these benches only when the package under test has `outlineAt()`, so a baseline without outlines
reports them as missing instead of timing a plain font under their names.

The 0.1.0 export cleanup removes raw ABI re-exports from the baker size entries. The regenerated package-size report
records the supported consumer surface, including the root format move. Relative to the original pre-cleanup build,
core grows by 217 gzip bytes, while the TypeGPU integrations shrink by 2,003 and 3,074 bytes. Wasm artifacts are
byte-identical. Direct named-import comparisons
separately prove that the root format move retains no additional modules or emitted assets.

The size lane is also a package-graph gate. Its consumer builds inspect emitted module membership rather than relying only on source text or byte totals: the browser-core entry must retain runtime baking as a dynamic chunk while excluding React, bitmap rendering, Node hosts, the Worker, the validator implementation, and portable-baker hosts from its initial graph. The lightweight shared version contract remains intentionally present. These assertions run for both readable and minified builds before size evidence is accepted.

The browser-import tooling test transforms the emitted diagnostics gate through Vite's development server with custom modes and through a development-mode Vite library build. It checks that serving replaces `NODE_ENV` and enables diagnostics, while the library output remains safe as native ESM without `process`.

The V0 autoresearch baseline is a fail-closed control artifact, not an active optimizer. Its generated evidence list authenticates the current package sizes, admitted harness, shaping, paragraph, bidi, CJK, and advanced-shaping conformance records at the exact root toolchain pins. A discriminated campaign state remains `disabled`; tests reject malformed evidence and prove that an enabled manifest cannot cross the campaign guard without a later explicit maintainer decision.

The packed-consumer lane packs the built Glyph package into an isolated Vite application and executes
`@pmndrs/glyph/runtime-bake` through the installed module Worker in Chromium. Its offline dependency manifest pins
`suspend-react`'s required React peer to the exact workspace-tested version already provisioned by the frozen lock;
installed-package Labs shares this core dependency manifest and adds its Three/TypeGPU peers. A tooling test checks the
React pin against the installed workspace version, preventing a stale manual pin when the renderer catalog changes.
The install remains offline, with automatic peer installation disabled and no retry or online fallback. Canonical Inter must match the fixture manifest's exact
artifact byte count and SHA-256. This closes the gap between source-workspace Worker evidence and what an installed
consumer actually resolves. The explicit `--artifact`, `--expected-sha256`, and `--output` mode verifies a frozen archive and every installed JS/Wasm member before launching. It authenticates the actual font-baker Wasm response before the short-lived Worker retires, checks required JS delivery and all observed installed-module status, and binds Portless responses to the owned Vite instance. This workload exercises runtime baking and font loading; it does not exercise the shaper.

The presentation workload probe can use an authenticated installed archive through the complete archive environment tuple. Workspace Glyph fallbacks and partial archive configuration fail. Its optional editorial capture pauses the existing workload, waits for the paused configuration and later rendered-frame count, and records browser-composited PNG/RGBA evidence with the archive, fixture, viewport, backend and source identities. Scene-only capture temporarily disables visibility transitions and hides overlapping DOM, restoring both inline values and priorities afterward. Only after saving the PNG does it query the live camera, obstacle, flow, measurements and glyph positions; the producer must match the captured revision and configuration. Geometry differences are reported separately from stable IDs and handles. `benchmark:editorial-hero-pixels` compares independently installed candidate and cold-main captures against explicit expected archive digests, requires the same fixed scenario, and fails any decoded pixel difference. This complements the retained-upload GPU readback proof; a composited screenshot is not labeled direct GPU completion or a semantic oracle.

`benchmark:dense-browser-timing -- --artifact ABS --expected-sha256 HEX --output ABS` compares 512 and 1,024 labels within one authenticated installed archive on Chromium WebGPU and WebGL2. Both counts use the same text, bitmap font, grid, camera and viewport. The fixed protocol collects eight alternating-order blocks of 16 samples after 20 warmups per count. Each sample measures all setters through one ordinary canvas render, observing the existing scene traversal without inserting another publication. The receipt retains raw paired samples, complete CPU and phase percentiles, block medians, callback intervals and active renderer device details. Callback intervals crossing counts remain in raw data but are excluded from count-specific pacing summaries. CPU submission and rAF pacing are not GPU execution or displayed-frame completion. Independent cold readback and saved canvas PNG validation run outside timing. Archive/member/served-entry/fixture authentication, failure receipts and independent cleanup apply; `PORTLESS_URL` optionally overrides the local loopback origin. This matched diagnostic does not replace the fixed seven-family package matrix.

`benchmark:labs-spike-diagnostic -- --artifact ABS --expected-sha256 HEX --output ABS-directory` traces the exact archived-package rewrite-512 callback through a hash-pinned copy of Labs 0.9.0. It leaves installed Labs untouched and alternates eight fresh-process blocks per arm: the stock untimed call and 20 additional untimed calls. Every block replays the saved 20-sample single-call plan, including the first block; it does not reproduce the original pilot or time-budget stop. Chronological untrimmed sample and callback ledgers record elapsed time, process CPU, context switches and observed GC events, then prove that the existing Labs trim reproduces the retained samples. CPU counters include the entire child process and may include runtime background threads; the added trace records no memory. Legacy Labs heap fields are preserved only as excluded raw runner output. The output preserves original and instrumented source, exact diffs, identities and failures. Trace overhead makes all timings diagnostic only. If the high regime does not recur, the cause remains unresolved; the diagnostic never replaces the original matrix.

The `glyph:kernel-lab-browser` workflow runs the package-owned scalar, compiler-vectorized, and selected hybrid shaper
artifacts in the project-pinned Chromium from a trustworthy loopback origin. It consumes the same captured 25,515- and
100,602-glyph typed arrays as the Node workflow and fails before timing unless every artifact reproduces the scalar
horizontal, vertical, partial-tail, and unaligned hashes. The current Chromium 149 run executed the SIMD artifact,
observed no warm memory growth, and supports the 64-cluster choice: at 100,602 glyphs its selected-hybrid p95 was 0.01875
ms versus 0.0625 ms scalar for chunk summaries, 0.009375 versus 0.053125 ms for break masks, and 0.0125 versus 0.04375
ms for bidi masks. The same run executes the production validated-policy interpreter over a representative 17-operation
program and includes its F32×4, U32, and U16 buffers in the scalar/auto/SIMD byte-identity gate. At 25,515 glyphs,
explicit SIMD measures 0.438 ms p95 versus 1.113 ms scalar; at 100,602 it measures 1.750 versus 4.350 ms. Browser timer
quantization is visible in those figures, so the internal Labs kernel suite supplies finer fresh-process candidate
ranking while Chromium supplies the independent engine-admission check.

The bidi transition-scan lane records three named inputs. `transitionScanX*` uses the captured resolved levels, but the
current captured corpus is pure LTR Latin and therefore resolves to the same all-zero levels as the explicit
`transitionUniformX*` control; no natural mixed-direction corpus is measured yet. `transitionMixedX*` is an adversarial
synthetic short-run sequence and is the run's only non-uniform input. On the recorded Darwin arm64 Node run, the
production one-block SIMD scan reduced the captured
25,515-glyph median from 0.00828 ms scalar to 0.00128 ms and the 100,602-glyph median from 0.03262 ms to 0.00484 ms;
the uniform lane necessarily reproduced it within timing noise. The adversarial mixed lane originally regressed from
0.01062 ms to 0.04718 ms and from 0.04286 ms to 0.18971 ms respectively. Production now checks a four-level scalar
prefix before entering the Wasm SIMD scan. The final 100,602-glyph browser run measured the mixed lane at 0.0406 ms for
both explicit SIMD and compiler-auto variants, the uniform lane at 0.003125 ms explicit versus 0.03125 ms auto, and the
representative policy codec at 1.350 ms explicit versus 3.3625 ms auto. Native scalar/auto/explicit hashes and browser
aligned/unaligned hashes remain identical, with no warm memory growth. The prefix is compiled only for the Wasm SIMD
feature, so native scalar and auto-vectorized artifacts keep their original loop. These host-local measurements are
admission evidence, not a portability claim; a natural bidi-bearing corpus remains required before making a broader
claim.

The bake-host report separates the consumer phases without timing conformance work. Each offline sample creates a fresh Wasm baker and records initialization plus first bake as cold, then records a second bake on that instance as warm. Each isolated Chromium context queues two requests onto one Worker: first completion contains Worker/Wasm startup plus its bake, while the interval to second completion is the warm reused-instance bake. Three captured arm64/Chromium 149 samples preserve complete artifact parity; medians were 4.16 ms cold / 2.94 ms warm offline and 21.70 ms cold / 3.50 ms warm in the Worker. These are observations, not cross-host thresholds.

A released scene leaves the provider-owned canvas attached with its last complete frame while its replacement effect activates, avoiding a detach/reparent flash; provider teardown or removal of the owning anchor remains the detach boundary. The continuity probe requires the same connected canvas and exactly one renderer through explicit DPR 2→1→2 and Bitmap→MTSDF→Bitmap handoffs.

The finite MTSDF and Slug product scenes require four compatible public `Text` objects to collapse into exactly one
root draw. Their validation rejects the former per-`Text` draw model as a batching regression while separately proving
visible pixels, transforms, effects, and technique-specific resources.

The React reconciliation target inspects renderer-owned batches from the R3F `Scene`, not from its retained `Text`
placeholder. This preserves the public ownership contract: React retains desired state and hierarchy on `Text`, while
the selected handle root owns the sibling publication object and its physical meshes.

Advanced Shaping advances each authored frame through one complete `Scene` traversal. Updating a retained `Text`
directly is only the cheap host-transform path; the root publication-object traversal owns the single global `glyph.shape()`
publication and renderer synchronization boundary.

The [benchmark plan](../planning/benchmark-plan.md) owns target admission, correctness-before-timing, and product-E2E requirements.[^benchmark-plan]

[^benchmark-plan]: Local GPU evidence supplements rather than replaces deterministic CI-safe checks.

[^slug-external-render-parity-evidence]: The retained Chromium 149 record authenticates all five generated files, exact source kinds and request counts, equal embedded/external work, and equal framebuffer identities on both renderer backends.

[^raster-technique-compare-workflow]: The focused workflow serially launches the ordinary headless runner for the MTSDF and Slug sampling targets on both renderer backends.

[^slug-outline-research]: The planning concept keeps rejected outline evidence separate from the current benchmark capability contract.

The workflow index also discovers `apps/typegpu-hello-world/scripts`, exposing `typegpu:dev` and `typegpu:live-check`,
and the four feature tours' `apps/{typegpu,pixi3d,r3f,tres}-feature-tour/scripts`, exposing `<name>:tour:dev` and
`<name>:tour:live-check` for each; it further indexes `.agents/scripts`, the Open Knowledge Format skill's scripts,
`.githooks`, `benches/vitexec` and `packages/glyph/scripts`.

The retained paragraph timing probes expose publication generation, patch count, write bytes, and per-buffer patch ranges
beside wall time. The maintained 420↔434 active-resize, measurement, and adoption cases require a real break-changing
publication, so equivalent-width no-ops cannot be misreported as reflow speed. Comparison scenes additionally assert that
the LayoutRun placement candidate preserves the baseline primitive and draw topology.

The `benchmark:v1-bitmap` workflow accepts `--typegpu` to run its WebGPU and WebGL2 proofs with `/three/typegpu`. Benchmark URLs may select that config with `shaders=typegpu`; the default remains native TSL through `/three`.

`benchmark:unit` runs Vitest without rebuilding runtime packages and accepts test-file filters. Package-size evidence covers
the application-facing renderer boundaries rather than maintaining a second matrix for their shader modules:
native `/three`, optional TypeGPU-backed `/three/typegpu`, direct `/typegpu`, and `/pixi3d` (with `@pixi/3d` and
`pixi.js` external, and its `/pixi3d/react` binding excluded from the initial closure). With optional peers external,
`/three/typegpu` measures 609,736 raw / 596,546 minified / 136,568 gzip / 112,065 Brotli, while `/typegpu` measures
221,958 / 219,098 / 41,382 / 35,132. Package and graph tests separately prove every shader barrel resolves,
tree-shakes, preserves optional peer isolation, and cannot expose private deep implementation paths.

The shared package Labs fixture adapts an older installed canary's `breakApart` to `split` once before timing.
The package publishes only the renamed method; the adapter belongs to the comparison harness.
The glyph suite times edits followed by an independent copy of one label in roots of 1 and 1,000 labels.
A setup probe identifies packages requiring source publication before the synchronous copy; that required traversal is
timed for those packages, while query-first packages copy prepared state directly. This compares delivering the same
current eight-character copy, including disposal, rather than claiming publication and query are identical operations.

Package-size CI retains a measured main artifact named for its exact commit SHA. Pull requests reuse only matching,
unexpired artifacts from the repository's main branch; the envelope and measured gzip values are checked before
comparison. A missing or unavailable artifact falls back to building and measuring the exact base checkout. Invalid
artifact contents fail visibly. `benchmark:package-size -- --output=<path>` prints measurements and can save an external
report; it does not refresh the release display snapshot. `release:size:generate` remains the deliberate snapshot writer.
This is a reporting cache, with no restored size ceilings or snapshot freshness gate. The compact report embeds matching 12px SVG arrows from
`.github/assets/package-size`: red/up for increases and green/down for decreases, after each percentage. CI pins
LFS media image URLs to the PR head repository and commit so fork assets and historical reports resolve correctly. Sub-rounding
changes display `<0.01%` with their direction rather than appearing unchanged. Equal byte counts remain `0%`, and a
missing baseline remains `new`.

The installed-package browser consumer rejects requests whose URLs contain `fingerprint`, proving Worker baking and Bitmap font loading under that filename filter. A deliberate blocked request is the negative control; all real load requests must remain unblocked. Portless HTTPS origin detection is optional so the workflow remains portable.

The shared Bitmap/MTSDF/Slug detached raster proof creates its copy before the source first renders and asserts that
the source remains pending. It then pixel-compares that independent copy with ordinary source publication and with
an immediate original-matrix write, on WebGPU and WebGL2; decorations and parent transforms participate.

Keep generated benchmark runs in the ignored `benches/reports/` output directory and generated audits in
`.agents/reports/`. Preserve summaries and links to archived evidence in the relevant maintained documentation.
The October 16 HELD archive records comparison summaries, manifests, absolute p50/p95 rows, source-gate hashes and their artifact and timing qualifications for the frozen candidate. [October 16 HELD benchmark evidence](https://github.com/pmndrs/glyph/tree/8957be42dce88266b8e2753c1b89a6ff02b332d0/benches/reports/held-ropes-2026-10-16).
