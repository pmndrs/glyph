---
type: Research
title: MTSDF generator admission
description: Records the concluded dependency admission and the evidence required for the repository-owned Milestone 8 generator.
tags: [rust, wasm, msdf, mtsdf, quality, fuzzing]
sources:
  - id: klyff-msdf
    resource: https://docs.rs/klyff_msdf/0.1.3/klyff_msdf/
    title: klyff_msdf 0.1.3 documentation
  - id: klyff-source
    resource: https://codeberg.org/SnailBionicLab/klyff
    title: Klyff source repository
  - id: native-msdfgen
    resource: https://github.com/Chlumsky/msdfgen
    title: Chlumsky msdfgen
  - id: rust-msdfgen-bindings
    resource: https://docs.rs/msdfgen/0.2.1/msdfgen/
    title: Rust msdfgen 0.2.1 bindings
  - id: oxitext-sdf
    resource: https://docs.rs/oxitext-sdf/0.2.0/oxitext_sdf/
    title: oxitext-sdf 0.2.0 documentation
generated:
  by: openai-codex/gpt-5.6
  at: '2026-08-15T15:53:27Z'
---

# MTSDF generator admission

Status: 🟢 dependency admission is concluded: the production generator is repository-owned; no reviewed generator is accepted as a product dependency.

Milestone 8 needs deterministic linear RGBA8 MTSDF bytes from maintained font outlines in `wasm32-unknown-unknown`. The shipped baker must remain package-owned and platform-independent. A native implementation may serve as an independent oracle, but cannot silently become a browser dependency or a platform-binary release matrix.

## Candidate assessment

| Candidate                     | Strengths                                                                                                                                       | Admission blockers                                                                                                                                                                                                                                                                                                       | Role                                               |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| `klyff_msdf` 0.1.3            | MIT metadata; pure Rust; direct CPU MTSDF generation; optional Skrifa and WGPU features; reusable allocation owner                              | Published core uses `std`; default feature selects Skrifa 0.40 rather than the repository's 0.45 line; public threshold setter asserts; intersecting-outline cleanup can panic, always constructs a diagnostic string, and flattens split quadratics to lines; the audited crate archive omits a standalone license file | Design reference and differential evidence only    |
| Rust `msdfgen` 0.2.1 bindings | Safe high-level API over the established implementation; error correction and estimation APIs                                                   | Ships C++ FFI through `msdfgen-sys`; native build/runtime surface conflicts with the Rust-only, platform-independent Wasm baker and creates an additional font-parser path                                                                                                                                               | Rejected as product dependency                     |
| `oxitext-sdf` 0.2.0           | Apache-2.0; pure-Rust MTSDF and atlas APIs                                                                                                      | Pulls a separate OxiText/`ttf-parser`/Rayon stack, duplicates existing Fontations ownership, and has no demonstrated `no_std` or small Wasm profile                                                                                                                                                                      | Rejected for current package boundary              |
| Chlumsky `msdfgen`            | MIT; canonical MTSDF behavior, exact curve-distance selectors, overlap combination, error correction, test rendering, and mature outline corpus | C++/native toolchain and platform matrix                                                                                                                                                                                                                                                                                 | Pinned test-only quality oracle and port reference |

The audited crates.io archive for `klyff_msdf` 0.1.3 has SHA-256 `ba670d53fac1c079f354bef3af3b18e6b29165a63c8ac14f871c6e725c1de235`. The audit used the exact published archive, not a moving repository branch.

The independent oracle is Chlumsky `msdfgen` 1.13.0 at tag `v1.13`, commit `1874bcf7d9624ccc85b4bc9a85d78116f690f35b`; its source archive has SHA-256 `93cd1ad8918c1a78c5c96e82d4f4c77f0eb86c2e7e8579a0967e54196c4b7167`. `@pmndrs/glyph` provisioned only the dependency-free core and standalone shape-description tool under its ignored package cache, with font, FreeType, PNG, SVG, Skia, OpenMP, vcpkg, installation, and shared-library features disabled. That native executable was test infrastructure, never a package file, runtime dependency, browser artifact, or platform release. Its provisioning script, oracle corpus binary and checked oracle evidence have since been removed; no repository check builds or runs `msdfgen`.

The non-shipping admission harness now links the repository-owned core with default features disabled. Its compiled dependency tree contains neither Skrifa, `ttf-parser`, nor WGPU, and optimized `wasm32-unknown-unknown` imports no host or WASI function. A deterministic 40×40 synthetic MTSDF fixture has FNV-1a identity `e2a5a9a1`. At Rust 1.97.1 and Binaryen 129, the owned core plus admission export measures 76,822 raw bytes, 69,736 optimized bytes (68.1 KiB), 30,418 gzip bytes (29.7 KiB), and 25,717 Brotli bytes (25.1 KiB).

