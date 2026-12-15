---
type: Test Plan
title: Tooling and fixtures for the first pipeline
description: Defines the pinned font, text corpus, fixture manifest, oracle tooling, golden updates, and multi-font contract fixtures.
tags: [tooling, fixtures, testing]
sources:
  - id: discovery-sources
    resource: ../../../packages/glyph/src/discovery-source.ts
    title: Compiler-free static source graph
  - id: 'citation-1'
    resource: 'https://github.com/rsms/inter'
    title: 'Inter'
  - id: 'citation-2'
    resource: 'https://github.com/FortAwesome/Font-Awesome'
    title: 'Font Awesome Free'
  - id: 'citation-3'
    resource: 'https://github.com/lucide-icons/lucide'
    title: 'Lucide'
  - id: 'citation-4'
    resource: 'https://github.com/harfbuzz/harfbuzz/tree/main/test'
    title: 'HarfBuzz test suite'
  - id: 'citation-5-1'
    resource: 'https://www.w3.org/TR/css-fonts-4/'
    title: 'CSS Fonts Module Level 4'
  - id: 'citation-5-2'
    resource: 'https://www.w3.org/TR/css-text-3/'
    title: 'CSS Text Module Level 3'
  - id: 'citation-6'
    resource: 'https://github.com/KhronosGroup/glTF-Validator'
    title: 'Khronos glTF Validator'
  - id: 'citation-7'
    resource: 'https://github.com/drawcall-ai/vitexec'
    title: 'Vitexec'

generated:
  by: openai-codex/gpt-6
  at: '2026-09-16T22:19:41Z'
---

# Tooling and fixtures for the first pipeline

Status: ✅ first-pipeline source contracts and initial harness admission are pinned
Goal: make one-font results reproducible before expanding implementation surface

## Reference font

Use one statically selected, redistributable OpenType font for the first complete path. Inter Regular is the leading candidate because existing Three Flatland work and fixtures already exercise it, but the exact release file, license text, download source, and SHA-256 hash must be pinned before bytes enter the repository.

| Fixture gate                                | Status | Completion rule                                                                                                                                                                                                                                                   |
| ------------------------------------------- | :----: | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reference family selected                   |   ✅   | Inter Regular 4.1 is the immutable V0 fixture.                                                                                                                                                                                                                    |
| Exact source, version, license, and SHA-256 |   ✅   | The checked-in manifest binds the upstream release/commit, archive member, OFL-1.1 text, byte sizes, and hashes.                                                                                                                                                  |
| Portable baker local real-font lane         |   ✅   | The package E2E verifies the canonical bytes and cannot skip or substitute an environment font.                                                                                                                                                                   |
| Required pull-request real-font lane        |   ✅   | The checked-in font and license run without network access or ambient machine state.                                                                                                                                                                              |
| Benchmark-app product scenario              |   ✅   | Interactive and browser-headless paths run the canonical bytes through `@pmndrs/glyph/bake`; local upload is an explicit override.                                                                                                                                |
| Font-baker fuzzing                          |   ✅   | Fixed-seed Rust and validator-mutation smoke tests run hermetically; longer mutation drivers and pinned cargo-fuzz/libFuzzer exercise the public boundaries, with minimized failures promoted into the checked-in malformed corpus.                               |
| GLB-to-HarfRust shaping                     |   ✅   | Canonical Inter is independently validated, registered through `FontRegistry`, contributes exactly its retained 147,192-byte SFNT, 23,496-byte extents, and 368-byte availability views, and matches every pinned HarfRust field through both public batch calls. |
| Complex-script source/GLB equivalence       |   ✅   | Amiri Regular 1.002 is pinned by immutable Google Fonts and upstream commits. Source HarfRust equals GLB-extracted reduced-SFNT HarfRust exactly; pinned HarfBuzz 13 independently agrees on every Arabic/Latin glyph field.                                      |
| CJK universality source/GLB equivalence     |   ✅   | Noto Sans CJK JP Regular 2.004 is pinned at upstream commit `523d033d6cb47f4a80c58a35753646f5c3608a78`, face index 0, with authenticated font/license bytes. Its 13-case source/reduced HarfRust and HarfBuzz 13 documents agree field-for-field.                 |

V0 uses the original glyph IDs and does not subset or remap the font. The checked-in canonical asset must be generated by the same bake core exercised in the loader Worker.

## Reference text

The initial paragraph should exercise more than plain cmap lookup while staying inside one font:

```text
office AVATAR café — ffi, kerning, marks, and wrapping.
```

The fixture must use an explicitly documented Unicode sequence, including the decomposed combining mark in `café`, and record UTF-16 indices. Additional narrow fixtures cover:

- supplementary-plane decode even if the font maps it to `.notdef`;
- variation selector handling supported by the reference font;
- line breaks, spaces, and explicit newline;
- ligature and kerning feature toggles;
- one unsafe-to-break example where available.

Amiri and Noto CJK now provide pinned complex-script and CJK shaping fixtures. Explicit fallback fonts and behavior remain a later milestone and do not block the first rendered paragraph.

The completed pre-render roadmap item 5.4 shaping/paragraph lane pins:

- Noto Sans CJK JP Regular 2.004 with 16,467,736 authenticated source bytes, SHA-256 `68a3fc98800b2a27b371f2fb79991daf3633bd89309d4ffaa6946fd587f375b5`, selected face index 0, 65,535 glyphs, and `cmap` formats 4/6/12/14;
- exact source HarfRust, reduced-SFNT HarfRust, and exact-version HarfBuzz structured outputs over the same UTF-16 corpus;
- deterministic Node, Chromium 149, and GPU-enabled Vitexec paragraph contracts that do not require a CJK raster artifact.

Post-release raster fixtures must additionally pin:

- increasing raster-coverage tiers over the item 5.4 pan-CJK face;
- one private-use icon font and one manifest-backed standalone SVG icon set, exercised as selected and complete-library coverage;
- one COLR/CPAL color-emoji font covering layered and paint-graph vectors;
- one CBDT/CBLC or `sbix` color-emoji font covering embedded bitmap strikes;
- one OpenType-SVG icon font covering the accepted subset plus explicit rejection cases.

Payload fixtures additionally include the existing 350-glyph Font Awesome bake and the uikit fork's 1,594-shape Lucide bake. They establish icon-font and standalone-SVG baselines without expanding the first runtime slice. The selected Lucide subset and full library must be measured independently so tree-shaken application usage is not conflated with whole-library stress testing. See the [font payload budget](payload-budget.md).

Each source, license, version, hash, expected baked records, and reference image is immutable. The item 5.4 fixture expands shaping and paragraph conformance only; the later assets do not expand the first one-font rendering slice.

Before those real assets are introduced, a generated contract fixture declares `glyphCount = 65535`, dense zero/absent records, several logical pages, embedded and external resource sources, and glyph references that cross page boundaries. It exercises maximum arithmetic, source integrity, index decoding, and backend-independent batching without checking in a full CJK raster.

## Fixture layout

```text
fixtures/
  fonts/
    inter-v4.1/
      source.md
      LICENSE.txt
      manifest.json
      Inter-Regular.ttf
      expected/
        bitmap-v0.png
    amiri-1.002/
      source.md
      OFL.txt
      METADATA.pb
      manifest.json
      Amiri-Regular.ttf
  shaping/
    inter-regular/
      cases.json
      harfbuzz.json
      harfrust.json
    amiri-regular/
      cases.json
      harfbuzz.json
      harfrust.json
  assets/
    inter-regular-bitmap-v0.glb
    inter-regular-bitmap-v0.node.glb
    inter-regular-bitmap-v0.worker.glb
  paragraph/
    inter-regular/
      cases.json
      expected-wide.json
      expected-narrow.json
  visual/
    inter-regular-bitmap/
      browser-html.png
      webgpu.png
      webgl2.png
  corrupt/
    bad-buffer-range.glb
    bad-glyph-count.glb
    bad-page-index.glb
  benchmarks/
    manifests/
    results/
```

The checked-in V0 source, corpus, HarfRust/HarfBuzz oracles, and browser reference follow this ownership model. Later bitmap, paragraph, GLB, corrupt-input, and GPU-readback artifacts extend these directories without creating a second fixture tree.

## Fixture manifest