The package-owned native-oracle corpus sends one command stream and explicit pixel-center framing to both engines; native auto-framing is forbidden. At a 32×32 inner region, four-pixel padding, and one-em distance range, ordinary, acute-corner, overlapping-contour, self-intersection, quadratic, cubic, and counter fixtures all have zero coverage mismatches. The RGB selector now follows msdfgen's contour-neighbor perpendicular-distance domains while alpha remains true signed distance, and RGBA8 conversion follows msdfgen's hardware-matching half-down rule. Candidate-versus-native alpha mean absolute error is zero in all seven cases; median mean absolute error is zero in four cases and at most 0.003 bytes in the remaining three, with maximum median error at most two bytes. A focused magnified-corner regression proves that RGB reconstructs a square corner while true-distance alpha remains intentionally radial. Contour-aware overlap combination and a nonzero-fill sign-correction pass retain the self-intersection result without removing or weakening the fixture. Empty and provider-malformed outlines return structured errors, and a changed-alpha negative control proves the comparison observes mutated bytes. The checked evidence embedded the pinned native bytes so CI could rerun the Rust candidate without provisioning a host binary; that evidence and its check were later removed in favour of the fill-based ground truth below.

The Fontations adapter generates 2,915 drawable Inter 4.1 glyphs, rejects 22 empty or invalid-bound glyph records without panic, and returns checksum `3233904205` identically across one cold and five warm passes. The scalar oracle measured 40.196 seconds at the warm median on the recorded local arm64 run. That observation is a performance baseline, not a portability threshold or an acceptable final baker result. A deterministic 1,000-run cargo-fuzz smoke covers bounded outline command mutation with 44 MiB peak reported RSS.

## Concluded ownership decision

The Klyff audit proved a viable Wasm size and exposed useful data-oriented mechanisms, but hardening crossed the geometry kernel's correctness boundary. The repository would have to co-own its panic model, degenerate-curve termination, self-intersection signs, allocation behavior, and Fontations integration. The permanent product boundary therefore owns a purpose-built Rust port rather than pinning a patched dependency or copying an external crate.

The implementation may retain proven ideas—reusable scratch ownership, SoA edge traversal, compact distance values, and deterministic fixtures—but its types, API, limits, error model, curve policy, data layout, and control flow follow this repository's standards. Native `msdfgen` 1.13 remains the algorithm reference; it is no longer run as an executable oracle. The [generation research](mtsdf-generation-research.md) records the literature, reviewed libraries, license evidence, owned boundary, and SIMD hypotheses.

The shipped core must remain `no_std + alloc`, accept the package-selected allocator, expose typed failures without panic recovery, reuse bounded scratch storage, and connect to JavaScript through the same generated C ABI/JSON contract and direct Wasm memory access as the existing bakers. It does not acquire a second font parser, atlas owner, container writer, Worker abstraction, or binding generator.

The owned boundary now separates those responsibilities concretely: `mtsdf-core` contains only geometry and reusable allocation-backed scratch, while `mtsdf-baker` owns the package-selected dynamic Talc allocator, the generated contract, and the direct-memory C ABI. Its fixed request header points at fixed-size move/line/quadratic/cubic/close records in the same allocation. The Wasm validates exact request length and command framing before outline construction, returns status codes rather than crossing the ABI with Rust errors, and lends its RGBA8 result until the next generation call. A separate checked transform lets the fixed baker quantize bounds to a global plane grid and declare one distance range without changing the exact legacy oracle path. The generated-contract command is named `generate-mtsdf-abi` for the artifact it produces. A feature-minimal admission build produces the optimized generator Wasm and JSON contract for reproducible evidence; the package publishes one full baker module containing the same kernel instead of duplicating a standalone generator resource. A dependency-free TypeScript host validates both contract and requests, copies borrowed output, and releases every request transactionally. Seven native-oracle identities plus malformed values, invalid outline state, forged/stale ownership, ABI drift, and output cleanup pass through that host. The feature-minimal zero-import boundary is 69,736 bytes, 30,418 gzip bytes, and 25,717 Brotli bytes; its host is 8,466 minified and 2,364 Brotli bytes.

## Error-correction protection

The owned port carried msdfgen's correction stencils but not its protection stencils. msdfgen's
default `EDGE_PRIORITY` mode calls `protectCorners` and `protectEdges` before it looks for
interpolation artifacts; the port called neither. Unprotected, that scan over-fires, so residual
artifacts remained and a second stage was added that flattened RGB to the true-distance alpha
wherever `median(rgb)` and `alpha` disagreed about inside/outside.

That stage broke the format's own contract. In MTSDF the alpha channel is a passenger carried for
effects, and the reference implementation never reads it while correcting:
`MSDFErrorCorrection::apply` writes channels 0..2 only. Coupling RGB to alpha also destroyed the
mechanism the multi-channel encoding exists for, because the median disagreeing with the true
distance at a corner is exactly how a sharp corner is reconstructed from a rounded field.