```json
{
  "id": "inter-regular-v0",
  "source": {
    "url": "https://github.com/rsms/inter/releases/download/v4.1/Inter-4.1.zip",
    "archiveSha256": "9883fdd4a49d4fb66bd8177ba6625ef9a64aa45899767dde3d36aa425756b11e",
    "fontSha256": "40d692fce188e4471e2b3cba937be967878f631ad3ebbbdcd587687c7ebe0c82",
    "license": "OFL-1.1"
  },
  "fontIndex": 0,
  "variation": {},
  "glyphIds": "source",
  "bakerVersion": "0.0.0",
  "bakeDescriptorHash": "f1c0e6c2ead13ceab41f2e39aa883e139fcecfb59c08bee7818242615170331d",
  "rasters": [{ "kind": "bitmap", "strikes": [16] }],
  "unicodeVersion": "17.0.0",
  "harfbuzzVersion": "13.0.0",
  "harfbuzzCommit": "a0fc099681a69ae40665fbea74982a2e9d7a5260",
  "harfrustVersion": "0.12.0",
  "harfrustCommit": "60b28ea22b5261710018d69c168a762bcb28794c",
  "gltfSchemaRevision": "77b44be7bef26e01fb0b140e3d5bb1716421c5e9",
  "gltfValidatorVersion": "2.0.0-dev.3.10"
}
```

The full executable manifest lives beside the font. No fixture may silently follow a latest release.

## Required tooling

### Static font discovery

Status: ✅ roadmap item 2.1 is implemented, verified, and exposed only through the completed Node host boundary

The Node baker analyzes TypeScript, TSX, JavaScript, and JSX module graphs with Oxc Parser, Oxc Walker lexical scopes, and
Oxc Resolver module resolution. Its target is `glyph.fontFace(source, { format })` imported from `@pmndrs/glyph`, including
aliased and namespace imports. Discovery starts from `src` or explicit entries and follows local ESM imports and
re-exports, respecting tsconfig path aliases and source extension substitution. It evaluates immutable literal
expressions without executing application modules or depending on the consumer's TypeScript compiler. Tests cover
scope shadowing and hoisting, separate type/value namespaces, reassigned constants, imported constants, re-export cycles, ambiguous and namespace exports, syntax errors, and identical typed/plain-JavaScript behavior.

Oxlint remains the fast repository enforcement layer, not a second manifest producer. Duplicating the constant evaluator
over another AST would create two authorities. An Oxlint diagnostic may consume the canonical discovery result; it must
never independently decide what enters the bake manifest.

The analyzer extracts the selected raster package and a JSON-literal options value. It resolves the package's exported baker through the flat `package.json#pmndrs.glyph` map, then asks that package to canonicalize the descriptor and `rasterKey`. Bitmap `strikes` must be statically visible; aliases to `const` literal tuples are allowed, while environment values, function results, mutable bindings, and other unresolved values receive dynamic-option diagnostics. Application type checking remains separate from discovery.

Font-source discovery uses this ordered, conservative procedure:

1. Evaluate string literals, `const` aliases, string concatenations, template literals with statically known substitutions, and `new URL(relativeLiteral, import.meta.url)`.
2. Resolve module-relative URLs from the module declaring the URL, including when it is imported elsewhere. Resolve root-relative application paths against configured asset roots; the default root is the project's `public` directory when it exists.
3. For an absolute web URL, remove its origin, query, and fragment and try its decoded pathname against each asset root.
4. For a dynamic origin or prefix with a statically known path suffix—such as a template combining `cdnOrigin` with `/fonts/Inter.ttf`—try that suffix against each asset root.
5. Accept a source only when the result is an existing regular file and exactly one candidate matches. Record the source expression, resolved file, asset root, and derived public pathname in the bake report.
6. If no candidate or more than one candidate matches, do not guess. Emit a deterministic diagnostic and leave that font to the mandatory runtime fallback.

Percent-decoding is applied per URL path segment after removing the query and fragment. The analyzer rejects decoded `.`/`..` traversal, encoded path separators, NUL, and any candidate escaping its configured asset root. Filesystem case rules are those of the host, but the emitted report records the exact resolved spelling.

Dynamic URLs remain legal API values. Static discovery is an optimization that creates the baked sibling before deployment; inability to prove a local source never changes runtime semantics. A user may instead supply the Node API with an explicit local input/output pair when application URL construction cannot be resolved statically.

Fixtures cover TypeScript and JavaScript entries, literal strings, `URL` objects, module constants, aliased imports, concatenation, templates, stripped absolute domains, dynamic origins with static suffixes, query/fragment removal, percent-encoded filenames, configured roots, ambiguous matches, traversal attempts, missing files, dynamic bitmap strikes, and third-party raster packages.

The executable package-integration suite additionally covers baked-only exclusion, immutable shorthand options,
CommonJS rejection, and package-escape rejection. Focused analyzer tests import the internal boundary directly, while
Node API/CLI integration fixtures exercise the same report through the public `@pmndrs/glyph/bake` subpath. The packed
consumer verifies that the installed CLI bakes a real font without TypeScript, Babel, or renderer peers installed and never
executes the discovered application module. These tests run through `pnpm --filter @pmndrs/glyph test`.

### Oracle capture

Runs HarfRust over the source bytes and cases and compares the result with the frozen HarfBuzz 13.0.0 output for the same cases. Stores glyph IDs, clusters, advances, offsets, flags, feature settings, segment properties, and engine versions.

`packages/glyph/rust/font-baker` owns `generate-shaping-oracle`, the HarfRust 0.12.0 producer (`font-baker:shaping-oracle`). The committed `harfbuzz.json` files are frozen `hb-shape` 13.0.0 output: the repository no longer carries a HarfBuzz binary or a workflow that regenerates them ([decision](decisions/remove-harfbuzz-tools.md)), and `benches/src/benchmark/fixtures.test.ts` compares them with `harfrust.json` statically. Both documents normalize clusters to UTF-16 and are deterministic JSON. The Inter differential records three explicit unsafe-to-concat flag deltas without weakening either independent oracle. Amiri is stricter: HarfRust and HarfBuzz agree on every glyph ID, UTF-16 cluster, advance, offset, and flag. The font-baker E2E then reruns the HarfRust producer over the reduced SFNT extracted from the validated Amiri GLB and requires the complete document to equal the source-font oracle.

The runtime conformance path must begin with the generated GLB, pass through the public validator and `FontRegistry`, and then register only those extracted views with the Wasm shaper. Item 4.2 compares every resulting runtime batch field against `harfrust.json` bit-for-bit; a test that gives the shaper the original TTF or baker-internal buffers does not prove the artifact contract.

### Font bake core and bitmap baker fixture

The font bake core accepts source bytes and a face descriptor, retains the shaping data required by HarfRust, stamps provenance, and writes `PMNDRS_font`. The independently imported bitmap package owns its descriptor, rasterizes one grayscale strike, packs its flat GPU-ready records, validates its companion artifact, and reports its bytes. The generic Node and Worker hosts compose those outputs without interpreting bitmap fields.

The font core deliberately does not subset, compute shaping closure, remap glyphs, compile GSUB/GPOS, generate an IR, generate raster data, or become a general optimizing compiler.

### Node/Worker parity runner

Runs identical source bytes and descriptor through both hosts. It compares canonical sections, provenance, raster pixels, and diagnostics. It also proves that a baked-asset hit does not load the runtime baker library, Worker, Wasm bake core, or generator module.

### Asset validator

Validation is layered; passing one layer never suppresses another:

1. The container parser checks GLB magic/version/declared length, chunk order and alignment, JSON/BIN padding, duplicate or trailing chunks, integer overflow, and exact range consumption.
2. A pinned Khronos glTF Validator package checks glTF 2.0 JSON, GLB structure, core references, and binary resources. Its report is retained. Because the draft `PMNDRS_*` extensions are not built into that validator, only exact, reviewed diagnostics caused solely by their unregistered names may be allowlisted; no wildcard severity or message suppression is permitted.
3. A pinned JSON Schema Draft-04 evaluator resolves each repository extension schema together with the matching pinned glTF core schema bundle. Positive fixtures and one-invalid-field-at-a-time negative fixtures cover every union and required field.
4. The project semantic validator checks cross-field rules that JSON Schema cannot prove: buffer-view containment and non-overlap policy, record cardinality and stride, glyph-ID width, fingerprints, reciprocal shaping/raster identity, unique bitmap strikes, texture dimensions, logical page indices, embedded/external source identity, required capabilities, and configured resource limits.
5. Payload validators inspect the embedded shaping SFNT, raster records, KTX2/image payloads, and unused bits/padding. The loader repeats all hostile-input checks and never trusts baker provenance.
6. Round-trip fixtures load the resulting bytes through the real package/Worker and benchmark-app paths. A malformed corpus truncates and mutates headers, chunks, JSON fields, indexes, lengths, offsets, fingerprints, records, and payloads; every case must fail deterministically without a trap or unbounded allocation.

A valid nonresident page is distinct from the permanent `0xffff` absence sentinel. Validator versions and configuration are part of the fixture manifest, run without network access in CI, and change only with a reviewed report diff.

### Paragraph fixture runner