Both protection stencils are now ported and the compensating stage is removed. Reconstructed
coverage is measured against an independent scanline rasterization of the same outline, exact in x
and subsampled sixteen times per row in y, decoded exactly as the production fragment graph decodes
it. Counting samples whose coverage misses the reference by more than a quarter for Inter `M`,
against native `msdfgen` on the same outline through the same reconstruction:

| px/em | before | after | native `msdfgen` |
| ----: | -----: | ----: | ---------------: |
|    64 |      2 |     2 |                2 |
|   192 |      5 |     2 |                2 |
|   384 |      9 |     3 |                3 |
|   512 |     31 |     4 |                4 |
|  1024 |     99 |     1 |                1 |

Every figure now matches `msdfgen` exactly, including maximum error to three decimals, and the
scale-dependent growth disappears. Across the four-font corpus the count falls from 1,157 to 956;
Inter alone falls from 161 to 97, fewer than `msdfgen`'s 101 on the same glyphs. On the seven
native-oracle cases the median maximum error against `msdfgen` falls from 2, 1 and 1 byte levels on
the acute-corner, overlapping-contour and complex-counter cases to zero on every case.

A true right-angle corner reconstructs exactly at every scale: Inter `I` records zero over-quarter
samples from 64 to 1024 px/em. The residual on `M` is sub-pixel softness at an acute apex, which is
the genuine limit of a three-channel encoding rather than an atlas-resolution limit.

The native oracle could not observe any of this. Its corpus is framed with a distance range of
1,000 font units over a 32x32 inner region at scale 0.04, which is 40 texels of range; production
bakes 8. Its gates also cover alpha and coverage rather than the median.
`pnpm scripts run glyph:mtsdf-quality:check` is the standing gate against ground truth, and fails
when any glyph's over-quarter count rises more than 35% above its checked-in baseline.

## Admission evidence

Correctness precedes timing:

- fixed RGBA8 bytes for simple, acute-corner, overlapping, self-intersecting, quadratic, cubic, empty, and complex glyphs;
- reconstructed coverage and distance error against pinned native `msdfgen`, including a negative control that proves the comparison observes changed bytes (a closed admission gate; the comparison no longer runs);
- complete Inter generation plus representative Amiri, Devanagari, and CJK outline samples without panic or missing non-empty outlines;
- malformed outline/font unit tests and a nightly cargo-fuzz target over the package boundary;
- exact native/Node/Worker artifact equality through the same C ABI and JSON contract strategy as the existing bakers;
- `wasm32-unknown-unknown` raw/minified/gzip/Brotli size and cold/warm timing with the font parser, MTSDF generator, atlas packer, KTX2 writer, and GLB writer reported separately where possible.

The accepted admission evidence was produced by rebuilding and optimizing the Wasm, executing the synthetic export, inspecting the compiled dependency tree rather than optional lockfile entries, rejecting WGPU and duplicate font parsers, rejecting host imports, and comparing every byte count and hash with the checked-in evidence. The closed experiment runner is no longer an active product gate. Unit and fuzz regressions continue to exercise typed malformed-input and allocation-limit paths; no panic sensor or catch policy remains.

Dependency and generator admission are closed. Milestone 8 can recommend MSDF only after the fixed baker, payload, runtime shader, visual corpus, transforms, effects, and performance gates also close.

The scalar production boundary is integrated. `pnpm scripts run benchmark:labs-internal -- --suite mtsdf-generator`
refuses to publish timing when any of the seven independent candidate SHA-256 identities changes, then separates Wasm
compilation, host initialization, initialized-plus-corpus, and retained-generator corpus samples across fresh processes.
The retained final SIMD decision additionally replayed a Fontations-emitted complete Inter request corpus through scalar,
auto-vectorized, and explicit-four-lane Wasm modules. All three yielded 2,915 generated glyphs, 22 rejected non-rendering
slots, checksum `a5a6aa6e`, and composite SHA-256 `f6381c2f…eef6`. Scalar remained fastest for the bounded seven-case
corpus: 46.462 milliseconds in Node and 47.6 milliseconds in Chromium, versus 47.079/48.1 milliseconds for explicit
SIMD. Scalar therefore remains the single production kernel. The rejected `simd128-experiment`,
`adjacent-texel-tile-experiment`, and `adjacent-texel-simd-experiment` Cargo features were retired from the tree; their
code is archived in the closed, unmerged pull request [pmndrs/glyph#389](https://github.com/pmndrs/glyph/pull/389) (branch
`archive/mtsdf-kernel-experiments`), and `mtsdf-admission/evidence/simd-v0.json` remains the decision record.