Loads the font, shapes the paragraph, lays it out at fixed widths, and records line source ranges, run/font slots, glyph identities, clusters, and positions. It verifies that width-only reflow reuses broad shaping where allowed.

The canonical `paragraph-layout-v0.json` contract is now a golden rather than a source placeholder: it owns exact natural, 720 px, and 360 px measurements plus positioned line arrays and normalized SoA hashes. The generated `paragraph-bidi-layout-v0.json` contract extends it with two complete Amiri mixed-direction SoA layouts, nine Inter start/center/end/justify/clip/max-lines/ellipsis policy layouts, and one current-uikit-shaped final content-box layout. Its generator runs the actual baked-font registry and HarfRust paragraph stack; the package E2E independently proves Amiri source-font shaping equals shaping over the reduced SFNT extracted from the validated GLB, while pinned HarfBuzz 13 agrees field-for-field. Exact arrays, line ranges, metrics, boundary-crossing counts, and portable hashes are compared rather than updated implicitly.

The uikit-shaped fixture mirrors current pmndrs/uikit's `CustomLayouting`, `FlexNode`, and resolved size/padding/border signal flow without adding uikit or Yoga to core. It covers intrinsic `minWidth`/`minHeight` derivation; `Undefined`/unconstrained, `AtMost`, and `Exactly`; definite dimensions where measurement may be skipped; first-baseline reporting; point-scale rounding at the host boundary; and a final content box different from the candidate measurement. Repeated `measure` calls must not materialize positioned-glyph arrays. Text or shaping-policy changes invalidate measurement, while paint and raster changes do not. The final `layout` positions remain relative to the content-box origin and are translated by the host fixture. See [uikit integration](uikit-integration.md).

### Visual runner

Draws a fixed viewport/DPR/color/transform matrix through browser HTML/CSS, WebGPU, and WebGL2. The HTML/CSS capture is the visual reference and uses the exact fixture font bytes and equivalent text, language, direction, feature, size, constraint, and color settings. The runner stores browser references, candidate images, perceptual scores, and raw diffs separately from HarfRust/HarfBuzz shaping expectations. Legacy Three Flatland Slug output may be retained as a labeled historical comparison, never as the oracle.

### Interactive benchmark lab and headless runner

Provides the target-adapter/scenario architecture, capability gating, shareable browser configuration, live phase panels, and independent bundle-size comparison defined by the [benchmark plan](benchmark-plan.md). Raw result export left the browser app with its report view ([decision](decisions/benchmark-app-is-one-live-playground.md)); headless runs write the results. The headless runner imports those same scenarios and validation rules for repeatable local and CI runs; it does not maintain a second benchmark corpus.

Records:

- Wasm raw/compressed size, compile, and instantiate time;
- font registration time and retained Wasm memory;
- cold shape and warm-plan shape time;
- JS/Wasm call count and bytes written/read;
- paragraph initial layout and width-only reflow;
- first drawable frame, GPU upload, frame GPU time, and raster memory.

It also emits the machine-readable `FontPayloadReport` defined by the [payload budget](payload-budget.md), with source/shared/container/transport bytes separated from serialized raster records and GPU-resident pages.

Raw samples and environment metadata follow the benchmark and autoresearch plans.

### Vitexec/Vitest live-probe runner

Canonical probes are committed erasable TypeScript files in the benchmark app tree. Each imports the real scenario driver and pure assertion/result helpers through browser-root paths; a thin Vitest adapter reuses the same helpers. Vitexec injects the probe into the live Vite application so a maintainer can use the real input flow, deterministic scenario clock, Worker lifecycle, WebGL2/WebGPU device, and visible canvas while logging one versioned structured result. Probes may also retain screenshots, recordings, performance traces, CPU profiles, heap snapshots, or network traces. Headed or remote Playwright can execute the same scenario contract when its browser/device policy is representative.

These GPU-backed probes are a named local acceptance tier, not mandatory pull-request CI. CI still runs deterministic unit, package-integration, schema, malformed-asset, and capability-appropriate browser smoke tests. Every local result records app commit, probe hash/scenario ID, fixture hashes, seed/clock, browser, OS, GPU/driver, backend, power mode, assertions, lifecycle state, and raw evidence; an unsupported CI capability cannot be reported as a pass, and a software renderer cannot close a hardware-GPU gate.

Probe readiness follows the [live-probe determinism contract](conformance-plan.md#live-probe-determinism-contract). Fixed delays, sleeps, arbitrary animation-frame counts, elapsed-time polling, retries, widened timeouts, external network inputs, shared state, and execution-order assumptions are forbidden. The runner timeout only detects a missing completion signal. Promotion requires causal review, negative controls, isolation, and the recorded zero-retry repetition gate; an intermittent result is a blocked test, not an accepted flaky test.

### Loader-path runner

Status: ✅ roadmap items 3.1–3.3 and Milestone 3 are complete

Exercises shorthand source URLs, explicit source/baked overrides, baked-only GLBs, preloads, baked hits, missing assets, corrupt/incompatible assets, cancelled fallback, and repeated concurrent loads. URL fixtures cover every recognized source suffix, suffix case, extensionless paths, query preservation, fragment removal, and non-hierarchical URLs. It asserts one development warning per missing source, no warning in production, canonical-path convergence after fallback, no duplicate probe after preload, and no public runtime-forcing switch.

The completed 3.1 fixture uses exact Inter artifacts through the public loader and registry. It covers request/shaping identity deduplication, exact GLB shaping-view extraction, source provenance, embedded/external raster delivery, relative companion resolution, resolver interception, artifact fingerprints, lifecycle invalidation, configured limits before copies and during streaming, and deterministic fixed-seed loader mutations. Item 3.2 replaces the formerly injected-only seam with the standard dynamic module-Worker host: tests exercise source/result transfer lists, the public runtime subpath, the Worker entry over the exact portable Wasm core, byte-for-byte Inter equality, loader provenance validation, and the static package boundary. Item 3.3 runs that proof in Chromium through the benchmark product, checks the real Worker GLB test hash against the canonical Node artifact before timing public fallback, and proves reference-counted underlying cancellation plus immediate idle-Worker termination/recovery without timers. The hardened host admits one FIFO job at a time, removes queued cancellations without disturbing active work, and replaces an actively cancelled Worker before resuming the queue; a local Vitexec probe verifies every burst output and logs performance observations without threshold-based pass/fail behavior.

### Package-graph runner

Installs the packed package into minimal Node ESM and browser-bundler fixtures. It imports every declared public subpath, validates declaration resolution, executes the ESM CLI, and starts the fallback as a module Worker. It asserts that the manifest contains `"type": "module"`, exposes no `require` condition, publishes no CommonJS artifact, keeps Node built-ins out of the browser-safe core, and leaves the runtime baker, generators, transcoders, React wrapper, and unselected raster engines outside the initial graph. A CommonJS `require('@pmndrs/glyph')` is expected to fail clearly rather than resolve a hidden compatibility build.

### Type-contract runner

Compiles `packages/glyph/tests/types` with the pinned TypeScript compiler. Positive fixtures prove that composed tokens retain literal font inputs and exact raster modules; explicit source/baked and baked-only inputs compile; configurable rasters retain their package-owned option literals; and raster/baker values retain literal kinds plus associated resource, batch, option, and descriptor types. Negative `@ts-expect-error` fixtures prove that mismatched artifacts, duplicate token/raster selection, raw fonts without raster modules, configurable rasters without options, invalid package-owned option literals, kind-only raster lookup, dynamic or empty bitmap strikes, invalid source/baked combinations, and invalid text/span combinations are rejected.

The suite includes at least one external raster kind and opaque resource/batch types unrelated to the first-party TSL implementation. Core type tests must not import or mention TSL, TypeGPU, shader-node, WebGPU-pipeline, or WebGL-material types. React type fixtures later prove that the subpath derives from the core properties and preserves lazy module inference.

## Multi-font contract fixtures without expanding scope

Before adding a second real font, register the same source fixture twice with different `FontKey`/`FontHandle` values and assert:

- shape-plan and paragraph cache keys cannot collide incorrectly;
- layout font slots distinguish the registrations;
- raster resources are owned and disposed independently;
- the same local glyph ID resolves through the correct font handle;
- a paragraph with two explicit spans can split runs by font without automatic fallback.

This hardens identities without making multi-font fallback part of the first delivery. A second licensed font and missing-glyph fallback matrix arrive in the next scope lane.

## Golden-update policy

- source/oracle changes require explicit version or hash changes;
- fixture generation must be deterministic;
- an implementation change cannot update its own expected results unless the semantic change is separately approved;
- visual tolerances are established before performance experiments;
- autoresearch experiments cannot replace references or weaken tolerances;
- golden changes are reviewed independently from performance claims.
