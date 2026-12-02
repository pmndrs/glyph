---
type: Log
title: 'Layout refactor build log'
description: 'Append-only record of decisions and the state of each feature in the layout refactor.'
status: draft
generated:
  by: anthropic/claude-fable-5-2
  at: '2026-11-21T12:00:00Z'
---

# Layout refactor: build log

Running record for the owner's review. Appended to as work proceeds; entries are never rewritten, only
superseded by a later entry. The plan is [segment-indexed-layout.md](segment-indexed-layout.md).

Status words: **building** (an agent is on it), **built** (committed on its lane branch), **tested** (oracle
and tests green, numbers taken), **merged** (on the integration branch), **held** (waiting, with the reason),
**dropped** / **deferred** (owner decision).

Integration branch: `experiments/segment-indexed-layout` in `/Volumes/Depot/Developer/glyph-held-rope-wip`.
Commits are local; nothing is pushed until the feature is done.

## Feature state

Updated in place; the history of each change is in the log below.

| Feature                                                                                                                                                                                                                       | State    | Where                                               | Notes                                                                                              |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Plan, branch rules, feature-scope decision                                                                                                                                                                                    | merged   | `771ef41de`                                         |                                                                                                    |
| Snapshots: `v0.1.0`, main, branch start                                                                                                                                                                                       | tested   | `glyph-baselines-2026-11-21/`                       | Loose reference                                                                                    |
| Adversarial font set                                                                                                                                                                                                          | tested   | `/Volumes/Depot/Developer/glyph-adversarial-fonts/` | Not in the repo (large)                                                                            |
| Competitor's eight measures, same machine                                                                                                                                                                                     | tested   | `/Volumes/Depot/Developer/glyph-competitor-bench/`  | Reconstructed scenes                                                                               |
| Profile: size and memory                                                                                                                                                                                                      | tested   | `profiles/7-size-and-memory.md`                     |                                                                                                    |
| Profile: font-size and inspection                                                                                                                                                                                             | tested   | `profiles/5-6-fontsize-and-inspection.md`           |                                                                                                    |
| Profile: browser first frame and idle                                                                                                                                                                                         | tested   | `profiles/1-2-browser-first-frame-idle.md`          |                                                                                                    |
| Profile: colour-only and many-label                                                                                                                                                                                           | tested   | `profiles/3-4-colour-and-many-label.md`             |                                                                                                    |
| Unit 0: correctness oracle                                                                                                                                                                                                    | merged   | `758b0a54b`, tag `sil-green-0`                      | 423 cases; native and wasm agree; found existing engine divergences                                |
| HarfRust fork (AAT and `rand` off, `kern` kept), panic removal                                                                                                                                                                | merged   | `d012c2f4e`, tag `sil-green-1`                      | Shaper wasm 630.7 → 567.2 kB gzip; oracle quick tier green after merge                             |
| Lazy outline decoder (−22.7 kB gzip)                                                                                                                                                                                          | held     | —                                                   | Needs an ABI change; goes with the one-ABI-change-at-a-time sequence                               |
| Renderer parts 1–2 (Three, MSDF): one draw, effect-specialized shaders, ink-trimmed quads, glyph table, on-demand atlas, growth without new pipelines, atlas pages as views, per-range uploads, optional single-channel atlas | merged   | tag `sil-green-4`                                   | Steady frame 0.234 → 0.142 ms (competitor 0.183); GPU memory 1.44 → 0.56 MiB (0.18 single-channel) |
| Slug per-font glyph table; benchmark MSDF oracle fix; full repository check passing                                                                                                                                           | merged   | tag `sil-green-9`                                   | Instances 112 → 40 B; upload per edit 84.5 → 27.6 kB; steady frame unchanged                       |
| Slug batching on the pure TypeGPU path                                                                                                                                                                                        | merged   | tag `sil-green-13`                                  |                                                                                                    |
| Slug fragment cost with band curves resident on demand                                                                                                                                                                        | merged   | tag `sil-green-13`                                  | Steady frame −27%; GPU memory with a full bake 5.80 → 0.94 MiB                                     |
| Slug on direct TypeGPU matching Three with no pixel budget (ship gate)                                                                                                                                                        | merged   | tag `sil-green-16`                                  | 0 pixels over tolerance on every Slug scene                                                        |
| Pure TypeGPU path, units 1–2: effect-specialized shaders, ink-trimmed quads                                                                                                                                                   | merged   | tag `sil-green-6`                                   | Plain-text GPU pass −19%; pixel-identical to Three within 2/255                                    |
| Pure TypeGPU batching (indexed transforms) and growth fix                                                                                                                                                                     | merged   | tag `sil-green-10`                                  | 1,000 labels: 1,000 → 1 draw, CPU 0.628 → 0.004 ms per frame                                       |
| Pure TypeGPU: one program per effect variant across fonts, on-demand atlas, single-channel mode                                                                                                                               | merged   | tag `sil-green-12`                                  | Atlas memory with a full-font bake 41.9 MB → 0.26 MB                                               |
| Atlas prewarm API                                                                                                                                                                                                             | held     | —                                                   | Needs a handle-level entry point owned by the preparation lane                                     |
| Host part 1: idle frame, linear mount in JavaScript, per-publication work, ingress, readback                                                                                                                                  | merged   | tag `sil-green-2`                                   | Idle 1,000 labels 0.196 → 0.042 ms; setter 3 → 1 crossings; `glyphs()` 812 → 3 crossings           |
| First-frame JavaScript: engine warm-up, font digest, font binding compile                                                                                                                                                     | held     | —                                                   | Each needs a decision or a renderer-free path; see log                                             |
| Whole-plan review (five reviewers)                                                                                                                                                                                            | building | `glyph-baselines-2026-11-21/review-v5/`             | Refines the plan; cuts nothing                                                                     |
| Unit 1a: dense run-local geometry (lanes, one kernel for all three clients)                                                                                                                                                   | merged   | tag `sil-green-8`                                   | Stage 56 → 20 ns per glyph in wasm; short labels 12% slower; wasm +9.9 kB gzip                     |
| Metric-change rescale, line-height class, labels handing lanes to the kernel, gather reading lanes                                                                                                                            | merged   | tag `sil-green-12`                                  | Font-size publication 6.19 ms against main 8.08; line height still behind main (6.71 against 5.63) |
| Unit 1b: positioning topology/numeric split, per-line ink                                                                                                                                                                     | merged   | tag `sil-green-15`                                  | Measurement stage about 630 → 35 µs at 22k; same-break width change a third to a sixth             |
| Positioning follow-ups: numeric repass for edge-record lines, whole-flow shortcut with edge records, deleting the staged run-local writer                                                                                     | held     | —                                                   | After the ship gate                                                                                |
| Existing-engine divergence fixes (all seven families)                                                                                                                                                                         | merged   | tag `sil-green-5`                                   | `KNOWN-DIVERGENCES` is empty; 43,680 seeded requests all equal cold                                |
| Unit 1c: dense cluster build with change-range output                                                                                                                                                                         | merged   | tag `sil-green-14`                                  | Mid-insert at 22k Inter 6.65 → 4.31 ms                                                             |
| Unit 1d part 1: Unicode property closure, dense line-break/grapheme/script kernel, per-paragraph bidi                                                                                                                         | merged   | tag `sil-green-7`                                   | Unicode stage 18–25× faster for Latin, Cyrillic, Arabic; 5.8× CJK; no gain for Indic or Thai       |
| Unit 1d part 2: UAX #14 opening-quote fix, single bidi classification, script set ids, resync predicates                                                                                                                      | merged   | tag `sil-green-11`                                  | CJK Unicode stage 261 → 199 µs at 22k; bidi on RTL text within 1–5% of the original                |
| Unit 1d part 3: word and sentence boundary lanes (unwired), three-stage Unicode tries                                                                                                                                         | merged   | tag `sil-green-14`                                  | Tables 141.6 → 80.7 kB; wasm −5.1 kB gzip                                                          |
| Font binding compiled at font load                                                                                                                                                                                            | merged   | tag `sil-green-7`                                   | First `createText` 16.2 → 12.7 ms with a full font                                                 |
| Unit 1e part 1: column gather for prepared owners                                                                                                                                                                             | merged   | tag `sil-green-3`                                   | Gather 3.40 → 0.98 ms on a 25.9k font-size publication (main 1.20)                                 |
| Unit 1e part 2: gather by change class (colour-only columns, origin-only columns, line height)                                                                                                                                | held     | —                                                   | Needs an accumulated per-paragraph change class in `state.rs`; scheduled after unit 3              |
| Unit 2: local edits                                                                                                                                                                                                           | held     | —                                                   | Needs 1b, 1c                                                                                       |
| Metric changes: keep island shapes, dense rescale                                                                                                                                                                             | held     | —                                                   | Needs 1a                                                                                           |
| Unit 3 stages 0–2: guards, batch `prepare()`, the setter flip, paint-only path, minimal mutation, change class                                                                                                                | merged   | tag `sil-green-13`                                  | 200-label mount 401 → 2 engine calls; setters make none                                            |
| Unit 3 stage 4 (ship gate): paragraph-local failure, trap recovery, `maxTextUnits`, failed-frame retry; linear engine mount; per-paragraph measurement interest                                                               | merged   | tag `sil-green-17`                                  | No memory cap leaves a root dead; 4,000-label frame 3.4 s → 109 ms                                 |
| Unit 3 stages 5–6 (ship gate): publication hold, nested renders, on-demand loops, `onLayout`, error surfaces, exact first frame without `attach`, failure inventory and fuzz, API docs and migration note                     | merged   | tag `sil-green-21`                                  | First frame exact in plain Three and in R3F in a real browser canvas                               |
| Engine still discards the root when a prepared publication cannot be delivered (the host now withholds the largest paragraph so siblings commit)                                                                              | held     | —                                                   | Needs a staged-lifecycle rollback in the gather and plan; after ship                               |
| Unit 4: publication (retained topology, `PATCH_COPY`, multi-range uploads)                                                                                                                                                    | held     | —                                                   | After unit 3                                                                                       |
| Many-label updates and paint-only changes                                                                                                                                                                                     | held     | —                                                   | Needs its profile and unit 3                                                                       |
| Editing support (ship gate): offset map, carets, affinity, ligature carets, IME ranges, edit session                                                                                                                          | held     | —                                                   | Waits on the owner's API review and the positioning merge                                          |
| SIMD experiments (fourteen)                                                                                                                                                                                                   | held     | —                                                   | Each needs the oracle; adopted if faster or equal                                                  |
| Sub-ulp output changes (integer pen, affine placement)                                                                                                                                                                        | held     | —                                                   | Awaiting owner approval; measured only                                                             |
| Final interleaved comparison against main and the competitor set                                                                                                                                                              | held     | —                                                   | Last                                                                                               |
| Typography other than editing support                                                                                                                                                                                         | deferred | decision record                                     |                                                                                                    |
| `rand`, Apple AAT                                                                                                                                                                                                             | dropped  | decision record                                     |                                                                                                    |

## Log

### 2026-11-20

- **Decision (owner).** Large units; benchmarks are spikes; no per-edit ceremony; the branch passes or fails as
  a whole; stale guidance may be deleted.
- **Decision (owner).** Requirements: typographically correct multilingual layout; mid-paragraph editing; SIMD
  and data-oriented design; HarfRust stays; OpenType only; variable fonts reserved.
- **Decision (owner).** Preparation: never stale, deferred, per-text `onLayout` property; failures throw at the
  setter; preparation cannot fail; no rollback copy.

### 2026-11-21

- **Decision (owner).** No formal pass/fail protocol. Snapshots are loose reference; later benchmarks are
  interleaved against main. Implementers run `fallow` and `kimun`. Realistic worst case is about 2,500 words.
  No eager per-setter mode. In react-three-fiber bad input goes to the error boundary.
- **Decision (owner).** Every axis is in scope; reviews refine and never cut. SIMD ideas are tested and adopted
  when faster or equal. Profiles include adversarial fonts.
- **Tested.** Snapshot 1 (`v0.1.0` against branch start): 94 faster, 24 slower, 25 neutral. Snapshot 2 (main
  against branch start): branch start behind on first set (3×), unsafe-boundary reflow (2×), measurement after
  width change (2×), publication after text and font-size change (1.3–1.4×); ahead on colour-only publication,
  interleaved edit-read-publish and formatted paragraphs.
- **Tested.** Adversarial fonts fetched and baked. The baker rejects variable fonts and bitmap colour fonts; no
  upstream font has `rand`; legacy `kern` survives into the shaping payload.
- **Decision (owner).** Feature scope: editing support is built in this plan; `rand` and Apple AAT dropped;
  all other missing typography deferred. Recorded in
  `decisions/typographic-feature-scope-for-layout-refactor.md`.
- **Tested.** Competitor's eight measures rebuilt on this machine. glyph is ahead on both edit measures; behind
  on steady frame (GPU side: two draws, four-channel atlas, untrimmed quads), first frame (JavaScript set-up,
  not shaping), width change, GPU memory and download.
- **Tested.** Size and memory profile. Shaper wasm 501 / 541 / 631 kB gzip (`v0.1.0` / main / branch start);
  glyph's own engine is 63% of code. Floor at current speed about 0.5 MB gzip. 8 MB of CPU memory before any
  text; per-glyph memory grows with edits.
- **Tested.** Font-size and inspection profile. **Finding:** the branch's largest regression against main is
  the gather step (3.76 against 1.34 ms on a font-size publication; also colour-only and single-edit
  publication). A font-size change does not reshape the body but drops and reshapes every line-edge island.
  `measure()` after a change is 2–3× main. `glyphs()` crosses into wasm 812 times after a change.
- **Decision (owner).** Start the oracle now. Atlas upload on demand. Nightly Rust accepted for the shipped
  wasm. Speed over size. HarfRust forked inside this repository. `onLayout` re-entrancy throws immediately.
  Commit locally as work proceeds; push when the feature is done.
- **Merged.** `771ef41de`: plan, feature-scope decision, branch rules.
- **Decision (owner).** Run unattended overnight, building or delegating feature by feature. Keep this log.
- **Building.** Oracle; HarfRust fork and size; renderer; host; five-reviewer plan review.
- **Default taken (no clear owner answer; separable commits).** The preparation-model API change proceeds;
  sub-ulp output changes are measured but not made the default; no stale guidance is deleted.
- **Open with the owner.** Is a breaking API release acceptable? Are sub-ulp position changes approved in
  principle? May the stale guidance be deleted?
- **Tested.** Colour-only and many-label profile. **Finding:** on the branch every setter prepares its
  paragraph synchronously in wasm (three crossings); main only records desired state. This is the cause of the
  first-set (3×), overwrite-before-publication and dense-rewrite setter regressions, and it is what the
  preparation model (unit 3) removes. Also found: a full-text replace is sent per keystroke (10 kB) where main
  sends a 375-byte mutation; a colour change runs layout in the setter; kerned fonts (Fredoka) are not admitted
  to the small-label inline path; input validation costs 314 µs per keystroke on a long paragraph. The
  published "+370% typing" figure is an artefact of a bimodal baseline; the real gap to main is +57–72%.
- **Plan refined.** Added: edit-aware minimal mutations; setter restoring the published value costs nothing;
  validation proportional to the edit; inline-path admission for kerned fonts; no per-publication scans of
  untouched labels. Host lane told the first-set cause belongs to unit 3, not to ingress.
- **Tested.** Browser first-frame and idle profile (912 cold loads). **Findings:** the font artifact is about
  45% of the first frame (a JavaScript hash of the whole 39 MB file, three extra atlas copies, and a whole-atlas
  upload); every MTSDF font compiles its own shader because atlas dimensions are WGSL literals; the MSDF
  fragment shader samples the atlas twice even with no shadow; the two draws are the double-sided material and
  one side alone is equivalent for flat text; quads are already glyph-trimmed but 1.64× the ink box; mount is
  quadratic in `#reconcileEntries` and in Rust `prepare_upsert`; the first paragraph is 10–17× slower than the
  second; idle cost is transform sync and `updateMatrixWorld`, not `shape()`.
- **Plan refined.** Added: font loading as its own unit; one pipeline shared across fonts; conditional shadow
  sample; engine warm-up at `init()`; linear mount in Rust as well as JavaScript. Findings sent to the renderer
  and host lanes with file and line targets.
- **All seven profiles are complete.**

- **Review in (1 of 5): completeness and execution.** Thirteen findings accepted as work (R1–R13 in the plan),
  four stale claims corrected, fourteen missing axes added, and execution rules adopted for parallel lanes
  (one writer per file; `state.rs` integrator-only; one ABI change in flight; serialized merges gated on the
  oracle; a `sil-green-<n>` tag and wasm size at each green merge). Most consequential: a keystroke pays
  O(text) in the request and validation, so minimal mutations move ahead of local edits (R1); the gather rule
  is diff-when-sparse, write-only-when-dense, and sparse retained gather is kept (R2); `measure()` must answer
  from a fit-only query to beat main (R3); CPU memory gets its own unit (R5).
- **Decision recorded.** `decisions/deferred-never-stale-preparation.md` supersedes the setter rule of
  `decisions/retained-prepare-publish.md`. This writes down the owner's preparation design of 2026-11-20.
- **Guards added.** Oracle told to compare applied buffers, coalesce several edits before a read, add UAX #29
  conformance files, and never regenerate the frozen reference. Renderer lane told to capture a pixel
  reference from the branch-start build before changing draws or quads.
- **Review in (2 of 5): multilingual correctness and editing.** Two local-edit rules in the plan were wrong as
  worded and are corrected. (M1) A fixed 37-cluster halo around an edit is unsafe: on Inter a one-letter change
  alters glyphs 115 clusters away, and on Nastaliq a whole 45-letter word; cache retention is now bounded by
  the cluster build's measured dirty ranges. (M2) Bidi levels are not zero away from RTL text; bidi is
  classified per bidi paragraph with counts that trigger a rerun. Also: the Unicode resync rule holds for line
  breaks, graphemes, words and sentences (400,000 fuzzed strings) but not for scripts; the fast-path character
  classes become a property closure generated from Unicode data rather than a script list; convergence is by
  stable unit id past the last dirty range.
- **Editing support design recorded** (caret unit, ligature carets, affinity, lazy boundary lanes, IME ranges
  anchored by unit ids rather than style spans). **Held item:** verify what a style split inside a ligature
  cluster does today before building IME ranges.
- **Oracle** given the failing inputs as fixtures and the extra lanes to dump.
- **Review in (3 of 5): host, API and preparation.** Ten findings accepted (H1–H10 in the plan). Most
  consequential: (H1) "preparation cannot fail" had no out-of-memory or trap policy — measured with capped
  memory, a large paragraph can trap the engine and kill the whole root, including unrelated labels, and a
  failed publication leaves a root that cannot even be shrunk; the fix is paragraph-local reservation before
  the first write, a trap gateway that re-instantiates and replays, and a text-size limit at the setter.
  (H3) the failure inventory is far larger than the plan listed; it becomes a scripted inventory with a
  disposition per class. (H4) a paragraph may only be published at a revision whose `onLayout` phase
  completed; nested shadow and pass renders sync transforms only; on-demand rendering must be invalidated by
  setters. (H6) setter-ending benchmark rows are split into setter, setter + read and setter + frame with
  crossing budgets so unit 3 cannot fake a win.
- **Plan corrected.** The stale "re-prepare for a few passes" sentence is removed; `onLayout` writes to layout
  inputs throw, and the phase runner contains callback exceptions so one bad callback cannot unmount a canvas.
- **Default taken, needs the owner.** An editing session with `replace(start, end, insert)` would give minimal
  mutations and correct IME ranges, but offset-taking edit helpers were removed on purpose earlier. It is
  designed but not exposed publicly until approved.
- **Review in (4 of 5): rendering, size and memory.** Fourteen findings accepted (G1–G14). **Finding that
  overturns an earlier reading:** the steady-frame gap to the competitor is the MSDF shader's always-on outline
  and shadow path (two atlas samples per fragment), not two draws, four channels or untrimmed quads. Measured:
  default 0.234 ms per frame, one sample fill-only 0.150, competitor 0.183, floor 0.127. Effect-specialized
  shader variants now lead the renderer lane; quad trimming moves after. Also: each power-of-two capacity
  crossing costs about 5 ms because material identity includes buffer identity; a per-font glyph table (36–40 B
  instances instead of 100–120 B) is the common mechanism for atlas paging, smaller uploads and WebGL2; Slug's
  steady frame (0.755 ms) gets its own row; a correctness-preserving labels tier is the only route to
  competitor-class download size.
- **Renderer lane re-prioritised** with the measured order and file targets.
- **Removed from the work list:** streaming wasm compile (already implemented).
- **Review in (5 of 5): engine and SIMD.** Nine findings accepted (E1–E9), with kernels measured in wasm.
  Most consequential: (E1) gather's cost is its row-by-row interpreted shape — a column-major write-only gather
  measures 82 µs in wasm against about 640 for a model of today's, at 25,900 glyphs; gather becomes unit 1e and
  is the largest single prize. (E2) positioning splits content-only topology from a numeric pass, which gives
  most of the integer pen's benefit with no change in output bits. (E6) the memory growth with edits comes
  from exact reservations, not from allocator regions that cannot merge — this corrects an inference in the
  size profile. (E7) fitting by tree search is unsound when line-edge corrections apply; the experiment
  becomes a bounded linear scan. (E8) `f64::min/max` costs 3.3× in wasm.
- **Integer pen re-scoped.** Not faster cold in wasm and it changed 0 of 25,900 f32 outputs in the model; only
  f64 outputs change. It stays a tested experiment; the owner question is now about f64 outputs.
- **All five reviews are complete and folded into the plan.** Nothing was cut.
- **Building.** Gather lane (unit 1e) started in its own worktree ahead of the oracle merge, proven against
  the existing fresh-gather equality test until the oracle is available.
- **Built and tested: HarfRust fork and size cuts** (`experiments/sil-harfrust`, five commits ending
  `8afd89c0d`). Shaper wasm 630.7 → 567.2 kB gzip (−63.5 kB): fork with AAT and `rand` off −27 kB, panic
  machinery removed −36.5 kB. Shaping proven identical to the crates.io release in one process: 6.76 million
  glyphs over the repo fixtures and 3.86 million over 27 adversarial fonts; legacy `kern` swept over every
  character pair on three kern fonts, with a check that fails if `kern` is silently lost. 622 Rust and 1,147
  Node tests pass. Speed within ±3.1% on a coarse interleaved check. The pristine crate is its own commit, so
  the upstream patch is one `git diff`.
- **Deviation to note.** Panic removal uses the pinned stable compiler with `RUSTC_BOOTSTRAP=1` rather than a
  nightly toolchain, so the shipped wasm is built by the same compiler that runs the tests. The owner accepted
  nightly; this gets the same result. It can be switched to a dated nightly in one script.
- **Machine change to note.** The lane added the `rust-src` component to the installed 1.97.1 toolchain and
  listed it in `rust-toolchain.toml`.
- **Held: lazy outline decoder.** It would save a further 22.7 kB gzip but removes three exports from the
  shaper wasm, which is an ABI break; it is queued with the other ABI changes.
- **Not covered.** No fixture has AAT tables, so the AAT-off path is tested only by its absence. Two clippy
  findings in `ascii_anchor_policy.rs` predate the lane and were left.
- **Built and tested: renderer part 1** (`experiments/sil-render`, five commits ending `91c86f9dc`). Three's
  MSDF path now beats the competitor on steady frame and draw count (same machine, interleaved, medians):
  paragraph at 4× fill 0.234 → 0.142 ms per frame (competitor 0.183); 200 labels 0.257 → 0.150 (0.189); one
  draw instead of two; GPU memory for a paragraph 1.44 → 0.56 MiB (0.49), and 55.5 → 0.6 MiB with a full-font
  bake; 200 labels 1.55 → 0.39 MiB (0.30). WebGL2 improved too (0.433 → 0.170). First frame improved slightly
  (40.5 → 36.4 ms; competitor 30.1). Never-drawn letter level at the median; its maximum was noisy.
  How: one shader graph per effect combination; ink-trimmed quads grown by effect extent (−20% covered pixels
  at 4×); a per-font glyph table replacing 32 of 88 instance bytes, with atlas size as a uniform so all MSDF
  fonts share one program; glyph cells copied into a resident atlas on first use, before the frame that draws
  them.
- **Correctness.** Pixel comparison against the branch-start build over 18 scenes (effects, sizes, rotation,
  perspective, Arabic): no pixel differs by more than 6/255 on WebGPU or 4/255 on WebGL2. The repo's render
  proof passes on both backends and caught two bugs that were fixed. 711 tests pass.
- **Visible differences, intended.** Edge pixels move by up to 6/255; overlapping opposite-facing glyphs in
  one draw blend in instance order; one proof's tolerance was relaxed to one byte on up to three channels.
- **Breaking surface.** `msdfSchema` buffers are now `rect`, `color`, `effectColor`, `effect`; `uvRect`,
  `uvBounds` and `page` are gone.
- **Finding.** `flat` varyings are slow on this GPU (nine of them made the frame slower than the start).
- **Not done in part 1, now building as part 2:** buffer growth still creates new pipelines; Slug steady frame
  unchanged (0.755 ms); the pure TypeGPU path has the glyph table only; TypeGPU direct mode is still one draw
  per text; no R8 memory mode; no atlas prewarm or eviction; the baked atlas is still copied three times at
  load. Multi-range upload folding is left to the integrator because the host lane is editing the same file.
- **Unexplained.** One integration test (`font-binding-wire`) is killed with exit 137 on this machine; cause
  not separated from machine load. Part 2 is asked to establish it.
- **Wire needs handed to the engine lanes:** an effect flag per draw span (so mixed-style batches use the
  fill-only shader for unshadowed glyphs) and engine-owned atlas copy records.
- **Merged: unit 0, the correctness oracle** (`758b0a54b`, tag `sil-green-0`). 423 cases across 11 scripts,
  four alignments, fallback, spans, drop cap, ellipsis, exclusions, labels of 12–256 units, the adversarial
  fonts and 76 mechanism cases from the reviews. A seeded driver issues requests of 1–4 coalesced changes and
  compares every step with a cold layout (43,680 requests in the full tier). It compares what the renderer
  draws after patches are applied. Native and optimized wasm agree on every digest. Quick tier 3.4 s, full
  63 s native and 120 s in wasm. The frozen reference cannot be regenerated without two explicit flags.
- **Finding: the current engine is not always equal to a cold layout.** 75 of 43,680 seeded requests and 4
  scripted cases differ, each reproducible as one request. Largest family (48): adding, removing or restyling
  a span without changing length leaves stale style data, often visible (for example a font-size span on the
  last script run of a mixed-script label is not applied). 18 are valid inputs rejected incrementally but
  accepted cold. Also: lost unsafe-to-break flags at the edge of a reshaped window, 3 stale `measure` results
  after a width change. All are recorded in `KNOWN-DIVERGENCES`, a list that may only shrink.
- **Merged: HarfRust fork and size cuts** (`d012c2f4e`, tag `sil-green-1`); quick oracle tier green on the
  merged tree. Shaper wasm on the integration branch: 567.2 kB gzip.
- **Building: three engine lanes** off `sil-green-1`: geometry (1a and metric rescale), Unicode (1d plus word
  and sentence lanes), cluster (divergence fixes first, then 1c). Gather (1e) and host lanes told to merge the
  integration branch to pick up the oracle.
- **Not in the oracle yet:** inline objects, several paragraphs per root, columns, vertical modes, language
  and feature spans. `WordBreakTest`, `SentenceBreakTest` and a Tamil/Kannada font were not fetched by the
  oracle lane; the Unicode lane is fetching the two test files through the repo's sync script.
- **Merged: host part 1** (tag `sil-green-2`; nine commits; quick oracle tier green after merge; 1,132 JS and
  513 Rust tests pass on the lane). Interleaved medians, loaded machine:
  idle frame at 1,000 labels 0.196 → 0.042 ms in Node (Three's own traversal floor is 0.031); browser idle CPU
  at 200 labels 0.050 → 0.027 ms (competitor 0.010); moving 10 of 1,000 labels 0.204 → 0.046 ms; editing one
  of 1,000 labels and publishing 0.70 → 0.37 ms (main 1.40); mount of 1,000 labels 225 → 190 ms (main 247);
  `measureGlyphs` on a 25.9k paragraph 52 → 27 ms; `readGlyphs` full scan after a width change 6.07 → 2.85 ms
  (main 3.59); `glyphs()` on unchanged labels back to main's level. A setter makes 1 engine call instead of 3;
  the first `glyphs()` after a change makes 3 instead of 812.
- **Not improved by host part 1.** First set is unchanged (0.036 against 0.007 ms on main): it is the eager
  preparation, owned by unit 3. First frame barely moved (paragraph 37.7 → 37.0 ms; 200 labels 60.2 → 57.3).
- **Finding.** About 27 ms of a cold 35 ms paragraph in Node is first-execution cost (lazy wasm compile, JIT,
  first-use initialisation), independent of the font; the same content in a second root costs 4 ms.
- **Held, need a decision or a new path.** (1) An engine warm-up at `init()` needs an embedded font or a
  renderer-free measurement path. (2) The 19 ms font digest is the content identity used to converge font
  sources and validate transfers, so replacing it with a header hash is an identity decision; reading it
  faster gave nothing (compute-bound). (3) Compiling the font binding at font load instead of first use (12 ms)
  spends CPU and memory on fonts that are loaded but never used.
- **Behaviour changes in host part 1.** Tree changes are detected from Three's `added`/`removed` events, so
  code that writes `.parent` directly without dispatching events is not seen. `Text.measure()` no longer
  subscribes the text to bounding-box upkeep (reading `boundingBox` still does). Sticky measurement became
  read-driven rather than removed, because removing it doubled engine calls for set-then-measure. Seven
  existing test assertions were changed because they asserted the behaviour being removed.
- **Incident.** The host lane ran `git stash` on a clean tree and then `git stash pop`, which applied a
  pre-existing stash of the owner's (`stash@{0}`, "wip: msdf rename", from `feat/three-api`) into the lane
  worktree. The pop conflicted, so git kept the stash; all three stashes are still listed and intact. The lane
  reset its worktree. Side effect: conflict preimages were recorded in the shared `.git/rr-cache`.
- **Building: unit 3** (preparation and error model) in `experiments/sil-prepare`, off `sil-green-2`.
- **Merged: unit 1e part 1, column gather** (tag `sil-green-3`). Gather for prepared paragraphs is now
  column-at-a-time. Wasm gather stage, 25.9k glyphs (new / before / main, ms): font size 0.98 / 3.40 / 1.20;
  colour 0.90 / 3.44 / 1.16; 1,000 labels rewritten 0.91 / 1.81 / 0.94; scattered edits in 8,192 spans
  0.70 / 1.59 / 0.94. Whole operation: font-size publication 5.42 / 7.62 / 5.82; colour 2.89 / 5.44 / 3.94;
  1,000 labels rewritten 12.28 / 14.00 / 14.25. The sparse wins are kept (one of 1,000 labels: 0.0013 ms
  against 0.098 on main). Proven by a seeded property test (13 scenarios, 14 change classes) in which the
  retained result, a fresh gather and an independent row-by-row projection must agree bit for bit, and by the
  oracle. Measured first: forcing the non-diff path made every case slower, so the cost was the row
  projection, as the review said.
- **Not reached.** The model's 0.11 ms was not reached (0.98). Three cases where main narrows the work by
  change class stay far behind main at the gather stage: line height 0.93 against 0.07, a first-character edit
  0.88 against 0.09, one span of 8,192 recoloured 0.90 against 0.04. Gather has no change class to act on; it
  needs one accumulated per paragraph in `state.rs`. Held as part 2 until unit 3 lands, since unit 3 changes
  when preparation happens. The plan stage is now the larger part of a publication (1.3 against 0.8 ms).
- **Integrator fixes at this merge.** (1) Full-tier oracle showed two cases differing: both use the synthetic
  `rand` font, and the cause is the intended one — the fork turns `rand` off. Those two cases were re-frozen
  (reference set is now `254b4ddfe69776cc`); three listed divergences on that font no longer occur and were
  removed from the list. (2) The wasm oracle probe failed to build after the fork merge (it lacked the
  rebuilt-standard-library flag the shipped build now uses); fixed. **Lesson applied:** merges are now gated
  on the full tier, not the quick tier.
- **State at `sil-green-3`:** full tier native 423 of 423 cases equal, 0 unlisted divergences; wasm quick
  tier green. Shaper wasm 569.0 kB gzip.
- **Found by the gather lane, outside gather:** a debug assertion in positioning fires when a font-size span
  boundary falls inside a layout run and the span range moves (same family as the listed span divergences);
  the cluster lane owns that family.
- **Merged: renderer part 2** (tag `sil-green-4`; full oracle tier green after merge; pixels against the
  branch-start reference unchanged, largest difference 6/255). Capacity growth now creates 0 shader modules
  and 0 pipelines on WebGPU (growth edit 5.4–6.1 → 2.1–2.5 ms); on WebGL2 materials are still rebuilt because
  Three bakes storage attributes into textures there. Baked atlas pages are views of the loaded file (three
  copies removed); first frame for 200 labels 60.4 → 54.9 ms (competitor 33.2). A rendered front-face test was
  added. Per-range uploads are in, with no gain on contiguous edits. An opt-in single-channel atlas mode cuts
  GPU memory to 0.18 MiB for a paragraph (competitor 0.49) but **looks different** (8.7% of lit pixels differ,
  up to 120/255 at rounded corners), so it is off by default.
- **Correction from the lane.** The integration test killed with exit 137 was caused by the lane itself, not
  the machine: a hand-written codec mirror was not updated, the comparison failed, and the assertion library
  built a multi-gigabyte diff. Fixed; the earlier "also fails on baseline" observation was wrong.
- **Not done by renderer part 2, now building as two lanes:** Slug (steady frame still 0.755 ms) and the pure
  TypeGPU path (no effect variants, trimming or on-demand atlas; one draw per text).
- **Held: atlas prewarm API.** The renderer primitive exists; the public entry point needs shaping and a
  handle-level call owned by the preparation lane.
- **Known gap in checks.** The repository's full `check` stops at two clippy findings in
  `ascii_anchor_policy.rs` (code scheduled for deletion), so later steps of the check have not run on this
  branch. The Slug lane is asked to scope-allow them and report what the rest of the check finds.
- **New breaking surfaces (renderer).** MSDF atlas resource group: `texture` replaced by a `pages` token plus
  a `glyphs` table (an external renderer must exchange the token in-process); materials survive buffer growth
  on WebGPU; decoded atlas pages alias the loaded file's bytes.
- **Stopped: all six running lanes hit the account's weekly usage limit** on the top model (resets
  2026-11-23 15:00 America/Detroit). Nothing was lost; each lane's worktree holds its state:
  geometry (`glyph-wt-geometry`): stage clocks committed, the dense kernel and paragraph files written but
  uncommitted and unproven; Unicode (`glyph-wt-unicode`): dense kernel over the property closure committed,
  generator changes uncommitted, oracle tiers not yet run; cluster (`glyph-wt-cluster`): divergence fixes in
  progress, uncommitted, with a new regression test file; preparation (`glyph-wt-prepare`): stage 0 guards
  (crossing budget) committed, the flip not started; Slug (`glyph-wt-render`): clippy allows and early
  glyph-table edits uncommitted; TypeGPU (`glyph-wt-typegpu`): real-device parity harness committed, no
  renderer change yet. None of this is merged. The integration branch is unaffected at `sil-green-4`.
- **Cause.** Every lane, profile and review ran on the top model. Mechanical work (profiles, font fetching,
  harness building, merges, log upkeep) did not need it.

### 2026-11-21, after the usage reset

- **Decision (owner).** A breaking release is acceptable.
- **Decision (owner).** An editing session with `replace(start, end, insert)` may be public, on conditions:
  it must not reintroduce the edge cases that caused API errors before; it throws when misused; and it must be
  easy to understand, because "start" and "end" mean different things for glyphs and characters. Design rule
  taken from this: offsets are UTF-16 code units of the source text and nothing else (never glyph or cluster
  indices); an offset that is out of range, reversed, or not on a grapheme boundary throws a typed error
  naming the offset and the nearest valid boundaries; nothing is snapped silently.
- **Decision (owner).** Of the three first-frame options, only **compiling the font binding at font load** is
  approved. Engine warm-up at `init()` with an embedded font, and replacing the JavaScript font hash with a
  bake-time digest, are **not approved** and stay held.
- **Decision (owner).** Stale process guidance may be deleted, with a list of what was removed.
- **Decision (owner).** Match the model to the work from here on.
- **Salvaged.** Interrupted work committed as unverified checkpoints: geometry `a20cec258`, Unicode
  `2f5788bf7`, Slug `0231437a3`. The cluster worktree's files are staged but not committed (its commit hook
  needs dependencies installed). Preparation and TypeGPU worktrees were clean.
- **Dispatch, by model.** Top model, resumed with their context: cluster (divergence fixes, then 1c),
  geometry (1a), Unicode (1d), preparation model (unit 3). Opus, fresh: Slug; pure TypeGPU path; font binding
  at load. Sonnet: stale-guidance deletion; salvage. Integration (merge, full oracle tier, tests, this log)
  stays with the coordinator and is kept small.
- **Done: stale process guidance removed** (`038690bb1`). Removed from `publication-frontier.md`: "Roles and
  bounded context" (model and effort tiers per step), "Execution and completion gates", and the checkbox list
  of remaining acceptance gates. Removed from `decisions/retained-prepare-publish.md`: the per-wave
  measurement and size requirements; a supersession line now points to the new preparation decision.
  `session-handoff.md` had no such process section, so nothing was removed there. Candidates left alone
  because process text is interleaved with measurements or design: several chronological passages in
  `publication-frontier.md`, two in `retained-text-assignment.md`, and acceptance gates for unrelated
  features. Full list: `stale-guidance-removed-2026-11-21.md`.
- **Decision (owner).** Integrate, commit and push to the remote as each feature resolves, so no work is at
  risk. This replaces "push when the feature is done".
- **Pushed.** `experiments/segment-indexed-layout` and tags `sil-green-0` to `sil-green-4` are on
  `origin`. In-progress lane branches are pushed as backups (`experiments/sil-geometry`, `sil-unicode`,
  `sil-render`, `sil-prepare`, `sil-typegpu`); they hold unverified checkpoints and are not for review. No
  pull request is opened. From here: each lane result is merged, gated on the full oracle tier and the
  package tests, tagged, and pushed in the same step; lane branches are pushed at each hand-back.
- **Merged: divergence fixes** (tag `sil-green-5`, pushed). All seven families of "incremental differs from
  cold" are fixed at their cause and the known-divergence list is empty: the full tier now reads 423 cases
  equal, 0 scripted steps and 0 of 43,680 seeded requests differing, native and wasm. Root causes: a style
  refresh that copied the previous layout runs and kept stale style indexes outside the reshaped run (this
  one cause produced the 48 span cases, the 18 rejected-valid-input cases and the extra CJK layout run); a
  sparse reshape window that could not see what its unchanged left neighbour does to its first glyph (now
  shapes one cluster ahead; costs two more shaped units in two tests); a resize shortcut that skipped the step
  retiring a cached measurement and discarded the newly composed flow; a convergence test that could drop a
  final empty line; a direction flag not reset. All were reachable from the public API. Seven new regression
  tests each fail on the previous tag and pass now.
- **Integrator action.** 37 frozen cases had recorded the divergent result and were re-frozen (reference set
  `d8e1146486189b8b`). Checked before accepting: only incremental step digests and one recorded rejection
  changed; no cold-stage digest changed, so the cold reference the rewrite is judged against is untouched.
- **Note.** The lane tried to add waiver entries itself and the permission system blocked it; no waivers were
  added by anyone.
- **Merged: pure TypeGPU path, units 1–2** (tag `sil-green-6`, pushed; full oracle tier green). MSDF
  fragments are specialized by effect and quads are trimmed to ink with the same rule as Three. GPU pass for
  plain text −19% (0.0384 → 0.0310 ms), Devanagari −14%. The TypeGPU output now matches Three at the same
  camera with 0 pixels over tolerance (max difference 2/255); before, six scenes had pixels off by up to
  57/255. Labels did not improve: at 1,000 labels the cost is per-draw (1,000 draws, 2,000 bind-group calls,
  0.33 ms GPU, 0.6–0.7 ms CPU), which is what batching removes.
- **Found, not yet fixed.** Growing past 1,000 labels on the TypeGPU path raises a device error; likely cause
  is a reused draw keeping a bind group on a reallocated placement table. Assigned with batching.
- **Design accepted for batching.** Use the codec's existing indexed-transform mode for MSDF and bitmap (a
  per-instance transform index and one renderer-owned transform table), so moving a label is one 8-byte
  write and 1,000 same-font labels become about one draw. Slug stays in direct mode until its lane frees a
  buffer slot.
- **New behaviour to note.** On TypeGPU the first appearance of an outline or shadow compiles its pipeline in
  that frame; a custom colour transform no longer sees the empty part of a glyph cell.
- **Merged: unit 1d part 1, dense Unicode analysis** (tag `sil-green-7`, pushed; full oracle tier green,
  native and wasm). Fast-path membership is generated from the Unicode database as a property closure, not a
  script list. Unicode stage self-time in wasm at 22k units (before → after, µs): Latin 1,208 → 50; Cyrillic
  1,429 → 60; Arabic 1,319 → 69; CJK 1,554 → 261; Devanagari 1,325 → 1,357; Thai unchanged. Proven by an
  exhaustive kernel-versus-scalar comparison over 82.8 million strings, a 400,000-string fuzz, and all UAX
  conformance files through both paths. Bidi is now classified per bidi paragraph with counts exposed.
- **Costs and gaps of part 1.** Wasm grew by 8.8 kB gzip (the new table and kernel; the table re-encoding
  meant to offset it is not done). Bidi is about 25% slower on paragraphs with right-to-left text because
  they are classified twice. Indic and Thai text gain nothing (all residue). Whole-operation edit time
  against main was not measured.
- **Finding: the existing line breaker has UAX #14 bugs** not covered by the official test file (inherited
  from the library it was ported from): after an opening quote the break after the following unit is
  suppressed (`“A dog` has no break after the space; `«字字字` no break between the first two ideographs), and
  two state flags survive a required line break. The kernel reproduces the current behaviour bit for bit.
  **Default taken:** fix it, since correct multilingual line breaking is a stated requirement; it changes
  line breaks against main for text with opening quotes and changes cold references for the affected oracle
  cases, which will be listed and re-frozen as a separate commit that is easy to revert. Assigned to part 2.
- **Merged: font binding compiled at font load** (tag `sil-green-7`). The first `createText` no longer
  compiles the binding: 16.2 → 12.7 ms with a full 55 MB font in the browser, first frame 39.7 → 35.9 ms.
  Smaller than the 12 ms the profile suggested, because most of that figure was the atlas re-pack at first
  draw, which did not move. Total time from font load to first frame did not measurably change. Cost for a
  font loaded and never drawn: 3–8 ms of CPU at load and 0.3–4.4 MiB held until release.
- **Merged: unit 1a, dense run-local geometry** (tag `sil-green-8`, pushed; full oracle tier green, native
  and wasm). Run-local rows are seven f32 lanes computed by one kernel with the cut rule as a parameter.
  Stage self-time in wasm: 56 → 20 ns per glyph on Inter, Fredoka, Amiri, Devanagari and CJK (22k Inter: 1,232
  → 391–442 µs). A font-size step at 22k: 4.25 → 3.55 ms. **Costs:** the short-label stage is 12% slower
  (102 → 114 µs for 200 labels) because labels still copy glyph by glyph before the kernel; and the shipped
  wasm grew 9.9 kB gzip. Both are assigned to the lane's next unit. Whole-operation time against main was
  not measured.
- **Tested, not merged: Slug per-font glyph table** (`experiments/sil-render`). Instance data 112 → 40 bytes,
  upload per edit 84.5 → 27.6 kB, GPU memory for a paragraph 0.209 → 0.147 MiB, pixels identical to the
  branch-start reference except one pixel by 1/255. **The steady frame did not improve** (0.88 ms at 4×,
  flat): the time is in the fragment stage, not instance reads, so the fragment unit is where Slug's frame
  cost will move. The merge conflicts with the TypeGPU lane's module split in one file; the Slug lane is
  resolving it.
- **Finding: the repository's full check has been failing** at a benchmark conformance case since the MSDF
  glyph-table merge (the benchmark's MSDF oracle still expects a texture array). The package tests pass; the
  benchmark build and packed-consumer test had not been reached. The Slug lane is fixing it with the merge.
- **Watch: wasm size is rising again.** Unicode kernel +8.8 kB and geometry +9.9 kB gzip on top of 570 kB.
  Offsets not yet done: table re-encoding, deleting the staged writer, deleting retired paths.
- **Building.** Positioning (1b) started in `experiments/sil-positioning`. Unit 1c (cluster build) starts
  when the geometry lane's next unit merges, since both edit `refresh_styles_from_stream`.
- **Merged: Slug per-font glyph table** (tag `sil-green-9`, pushed; full oracle tier green). Also merged with
  it: the benchmark's MSDF oracle now reads the page token and glyph table, so **the repository's full
  `check` runs to the end and passes** (all package and app checks, 16 headless conformance cases, the
  benchmark build). The remaining failures were five planning-doc validator errors from documents written
  during this work; frontmatter added, validator now reports 0 errors.
- **New public surface.** `@pmndrs/glyph/core` exports `msdfBakedPages`, `MsdfBakedPages`,
  `MSDF_GLYPH_TABLE_STRIDE`, `MSDF_GLYPH_TABLE_LAYER_STEP` and `SLUG_GLYPH_TABLE_STRIDE`; an external renderer
  needs them. `slugSchema` buffers changed (five removed, a `glyph` buffer added).
- **Tested, not merged: pure TypeGPU batching** (`experiments/sil-typegpu`, `b8a19d05a`). MSDF and bitmap use
  indexed transforms with one renderer-owned transform table. Per frame at 1,000 labels: draws 1,000 → 1,
  bind-group calls 2,000 → 2, CPU 0.628 → 0.0043 ms, GPU pass 0.320 → 0.104 ms. Moving 10 of 1,000 labels
  0.615 → 0.010 ms. Editing one label 0.975 → 0.090 ms (same glyph count) and 7.55 → 1.05 ms (count
  changes). The device error when growing past 1,000 labels is fixed and has a real-device test. Still 0
  pixels over tolerance against Three, including new scenes for growth, moving labels and mixed effects.
  Costs: plain single text GPU pass 0.031 → 0.034 ms (two extra storage reads per vertex, not isolated);
  count-changing edits upload about 6% more bytes. Slug is not batched (no free lane). The merge conflicts
  with the Slug table in three files; the lane is resolving it.
- **Merged: pure TypeGPU batching** (tag `sil-green-10`, pushed; full oracle tier green; on the lane after
  merging with the Slug table: real-device parity 0 pixels over tolerance, 1,139 package and integration
  tests, and the full repository `check` exits 0). Numbers as logged above.
- **Finding.** With the glyph table Slug has only four buffers, so it can take a transform-index buffer
  like MSDF and bitmap and be batched the same way; no lane packing is needed. Assigned to the Slug lane with
  the fragment-cost unit.
- **Building.** Slug: fragment cost, then batching. TypeGPU: shared pipelines, then on-demand atlas.
- **Merged: unit 1d part 2** (tag `sil-green-11`, pushed; full oracle tier green, native and wasm).
  (A) The line breaker's opening-quote bug is fixed in the scalar and the kernel: `“A dog` can now break
  after the space, `«字字字` between the first two ideographs, and state no longer leaks across a required
  break. Proven by an exhaustive kernel-versus-scalar run over 106.9 million strings and the official test
  file on both paths. **This changes line breaking against main** for text with an opening quote; it is its
  own commit (`670cbc24a`). Two oracle label cases whose edit steps create the pattern gained one break
  opportunity and were re-frozen (set `126c1d9ef4c23603`); checked: only step digests changed, no cold-stage
  digest. (B) Right-to-left paragraphs are classified once: bidi at 22k Arabic 510 → 410 µs (original 391),
  so it is **still 1–5% slower than before the kernel work**, not equal. CJK Unicode stage 261 → 199 µs.
  (C) Per-lane resync predicates for local edits, with the reviewer's 400,000-string fuzz ported per lane and
  200,000 random edits for the script window. Wasm +0.17 kB gzip.
- **Correction.** Two mixed-bidi figures logged for part 1 (94 and 57 µs) were first-run allocation effects
  from too few iterations; the steady-state figures are 35 and 52 µs.
- **Interim: geometry unit 2** (not merged; full proof running on the lane). Run-local stage at 22k in wasm:
  metric change 1,265 → 299 µs; line height 1,264 → 15 µs (its own class now); 200 labels 104 → 67.6 µs, so
  the label regression is gone. Wasm size recovered only about 0.5 kB of the 9.9 kB the first unit added.
- **Shaper wasm on the integration branch: 589.8 kB gzip.**
- **Merged: geometry unit 2** (tag `sil-green-12`, pushed; full oracle tier green, native and wasm). Metric
  changes rerun the kernel from font-unit lanes; line height is its own class and skips advances and geometry
  (run-local stage 1,264 → 15 µs); labels hand lanes straight to the kernel (200 labels 104 → 67.6 µs, the
  earlier regression is gone). Whole operation against main, interleaved (ms): font-size publication at 25.9k
  6.19 against 8.08; Fredoka 6.02 against 8.17; letter spacing 5.31 against 7.15; 200 labels restyled 2.55
  against 3.21. **Still behind main: line-height publication, 6.71 against 5.63**; run-local is now 15 µs
  of it, so the rest is elsewhere on that path and is unprofiled (the gather change-class work is the
  suspect). Gather reading lanes showed no measurable gain. A new cold-equality test covers size, line
  height, spacing and a mixed span at a non-round size on two fonts.
- **Size not recovered.** The geometry work stands at about +9.4 kB gzip. The staged writer that remains
  serves only line-edge islands; deleting it needs positioning to hand island lanes directly, which goes to
  the positioning lane.
- **Merged: pure TypeGPU shared programs and on-demand atlas** (tag `sil-green-12`). All MSDF fonts share one
  program per effect variant (a second and third font now create 0 shader modules and 0 pipelines; before, 2
  and 2 each). Only drawn glyphs take GPU memory: atlas bytes with a full-font bake 41.9 MB → 0.26 MB, with
  an ASCII bake 2.06 MB → 0.26 MB; mount plus first frame for one text 8.6 → 1.3 ms. Editing to a
  never-drawn glyph costs 0.02–0.05 ms more at the median (0.075 → 0.120 ms at 1,000 labels). Parity with
  Three stays at 0 pixels over tolerance, including new scenes where glyphs arrive over several frames.
  Single-channel mode exists; its memory figure is computed, not measured.
- **Lanes finished and deleted:** `experiments/sil-geometry`, `experiments/sil-typegpu`.
- **Building: unit 1c** (dense cluster build) in a fresh `experiments/sil-cluster`.
- **Tested, not merged: Slug batching and Slug fragment cost** (`experiments/sil-render`).
  Fragment profile by injected shader variants (paragraph at 4×, ms): shipped 0.89; flat colour 0.16; band
  lookup only 0.16; so nearly all the time is curve visits (about 6.8 per pixel, each a dependent reference
  load, two curve loads and a solve). Covered pixels barely matter, so quads were not trimmed. Implemented:
  one texel per band entry holding the curve's control points (one load per visit), an exact skip for curves
  wholly beyond the half-pixel window, unsigned addressing. Steady frame, interleaved: paragraph 4× on WebGPU
  0.904 → 0.666 ms; 200 labels 1.377 → 1.007; WebGL2 paragraph 1.444 → 0.966; labels 2.557 → 1.684. Pixels
  identical to the branch-start reference except one pixel by 1/255.
- **Held by the integrator: the fragment commit.** It trades GPU memory for speed: each band entry is 16
  bytes instead of a 2-byte reference to a shared curve. An ASCII page goes 96 → 264 kB; a full-font bake is
  estimated (not measured) at about 11 MB of band curves against 1.4 MB of references. The owner's goal is
  no axis behind main, so it is not merged as is. The lane is asked to measure the full-font figure and make
  band curves resident on demand (only for glyphs in use), as MSDF now is, so typical text does not pay it.
- **Slug batching** matches the old per-text output except one pixel by 1/255; against Three the Slug scenes
  have 2–5 pixels over tolerance that predate batching and were budgeted in the parity script with a comment.
  Its merge conflicts with the TypeGPU atlas merge in two files; the lane is resolving it.
- **Tested, not merged: unit 3 stages 0–2, the preparation model** (`experiments/sil-prepare`). Setters now
  validate and mark dirty with zero engine calls; a read prepares that one paragraph; the frame prepares
  everything dirty in one call, then publishes. Engine calls for 200 labels: mount plus first frame 401 → 2;
  200 setters 200 → 0; 400 overwriting setters plus a frame 401 → 2; restoring the published value plus a
  frame 3 → 0; `createText` 1 → 0. A colour change no longer runs layout (asserted in Rust). A keystroke in
  a 4,950-unit paragraph sends under 512 bytes instead of 10 kB. Lone surrogates become U+FFFD and are
  counted. A per-paragraph change class since the last publication (none, paint, origin, metric, content,
  with dirty unit and line intervals) is exposed for gather. Proof on its base: full oracle tier native and
  wasm, 1,175 Node tests including React and Vue, a crossing-budget test and a conformance suite run against
  Three, react-three-fiber, Vue and TypeGPU-direct. Benchmark rows that ended at a setter are split into
  setter, setter + read and setter + frame, each asserting a layout digest.
- **Numbers (loaded machine; read the shape).** Setter spans drop to main's level or below (first set at
  1,000 labels 15.4 → 4.2 µs, main 12.0; overwrite at 1,000 labels setter + frame 775 → 151 µs, main 1,150).
  Mount plus frame at 2,000 labels 384 → 113 ms (main 564). Interleaved edit-read-publish stays a win (11.7
  ms, main 133.7).
- **What the flip did not fix, stated by the lane.** Typing one character is not faster end to end (insert
  plus read 2.03 ms, main 1.69): the smaller request did not move it, so the cost is in the Rust stages and
  validation. Dense rewrite plus frame is still 20–38% behind main (rewrite 64: 0.82 against 0.59 ms): that
  is per-label engine cost. Colour-only frames still grow with root size because gather re-reads the whole
  paragraph. Mount plus read is still superlinear (stage 3). Edit-proportional validation in Rust was not
  done.
- **Defects the rewrite of old tests surfaced, both fixed:** a frame batch could exceed a per-request style
  limit each setter had respected; a prepared lease leaked when a removal committed.
- **Breaking changes recorded** (the owner accepted a breaking release): a setter no longer prepares and
  cannot throw an engine status; lone surrogates no longer throw; `commitState()` `pending` also means "not
  yet prepared"; a failed preparation surfaces at the read or the frame.

### 2026-11-21, ship-gate decisions

- **Decision (owner): operating mode.** First get the product ready to ship; then every commit stays
  shippable; then hardening and performance. Beating v0.1.0 is the minimum bar; beating ultra-text is a nice
  claim; beating main is not required if overall performance is better.
- **Decision (owner): aggregate performance.** A row that got slower, has no clear fix left and fits in
  about 4 ms rides until after ship-ready.
- **Decision (owner): ship-gate scope.** Editing support is part of the gate. Wasm size rides. The UAX #14
  opening-quote fix stays. The direct-TypeGPU Slug mismatch with Three is fixed before ship. The oracle
  covers decorations, several paragraphs per root, inline objects and multi-region flow before ship. The
  quiet-machine comparison runs once at the gate with all lanes paused. The owner reviews a one-page API
  summary before docs are written. Landing is one draft PR on top of the existing stack, when ship-ready.
- **Merged: preparation model stages 0–2 and the Slug work** (tag `sil-green-13`, pushed). The first
  verification of the combined tree failed. Two failures were a stale benchmark dependency cache caused by
  untracked profiling scratch left in the worktree (moved out; the benchmark's dependency scan is now
  limited to its own pages). Clearing it exposed one real bug from the preparation change: a material or
  decoration-colour change on decorated text was treated as paint-only and published a stale material id,
  because decoration records bake material and colour at positioning time. Fixed (`6a51cd428`) with tests.
  The oracle did not catch it; a render proof did, which is why decoration coverage is now being added.
- **Merged: unit 1c and Unicode part 3** (tag `sil-green-14`, pushed). Verified on the combined tree after a
  clean rebuild: full repository check exits 0; TypeGPU real-device parity; both render proofs on WebGPU and
  WebGL2; live check; full oracle tier native and wasm at 423 equal, 0 divergences. Unit 1c: mid-paragraph
  insert at 22k, whole step in wasm against `sil-green-12`: Inter 6.65 → 4.31 ms, Fredoka 7.34 → 4.65, Amiri
  9.98 → 7.28, Devanagari 11.96 → 9.20, CJK 8.58 → 6.36; the build reports exactly which cluster ranges
  changed, proven by a shadow build running the old comparison beside the new one. Wasm +8.8 kB gzip.
  Unicode part 3: lazy word and sentence lanes (an edit nobody queries does no word or sentence work;
  windowed recompute after an edit; Unicode 17 word and sentence tests permanent), and three-stage tries
  (our tables 141.6 → 80.7 kB, wasm −5.1 kB gzip, every lookup checked for all code points).
- **Tested, not merged: unit 1b positioning** (`experiments/sil-positioning`). Measurement stage about
  620 → 35 µs at 22k; a width or alignment change that moves no break costs a third (LTR) to a sixth (RTL)
  of before; cold, edit and moved-break positioning 15–40% faster. `measure()` after a width change against
  main: Inter 1.27×, Fredoka and Amiri about 2×. Wasm +5.9 kB gzip. Built on `sil-green-8`; the lane is
  merging the current branch and re-proving.
- **Process change.** Browser proofs now run on the integration tree, after a clean rebuild, before every
  tag; previously they ran only on lane branches.
- **Lanes deleted after merge:** `experiments/sil-cluster`, `experiments/sil-unicode`.
- **Merged: unit 1b positioning** (tag `sil-green-15`, pushed). Verified on the combined tree after a clean
  rebuild: full repository check exits 0; TypeGPU real-device parity; both render proofs on WebGPU and
  WebGL2; live check; full oracle tier native and wasm at 423 equal, 0 divergences. Wasm stage at 22k,
  centre-aligned: measurement 632 → 46 µs (Inter), 662 → 31 (Amiri); width change with the same breaks
  844 → 281 (Inter), 1,714 → 308 (Amiri), 2,178 → 412 (mixed bidi); cold positioning 855 → 616 (Inter).
  `measure()` after a width change, whole operation against main: Inter 0.46 against 0.36 ms; Fredoka 1.07
  against 0.48; Amiri 0.41 against 0.20 — all under 4 ms, so they ride. Not done: lines with edge records,
  decorated paragraphs and gap-justified lines take no numeric repass. Shaper wasm is 601 kB gzip (rides).
- **Tested, merged pending proofs: Slug parity on direct TypeGPU** (`670cc248a`). The mismatch with Three
  was not a formula difference: where a pixel centre sits exactly on a glyph edge, the last bit of an
  interpolated coordinate decided coverage, and the two renderers round vertex positions differently. Both
  shaders now sample 1/10,000 of a pixel off centre, which resolves ties on the same side as an exact CPU
  reference. Result: 0 pixels over tolerance against Three on every Slug scene (largest difference 1/255),
  budgets removed; no pixel moved more than 2/255 against the branch-start reference; steady frame level.
  Limit: at about 1,000 px per em, rounding could approach the offset and ties could reappear.
- **Written for owner review:** `api-summary-for-review.md` — every public name added, changed or removed
  since v0.1.0, read from code, plus proposed shapes for `onLayout`, the editing queries, the editing
  session and the error surface, with fifteen naming questions. Findings: the published `exports` map is
  unchanged; today's `caretForOffset` snaps an offset inside a cluster to its start and `selectionRects`
  swaps and clips ranges silently, which conflicts with the owner's "nothing snapped silently" rule; two doc
  comments are wrong. Editing support is held until the owner answers.
- **Merged: Slug parity on direct TypeGPU** (tag `sil-green-16`, pushed). Verified on the combined tree after
  a clean rebuild: glyph package tests, TypeGPU real-device parity, both render proofs on WebGPU and WebGL2,
  live check. The full repository check was not re-run for this shader-only merge (it passed on the lane's
  branch and at `sil-green-15`). Ship-gate item closed.
- **Tested, not merged: error model (unit 3 group A)** (`experiments/sil-prepare`, `8cda3229a`). A failure in
  one paragraph empties that paragraph only; `maxTextUnits` (default 65,536) throws at the setter; every
  engine call goes through one gateway that recovers from a trap by replacing the instance and restating
  fonts and roots; a failed frame is retried once. Capped-memory test now permanent: at 500–4,000 pages only
  the oversized paragraph is refused and siblings are unaffected; at 300 pages the root's publication no
  longer fits, reads still work, and shrinking or disposing the victim recovers. No cap leaves a root dead.
  Also in that lane: mount linear in label count (4,000-label frame 3.4 s → 109 ms) and per-paragraph
  measurement interest. Settled: the slow colour-only reading was machine load (119 / 124 / 126 µs across
  three builds); typing is 44% shaping because the whole run is reshaped, and validation is 7.6 µs, so the
  typing gap belongs to local edits. Not done: publication failures still discard the root; failure
  inventory and interleaving fuzz; a per-text error surface on TypeGPU-direct. Proven on a base before the
  cluster-build and positioning merges; the lane is catching up before it merges.
- **Question from the owner: pixi3d.** The refactor does not run in the pixi3d checkout
  (`/Volumes/Depot/Developer/text`, `feature/pixi3d`), which is untouched. `packages/glyph-pixi3d` exists
  only on that branch, largely uncommitted, and was built against the old Slug and MSDF schemas and
  synchronous setters, so official integration is a port. Awaiting the owner on whether it is in the ship
  gate and who commits the uncommitted work.
- **Decision (owner): API summary approved** with the recommended answers, except lone surrogates.
- **Decision (owner): lone surrogates get no public API.** They render as the replacement character instead
  of throwing, and that is all: `Text.replacedSurrogates` is removed and no count is added anywhere.
  `text.text` returns the string as assigned.
- **Decision (owner): PixiJS 3D support is part of 0.2.0.** The owner's pixi work was committed locally on
  `feature/pixi3d` (`2ecb36411`; hook bypassed for two unused-symbol warnings in the demo app; not pushed).
  Left out of that commit and untouched on disk: 52 GB of untracked demo assets and new app files, the
  vendored private beta tarball, two scratch directories. The renderer package is being ported onto the
  integration branch against the official public release, proven by a pixel comparison against Three; demos,
  examples and apps stay behind; the private beta tarball must not enter the public repository.
- **Building.** Editing support, engine half (`experiments/sil-editing`): offset map, carets, hit testing,
  movement, selection rectangles, with property tests over the oracle corpus. PixiJS 3D port
  (`experiments/sil-pixi3d`). Oracle coverage (`experiments/sil-oracle`). Preparation lane: catching up, then
  frame integration and `onLayout`.
- **Merged: error model, unit 3 stage 4** (tag `sil-green-17`, pushed). Verified on the combined tree after a
  clean rebuild: glyph package tests 1,234 of 1,234; TypeGPU real-device parity; both render proofs on WebGPU
  and WebGL2; live check; full oracle tier native and wasm at 423 equal, 0 divergences. The full repository
  check passed on the lane's merged branch and was not re-run on the integration tree for this tag.
- **Merged: PixiJS 3D renderer** (tag `sil-green-18`, pushed). Package `@pmndrs/glyph-pixi3d`, public, against
  the official `@pixi/3d` 0.1.0 (MIT, published 2026-11-12) and `pixi.js` 8.23 as peer dependencies; both
  earlier patches dropped; nothing from the private beta copied. Techniques carried: bitmap, MSDF/MTSDF with
  outline and shadow, Slug, decorations; also spans, `split()`, anchors, custom materials. Verified on the
  combined tree after a clean install and rebuild: full repository check exits 0; glyph package tests; the
  package's own check (34 tests); new `benchmark:pixi3d-parity` (27 scenes against Three on WebGPU and
  WebGL2); TypeGPU parity; both render proofs; live check. The Rust engine is unchanged by this merge, so the
  oracle was not re-run. Parity: WebGPU within tolerance on every scene (max 2/255) except 13 of 74,484
  pixels in one outline scene; WebGL2 Slug at most 13 pixels over; WebGL2 bitmap up to 1.63% of lit pixels
  over; each difference is a named budget with its cause. Gaps: MSDF uploads every baked page on PixiJS 3D;
  no ordered `TextGroup` equivalent; decorations, `split()` and instancing have unit tests but no parity
  scene; no performance numbers. Left behind: the demo app, the GLYPH//BREAKER shader bit, two demo skills.
- **Needs owner sign-off: three new `/core` names** the port required: `createDecorationCodecProgram` and
  `decorationSchema`; `SlugBandResidency` and `SLUG_RESIDENT_BAND_CURVE_WIDTH`.
- **Tested, not merged: oracle coverage** (`experiments/sil-oracle`): 165 new cases (decorated text and
  effects 84, several paragraphs per root 27, columns and regions 38, inline objects 16); full tier 588 cases
  and 54,240 requests. It now catches the decorated-text material bug. Three new engine divergences recorded,
  not fixed: paragraph draw order under ranked scopes depends on history; removing every paragraph from a
  root leaves its glyphs drawn and the next request rejected; a borrowed-glyph read after a no-op on a
  clipped paragraph is stale. Findings: inline objects are accepted and validated but no layout stage reads
  them; regions were exercised only as horizontal rectangles. The lane is catching up with the integration
  branch before the coverage merges.
- **Merged: oracle coverage** (tag `sil-green-19`, pushed; full tier native and wasm: 588 cases equal, 54,240
  requests, 0 unlisted divergences; reference set `9eec1a5a309ffe3f`; every pre-existing case byte-identical).
  Ship-gate item closed for coverage. One of the three reported divergences was retracted: the "emptied
  root" case was a bug in the oracle's own driver (removals were not sent when a step removed every
  paragraph), fixed; an emptied root equals cold. **Two engine divergences stand** and are listed: (1)
  paragraph draw order under ranked scopes depends on history (lead: `validate_lifecycle_input` rebuilds the
  pending order from the already rank-permuted list, and `prepare_lifecycle` permutes again); (2) a
  borrowed-glyph read after a no-op on a clipped paragraph is stale (lead: `append_paragraph_measurement`
  keeps the previous clipped-inspection mode when nothing is pending, regardless of the views requested).
  Both leads come from reading the code, not from a fix. A fix lane has started.
- **Decision (owner): the editing API is the minimum for building an editable text field.** Six methods and
  one error type: `caret`, `hitTest`, `move`, `boundary`, `rangeRects`, `replace(start, end, insert)`, and
  `TextOffsetError`. Dropped from the approved shape: `setMarkedText`, `markedRange`, `unmark` and the session
  object (`text.edit()`, `dispose()`); an application tracks its own composition range and draws it with
  `rangeRects`. Word and sentence lane maintenance is automatic rather than switched on by a session. Not in
  scope and never planned: caret or selection rendering, selection state, clipboard, undo, keyboard or
  pointer handling. The old `caretAt`, `caretForOffset` and `selectionRects` are removed in this release.
- **Tested, not merged: editing support, engine half** (`experiments/sil-editing`, `252220fe3`, pushed).
  Offset validation, carets, hit testing, movement, unit boundaries and selection rectangles as Rust queries
  over prepared layout; nothing runs at layout or edit time. Six properties hold on all 423 fixtures of the
  oracle corpus at the time, across 14 scripts (round trip of hit test and caret; forward then backward;
  visual walks visit every stop once; unit ranges tile the text; selection rectangles never overlap and cover
  the advances drawn; carets after an incremental edit equal a cold layout), plus 25 hand-written cases. Wasm
  unchanged (nothing exported yet). Fixed in passing: a same-length letter edit left the sentence lane stale.
  Not proven on a real font: conjunct handling and right-to-left ligature carets. Caret result gains
  `secondary` (split caret at a bidi boundary) and `clipped`; pending owner approval. Twenty-two judgement
  calls are listed in the lane's report (word movement follows the macOS convention, and so on).
- **Found by the editing lane: four layout faults in the engine's cold layout,** all frozen in the oracle
  reference as if correct: glyphs before an ellipsis drawn 288 units left of their pen (four fixtures); the
  ellipsis on the wrong side of a right-to-left line; a right-to-left line filling the left exclusion slot
  first; empty and newline-only text getting no line. A fix lane (`experiments/sil-layout-faults`) has
  started; the affected cold references will be re-frozen only after checking that just the faulty lines move.
- **Merged, tag pending verification:** the ranked-order fix (a ranked paragraph's authored order now travels
  with its id; reachable through `renderOrder` in a `TextGroup`) and unit 3 stages 5–6 (publication hold,
  nested renders, R3F scheduler job, on-demand invalidation, `onLayout` on all four integrations, root
  `onError`, per-text errors on TypeGPU-direct, `<GlyphErrorBoundary>`, typed input error, removal of
  `Text.replacedSurrogates`, API docs, `migration-from-0.1.0.md`). The second reported divergence (stale
  borrowed glyphs after a no-op on a clipped paragraph) was investigated and is not an engine bug: the
  incremental result is the documented one; the oracle compares against a cold layout that never demanded
  the inspection. Its entry stays listed as an oracle-contract finding.
- **Known limit, being worked:** without `root.attach(scene)` the first frame prepares and publishes together,
  so `onLayout` cannot position before frame 1. The preparation lane is making the first frame exact without
  `attach`, or adding a loud warning if that cannot be done soundly.
- **Tagged `sil-green-20`** (pushed): the ranked-order fix and unit 3 stages 5–6 (frame integration,
  `onLayout`, error surfaces). Verified on the combined tree after a clean rebuild: full repository check
  exits 0; glyph package tests; PixiJS 3D package check (34 tests) and parity suite; TypeGPU parity; both
  render proofs; live check; full oracle tier native at 588 cases equal, 0 unlisted divergences.
- **Built, on the preparation lane's branch:** the first frame is exact without `root.attach(scene)`. When a
  layout callback fires after the traversal has begun, the root recomputes the scene's matrices once before
  syncing transforms. Proven in plain Three with and without `attach` (frame-1 renderer bytes equal a scene
  with the positions preset) and for react-three-fiber in a real browser canvas (callback before traversal;
  frame 1 carries the callback position; on-demand loop renders only after a setter). Cost: one extra matrix
  pass in a frame where a callback fired late.
- **Merged: preparation lane, final ship-gate unit** (tag `sil-green-21`, pushed). Proof on the lane's branch
  at the same code: oracle full tier native and wasm (588 equal, 0 unlisted divergences), 1,303 Node tests,
  conformance across four integrations, full repository check exit 0 including the new R3F browser probe,
  PixiJS 3D package check and parity suite; full native oracle tier re-run on the integration tree after the
  merge. Contents: exact first frame without `root.attach(scene)`; a publication that does not fit no longer
  fails its siblings (the planner withholds the largest paragraph from the rebuilt root; the victim reports
  the error and draws nothing until its input changes); a scripted failure inventory (9 scripted failures
  asserting who is told, what state remains and how it recovers; 14-row table in `failure-inventory.md`); a
  seeded interleaving fuzz (64 seeds × 200 steps by default; 400 × 400 once) asserting no engine call returns
  an error, no read or frame throws, the engine is never replaced, and final glyphs equal a cold text;
  `api-summary-for-review.md` updated to what was built.
- **Found by the fuzz:** after a font is disposed while a text still names it, the next setter threw a plain
  error attributed to whatever property was written; it now reports a `GlyphInputError` at `['font']`.
- **Not done, held until after ship:** the Rust engine still discards the root when a prepared publication
  cannot be delivered, so the recovery frame lays the other paragraphs out again; a discard-free path needs a
  staged-lifecycle rollback through the gather and plan. The failing frame reports the error on every text of
  the root, not only the one later withheld. GPU device loss is not detected.
- **Building: editing exports.** The five query exports and ABI version 2 are committed on the editing
  branch; `replace` and the host methods are written, not yet committed. Shaper wasm 606 → 651 kB gzip with
  the exports (+23 kB word and sentence segmentation, +22 kB queries); size rides until after ship. Integrator
  decision: `replace` carries its explicit range into the engine instead of relying on the whole-string diff,
  because the diff can attribute an ambiguous insert to a different position and so a different style span.

## 2026-11-21 (late): staging merge and handoff

- **Layout faults: tested, staged.** Five fixes (island blocks at their pen, visual-order ellipsis, reading-order
  exclusion slots, lines for empty text, hung spaces charged to ellipsis lines). 32 oracle cases re-frozen.
- **Editing: tested, staged.** Six methods plus `TextOffsetError`, ABI 2. `wire` lanes of all 588 cases re-frozen.
- Both merged on `experiments/sil-staging-22` (`495396a3d`), full oracle native and wasm green, full verification
  passing. **Held** off the integration branch until Justin accepts the re-freeze.
- Decision: re-freezes are done on a staging branch, never on the integration branch, until accepted.
- Disk: 26 GB of session scratch removed from the boot volume; agent output now goes to Depot scratch.
- Handoff with a plan for every remaining unit: [segment-indexed-layout-handoff.md](segment-indexed-layout-handoff.md).

- **`sil-green-22`: merged.** Justin: "You have to integrate homie no rogue branches." Staging merged into the
  integration branch, tagged, pushed; `sil-layout-faults`, `sil-editing`, `sil-staging-22` deleted (local, remote,
  worktrees). Faults and editing are now **merged**. No lane branch is open.

- **`sil-green-23`: PixiJS 3D is a subpath export.** Justin: "pixi3d is not a separate package it is a subpath export just like three and type gpu." `@pmndrs/glyph-pixi3d` deleted; `@pmndrs/glyph/pixi3d` added with optional peers; a test proves the root, `core`, `three` and `typegpu` entries import no PixiJS. Full verification passed on the lane; merged, pushed, lane deleted. Decision: new renderers are subpath exports.

## 2026-11-22: ports of open PRs

- **`sil-green-24`: #317 and #314 ported, merged.** Shared Three storage survives a retiring draw; the placement
  table, never freed on r185/r186, is now released; browser imports work without `process`.
- **`sil-green-25`: scene-unbind crash fixed, merged.** Removing a root's last text no longer mutates
  `scene.children` during Three's traversal; removal is deferred to a microtask.
- **`sil-green-26`: #316 ported, merged.** Line glyph spans are written on every view; the bug only reproduced
  under `semanticViews: 'measurement'`. Two oracle cases added (590); no existing reference moved.
- Decision (Justin): port #317, #316, #314; #311 not ported. Triage of the other open PRs is in the handoff.
- Held: compile-only storage leak; codec buffer growth across empty/revive cycles.

- **Nine open questions answered (2026-11-22)**; see section 4 of the handoff. New ship-gate units: port #311, PixiJS 3D `replace`, inline-object verification. Then docs, then the quiet comparison.

## 2026-11-22: scope widened, headline evidence, six lanes

- **`sil-green-27`**: #311 ported; PixiJS 3D `replace`; full verification of the combined tree passed (590 oracle cases native and wasm, 1,432 package tests, seven browser proofs, `pnpm check`). Inline objects found to have no public input or result; decision pending.
- **Headline benchmark vs main** ([record](benchmark-main-vs-0.2.0-2026-11-22.md)): edits 1.5–2.2× faster; width sweep same to 14% slower on Latin, faster on bidi; `measure()` after a width change 2–4× slower; small ASCII frame 1.2× faster with 59% of time in shaping.
- **Decision (Justin):** local edits, culling, the smaller items and the experiments are resolved in 0.2.0. No ascii.rest grid scenario is built now. For the three headline problems, brainstorm when the fix is not obvious.
- **Building:** scoped gather, culling, shaping fast path with reshape-only-changed and run cache, two experiment lanes, one fix lane. Each merges as it reports green.

- **`sil-green-28`: culling merged.** Every built-in draw is culled from the records it draws; no new API. Decision (Justin): custom-material draws must not simply stay unculled — users need an opt-out and a way to override the bounds. A follow-up lane builds that.
- **`sil-green-29`: bidi class lanes merged** (first analysis experiment).
- **Decision (Justin): the RTL gap rides; no second bidi resolver in 0.2.0** ([decision](decisions/rtl-bidi-resolver-deferred.md)).
- **Usage limit:** the four top-model lanes (scoped gather, shaping, both experiment lanes) stopped on the Fable limit (resets 2026-11-23 15:00 America/Detroit). Each lane's work was committed as wip and pushed as a backup branch; nothing was lost.

## 2026-11-22 (evening): decisions and merges

- Merged since the last entry: `sil-green-38` cluster splice; `-39` fixes-lane housekeeping; `-40` typing-at-end splice; `-41` lone-mark negative-spacing fix and guard cases; `-42` the simple-text fast path.
- **Decisions (Justin):** re-freeze and land all six held results (grapheme-run fix, empty-text ink, start/end-correction shortcut, revision-preserving replacement, narrowed writes, `measure()` stopping after flow); keep the fast path and investigate why only pixel fonts qualify; install `kimun` 0.46.1 (pinned in `mise.toml`) and run it with `fallow` as a lane gate.
- Inline objects: Justin asked what they are for and how they differ from font fallback and exclusions; answered in chat, decision pending.
- **Decision (Justin, 2026-11-22): inline objects deferred to 0.3.0.** Icons and symbols go through the font stack; wrap-around layouts use exclusions. Meshes, widgets and images inside a sentence need four new public pieces (input, per-object box in the result, offset rebasing in `replace`, lifting the one-object cap) and get their own design.

## 2026-11-22: wrap-up

- Merged through `sil-green-49`: Unicode SIMD class stage (`-47`), size cuts and fork features (`-48`), runtime
  outline decoding moved into `font-baker.wasm` (`-49`). Core shaper 648.3 kB gzip.
- Decisions (Justin): only core shaper size matters; one baker, no second baker module; tables stay gzip-tuned; Rust
  cleanup pass waits until the open lanes land; inline objects deferred to 0.3.0.
- Wrap-up state of every open lane, and what is left before release: [handoff](segment-indexed-layout-handoff.md).

- **`sil-green-50` (local):** re-freeze items 3–4 (typing fix, narrowed writes) and the size lane's last cuts merged; combined tree verified (clippy, both oracles 596 equal, all shaper tests, package tests). Core shaper 611.0 kB gzip. Not pushed: lane pushes were refused by the permission system, so pushing waits for Justin. Open: `experiments/sil-exp-unicode` (mixed-bidi regression, last commit wip).

- **`sil-green-51`:** mixed-bidi edit lane finished and merged (edits that split or merge runs reshape only those runs; empty-text check ahead of incremental shaping; mixed Arabic/Latin edit rows 0.52–0.81 of main). Full verification green. All lane branches merged and deleted; only the integration branch is pushed.
- **Decision (Justin, 2026-11-22): build all three `measure()` fixes now** — C (placement segments at publication), B (keep positioning's predecessor across a read), D (lazy per-line glyph counts). A lazy count read after a later edit answers for the measured text (1a). Re-freezing the references this moves is approved, with row-level proof. Measuring before the first publish and the exact first frame are hard requirements. Lane: `experiments/sil-measure`.
- **`sil-green-52`: `measure()` lane merged (Justin: "measure is the thing you do a lot").** A summary-only read stops after flow layout; positioning runs at publication or the next glyph read against a kept predecessor; summary glyph facts are lazy and answer for the measured text. 56 oracle cases re-frozen (only `view.measured_first`). `measure()` reading width 1.03→0.64 ms (main 0.56); reading `glyphCount` 1.01→1.22 ms; 22k sweep +7% under load. Next: a regression sweep across all rows, and a dedicated glyph-facts export to grind the rest down. Known gap: reading deferred facts after an engine restart with changed text throws.
- **Decision (Justin, 2026-11-23): core size next goes after `engine::state`** (291 kB raw; `PlannerState::prepare_upsert` 43 kB, likely inlining), **then splits cold setup and validation code into a crate built for size (`opt-level = "z"`) while hot loops stay at speed.** No CI bundle-size gate for now. Starts after `experiments/sil-facts` (regression fix, editing `state.rs`) lands; `experiments/sil-monos` (rope core, duplicate generics) runs meanwhile.
- **`sil-green-54`:** lazy-glyph-fact regressions fixed (every flagged row at or below sil-green-51, size-only measure gain kept, no re-freeze). Open package bugs: disposed-unpublished texts count toward the pending-mutation limit; per-text ID hash registry collides (main too). TypeGPU 'move 1000' Labs failure is a benchmark-script stub bug.
- **`sil-green-55`/`-56`:** monomorph collapse merged (core shaper 596.0 kB gzip; duplicate generic bytes 99.5→39.7 kB; bidi paste-middle +2.5% from the rope's indirect per-record call, fix assigned to the state-size lane); lifecycle fixes merged (never-published disposed texts retire at once; per-text id scopes with collision probing; TypeGPU bench stub). Open question for Justin: `TypeGpuResource.bind` is optional in the type but required by indexed spans.
- **`sil-green-57`:** engine::state size pass merged (paragraph construction out of line, shared init/search/compare, cold failure path; rope per-record fast path restores bidi paste-middle). Core shaper 561.6 kB gzip on the merged tree. Cold-code crate measured at under 1 kB gzip ceiling and not built. Structural split for the kimun score running on `experiments/sil-structure`.
- **`sil-green-58`:** structural split merged (Justin approved +2 kB gzip): kimun D+ 65.4 → C+ 76.1; state.rs into 25 modules; worst functions 118/102/93 → 8/11/9. Core shaper 563.1 kB gzip on the merged tree. Two frame rows read ~+8% once each (22k type-end, bidi paste-middle): recheck in the quiet comparison.

- **2026-11-23: the ~+8% frame rows after `sil-green-58` are noise.** Fable lane, 18 interleaved pairs of `-57` vs `-58` on the headline harness plus in-process stage probes: 22k type-end and bidi paste-middle at 1.00 ± 0.015 on every statistic; the split added no per-glyph or per-record call boundary (rope fast path untouched, +792 bytes of code). No fix needed; the quiet-machine comparison can bound it tighter. Evidence: `/Volumes/Depot/Developer/glyph-scratch/frame8/`. Lane branch deleted with no commits.
- **`sil-green-59`: pre-ship bug lane merged.** Deferred glyph facts answer after an engine restart (unchanged, edited, published, disposed); a never-rendered `split()` copy compiled with `compileAsync` releases its storage (gap left: a `Glyphs` compiled in a scene with no Text root); culling detects a deeper ancestor moved into an opted-out `TextGroup`; the `-54` lifecycle bugs were already fixed at `-56`; the oracle driver plans only host-sendable columns (rejections 6 → 1, no re-freeze). The last rejection is an engine bug (ZWNJ in an Arabic cluster split across fallback fonts `[inter, amiri]`, rejected by `check_shared_owners`); lane `experiments/sil-zwnj`. Merged tree: clippy, native + wasm oracle (596 equal, 0 unlisted), package tests, `pnpm check` green.
- **Decision (Justin, 2026-11-23): remove `TextFrameError`.** Whether frame-time failures throw instead of going to `onError` is under discussion.
- **`sil-green-60`: dead TypeGPU direct-transform path deleted** (no producer implemented `prepare`; `TypeGpuResource.bind` required; renderer −1.3 kB min, −0.4 kB gzip). Lane gates: package tests, typegpu-parity, v1-bitmap --typegpu, typegpu:live-check, `pnpm check`; merged tree equals the lane tip.
- **`sil-green-61`: per-grapheme font fallback merged.** A grapheme cluster that HarfRust split (ZWNJ, Prepend) could resolve to two fallback fonts and be rejected; fallback now moves the whole grapheme. Differential rejections 1 → 0, no re-freeze, core shaper gzip −21 B. Combined tree: package tests and `pnpm check` green (Rust identical to the lane tip, whose clippy, tests and both oracles passed).
- **Decision (Justin, 2026-11-23): render-time failures throw** once per failure (the failed text draws nothing until its input changes); `onError` and `TextFrameError` removed; `onLayout` exceptions propagate; GPU errors Three only logs stay logged. Lane `experiments/sil-throw`.
- **Decision (Justin, 2026-11-23): min-sized-rust settings** are adopted except size-over-speed ones. Lane `experiments/sil-buildflags` measures `-Zfmt-debug=none`, `-Zlocation-detail=none` and wasm-opt `-O3`/`-O4` vs `-Oz`.
- **`sil-green-62`: render-time failures throw** ([decision](decisions/render-time-errors-throw.md)). `onError` removed everywhere and `TextFrameError` deleted; Three throws once per failure from the root's outermost `Scene.onAfterRender` (after drawing, because Three 0.185 switches to an internal output target before traversal); TypeGPU from `draw()`; PixiJS 3D from `glyph.shape()` (its refusals were silent before); `onLayout` exceptions propagate after the frame publishes; GPU errors follow Three (logged, not thrown; Justin confirmed). Read-only `error` properties kept pending Justin's call. Merged tree: package tests, pixi3d/typegpu parity, storage lifetime, culling, material position, typegpu live check, `pnpm check` green.
- **`sil-green-63`: core shaper wasm-opt level `-Oz` → `-O3`** ([decision](decisions/shaper-build-flags-2026-11.md)): equal speed (browser headline rows, engine Labs ±2%), −753 gzip; `-O4` slower, removing the one-caller cap slows first frame 8–15%; `-Zfmt-debug=none` and `-Zlocation-detail=none` byte-identical (immediate-abort already covers them). Merged tree: wasm oracle (596 equal, 0 rejected, 0 unlisted), package tests, `pnpm check` green. Core shaper 1,417,876 raw / 562,596 gzip -9.
- **Core size audit (report only, at `sil-green-62`)** ([record](core-size-audit-2026-11-23.md)): of 563 kB gzip, our engine code is ~358 kB (`engine::state` 106 kB), HarfRust ~98 kB, data ~63 kB (HarfRust `ucd_table` 22 kB). Six measured behaviour-free cuts total −9.6 kB gzip; the largest is 15.2 kB raw of dead HarfRust script-property data (−4.8 kB gzip). Awaiting Justin's go.
- **`sil-green-64`: per-text `error` reads removed** (Justin: nobody walks every text to find a failure). `Text.error`, `TextGroup.error`, `TypeGpuText.error`, `Pixi3DText.error` and the `failed` commit state are gone; thrown failures quote the text (first 40 UTF-16 units) and keep the engine error as `cause`. Merged tree: package tests, pixi3d/typegpu parity, typegpu live check, storage lifetime, culling, material position, `pnpm check` green.
- **Engine size report** ([record](engine-size-report-2026-11-24.md)): engine code 369 kB gzip vs main 245 kB; ~78 kB is incremental retention tiers, 19 kB the inline label pipeline, 23 kB editing exports, 8.2 kB a dead test-only gather path. Top options: delete the dead Flat path (−8.2 kB, handed to the size-cuts lane), editing as a lazily fetched wasm (−23 kB first download, needs a decision), collapse duplicate retention tiers (up to −24 kB, each needs an A/B).
- **`sil-green-65`: size cuts merged.** Core shaper 562.6 → 539.5 kB gzip (−23.2 kB; raw 1,363,129; Brotli 433,864): HarfRust `ucd_table` split per property (−4.8), fallible growth out of line (−2.3), `add_feature`/`add_pause` out of line, ASCII bootstrap via `buffer.add`, variation calls compiled out, `is_word` and `InCB_Extend` from our tries, `Staged<T>` default out of line, `font_index` search out of line, and the test-only Flat gather path behind `cfg(test)` (−8.4). Dropping four unused exports was not worth it. Speed: no row slower beyond noise on a loaded host; `latin15k` sweep to recheck in the quiet comparison. Lane gates: clippy, shaper and fork tests, both oracles (596 equal, 0 rejected, 0 unlisted), package tests, `pnpm check`; merged tree differs from the lane tip only in docs.
- **Hero (own branch `experiments/sil-hero` @ 0ff850e71, pushed):** The Living Page built end to end, 60 fps on the full tier after replacing three's depth-of-field pass. Package gaps it found: no per-glyph identity or per-instance input in materials (`split()` ~100 ms per 6,500 glyphs, redone after inserts); `shader.coverageAt` called twice floods rename warnings; `glyph bake --unicodes` fails on CID-keyed CFF; R3F `<Text ref>` unset at first effect; `layout.overflow` default needs a doc note.
- **Docs site (own branch `experiments/sil-docs-site` @ 1b1099657, pushed; supersedes PR #138):** the three site branches collapsed, ported to 0.2.0, 96 Diátaxis pages and 65 live scenes, one host per page with poster/live/held proxies and per-section bundles; browser checks 26/26 and 43/43 pages. Not merged into 0.2.0 (Justin: separate review after 0.2.0). Package findings to triage: `order` on Three text typed but unread; `Pixi3DText` throws `TypeError`/`RangeError` not `GlyphInputError`; `overflow: 'clip'` does not clip pixels in Three; subset bake drops discretionary OpenType features; `MIGRATION-0.2.md` says culling is manual; planning doc lists TypeGPU `text.error` as new; no public `Font` from a `FontFace` outside the hooks; disposed font resource handed to a mounting React component; `glyph bake --check` raw ENOENT and unused `--yes`; `root.onInvalidate` misses `root.material`/group changes; `DropCapLayout` not exported from root.
- **`sil-green-66`: package issues recorded and nine fixed** ([records](issues-0.2.0/index.md), 17 local issues). Fixed: `--unicodes` on CFF fonts (03), `Pixi3DText` input errors as `GlyphInputError` (04), unread `order` removed from Three text props (06, breaking), `onInvalidate` for material and group changes (07), `DropCapLayout` exported (08), `coverageAt` rename warnings (09), `bake --check` ENOENT and unused `--yes` removed (10, breaking), R3F `<Text ref>` at first effect (11), release docs (12). Held for Justin: 02 subset bake keeping every OpenType feature (correct, but Inter ASCII asset 2.4 → 8.7 MB). Planned: 01 pixel clipping and 16 `visible`/`clip` semantics (engine), 05 disposed font resource (not reproduced), 17 raw errors from `TextGroup` options, and design questions 13–15. Lane gates: package tests, parity and proof benches, `pnpm check`; core shaper unchanged at 539.5 kB gzip.
- **`sil-green-67`: incremental path collapse merged.** Of five special-case paths, the in-place cluster rebuild is deleted (the general splice covers it and is faster: same-length edit mid-paragraph 0.71–0.84) and the exclusion rebuild shares one band loop with the full build; core shaper 539.5 → 536.3 kB gzip. Kept because removing them is slower on their own rows: ASCII-anchor splice (Fredoka insert 1.37–1.48× without it), reorder-only (1.11–1.70×), resize equivalence proof (1.9–3.2×). No re-freeze; both oracles, shaper tests, package tests and `pnpm check` green on the merged tree; kimun C+ 76.1. Open for Justin: a prototype that replaces the ASCII anchor with length-changing unsafe-to-concat windows saves 10.6 kB gzip and speeds Inter single-run edits (0.46–0.72) but leaves Fredoka-class fonts 1.37–1.50× slower on mid-paragraph inserts (`glyph-scratch/tiers/patches/p1-general-resized-window-proto.patch`, not fully gated).
- **Decisions (Justin, 2026-11-24):** (1) a subset bake keeps every OpenType feature, the same default as a full bake; a bake option lets users choose features, with the shaping-required features always kept (lane `experiments/sil-subset`). (2) `overflow` is not changed: today's `visible` and `clip` stand; issues 01 and 16 closed with no change. (3) Materials get `glyphIndex` and the glyph origin; the index is linear layout order, not identity, and `split()` remains the way to freeze identity (no re-sync API). (4) The ASCII anchor is replaced by the general resized windows, preferring speed on the majority of fonts (lane `experiments/sil-anchor`).
- **Decision (Justin, 2026-11-24, supersedes the same day's "overflow unchanged"): swap `overflow` `visible` and `clip`.** `clip` stops at the box and drops lines that do not fit (no pixel mask); `visible` lays out and draws every line. Breaking change, recorded in the changelog and migration note; the fixed-height oracle cases it moves are re-frozen with row-level proof. Lane `experiments/sil-overflow`.
- **Refinement (Justin, 2026-11-24): `visible` is bounded ("model B").** For a box fitting N full lines: `clip` draws lines 1..N; `visible` draws 1..N plus the one line that straddles the block-end edge; lines entirely outside the box are never laid out or drawn under either. Unconstrained height is how a caller shows all text. The lane first establishes what today's `visible` does with the straddling line; if it already matches, only `clip` changes.
- **`sil-green-68`: overflow rule landed** ([decision](decisions/overflow-visible-clip-swap.md)). Finding: `clip` never drew lines past the box; both modes drew only fully fitting lines since v0.1.0, and `clip` differed only in its reads (unbounded layout) and per-column clip ids. Now: `clip` draws and reports the lines that fully fit; `visible` (default) adds the one line straddling the last region's block end; nothing fully outside is laid out. Clip ids are no longer assigned (`ClipIdentity` and `clip` fields remain in types, always zero/undefined; open). `measure().height` under an at-most height follows the laid-out lines. Re-freeze with proof: 35 `clip` cases moved (clip ids, merged draws, reads losing lines past the box), 9 `visible` cases added; reference set is 605 cases, 56,400 differential requests, 0 unlisted, four KNOWN-DIVERGENCES removed. Core shaper 535.4 kB gzip. Merged tree: `pnpm check` and package tests green; lane gates covered clippy, shaper tests, both oracles and the parity benches. The docs-site and hero branches have pages describing the old behaviour (list in the lane report).
- **`sil-green-69`: ASCII anchor replaced by resized windows** (Justin's happy-path rule). The anchor path, its font screen and nominal bootstrap are deleted; one length-changing edit reshapes a window of the run. A fork flag (`UNSAFE_TO_CONCAT_BEYOND_PAIRS`, kept beside the glyph flags, never in them) lets a window end between clusters that only simple adjacent kerning pairs touch, which makes Fredoka-class fonts fast again (cause: `kern` `PairPos` coverage includes the space). Versus `sil-green-67`: Inter type-end 0.42–0.61, insert-mid 0.46–0.64, same-length edit 0.25–0.43; Fredoka type-end 0.61–0.77, insert-mid 1.00, same-length 0.54–0.65. Core shaper 526.7 kB gzip (−8.5 kB before the overflow merge). No re-freeze: 605 cases and 56,400 differential requests equal, native and wasm. Survey of 61 fonts ([record](../log/2026-11-24-font-window-survey.md)): 47 get windows, 8 legacy-`kern`-table fonts (Times New Roman, Verdana, Helvetica, …) and Amiri still reshape the whole run. Open for Justin: per-pair flags for legacy `kern` tables would give those fonts windows but change cold `glyph.flags` references.
- **`sil-green-70`: edit windows for legacy `kern`-table fonts.** The fork leaves simple adjacent `kern` pairs out of the beyond-pairs mark and reports whether a buffer was flagged whole; the engine takes a window only when the retained and new whole-buffer flags provably match. No published flag changed and nothing was re-frozen (cold shapes byte-identical for 61 fonts; 605 cases, 56,400 requests equal). Per-edit reshape share: Times New Roman, Verdana, Trebuchet MS, Helvetica, Times, Open Sans 100% → 1–2%; Helvetica Neue → 28%; Geeza Pro 28% → 100% (its earlier windows were unproven). Survey classes 54 windowed / 5 partly / 2 whole-run. Speed vs `-69`: Times New Roman and Verdana edits 0.54–0.86; Inter and Fredoka unchanged. Core shaper +106 gzip (526.8 kB). Browser headline and Labs not re-run for this change. Finding: a `--unicodes` bake drops the legacy `kern` table, so subset bakes of such fonts lose kerning (handed to `experiments/sil-subset`).
- **`sil-green-71`: bake layout-feature rule merged** ([decision](decisions/bake-layout-feature-selection.md); Justin: defaults must agree between full and subset bakes, with flags to choose). Every bake keeps the common set (hb-subset's default list); `--layout-features` / `layoutFeatures` takes `*`, `tag`, `+tag`, `-tag`; a shaping floor (`ccmp locl rvrn mark mkmk curs rlig rclt`, direction and every complex-script feature) cannot be removed; text enabling a dropped feature throws `GlyphInputError` in `resolveTextOptions`; the artifact records dropped tags in an optional `PMNDRS_font.layoutFeatures` (version unchanged). Breaking: full bakes drop discretionary features unless asked. Also: issue 18 fixed (subsets keep the legacy `kern` table), every bake keeps the `.notdef` outline, Noto Sans CJK full bakes keep the source with a `LAYOUT_FEATURES_KEPT` warning (skera GSUB overflow). Inter app asset 2,355,620 → 2,466,260 B; fixtures −6%; `font-baker.wasm` +11.7 kB gzip. TypeGPU bitmap reference re-captured with Justin's approval: the rebaked atlas moves glyph cells, so one screen column of one 11 px `a` floors to the adjacent texel (6 pixels differ, 3 over tolerance; shaping and raster unchanged; render identical across runs). Lane gates: baker cargo tests and clippy, package tests, `pnpm check`, v1-bitmap, pixi3d parity, docs check; typegpu parity green after the re-capture. `benchmark:bake-check` stops after its fixture checks (HarfBuzz 13.0.0 tools not provisioned here). Open: a font registered twice with the same shaping payload keeps the first artifact's dropped list; the docs-site branch has nine pages to update (list in the lane report).
- **`sil-green-72`: HarfBuzz command-line tools removed** ([decision](decisions/remove-harfbuzz-tools.md); Justin: the CI download takes too long). Deleted: the CI provisioning step (13.0.0 and 14.2.0), provision/vendor/oracle-generate scripts, the bundle module and test, their workflows, and 18.5 MB of LFS tool bundles. `benchmark:bake-check` now runs to completion locally. Kept as frozen data: `benches/fixtures/shaping/*/harfbuzz.json` and its static comparison (the only shaping evidence independent of our engine), and the hb-subset constants in the baker's Rust tests. The Japanese showcase subset is frozen and authenticated instead of regenerated (skera has no CFF subsetter: 16.0 MB against 38 kB). Every gate ran with trap `hb-*` scripts first on PATH; none was called. Finding: TypeGPU Bitmap differs from Three by 29,588 pixels in the parity scene while PixiJS 3D Bitmap matches Three exactly; the harness's "Three snaps to the pixel grid" reason was wrong (snapping is opt-in and off). Suspected cause, not verified: the direct TypeGPU renderer samples the wrong strike page. The `typegpu-start/bitmap.png` capture re-taken at `-71` records that output. Open: parity harnesses do not run in CI; no direct TypeGPU↔PixiJS 3D compare; `harfbuzzReferenceVersion` is still required in every baked artifact's provenance.
- **`sil-green-73`: glyph facts for materials (issue 13).** Opt-in `glyphFacts: true` on the Three, TypeGPU and PixiJS 3D configs (name under Justin's review). Each glyph then carries one packed `f32x4` record: pen origin on the baseline and the layout index (the `glyphs()` index: blanks counted, one per ligature, drawn order through RTL, continuous across lines, columns and fonts; exact to 2^24). Materials read `context.glyphIndex`/`context.glyphOrigin` (Three, `/three/typegpu`), callback arguments 3 and 4 (TypeGPU), `aGlyphFacts` (PixiJS 3D); reading without the option throws. Option off: codec bytes and shader source byte-identical to `-72` (TypeGPU: 65 modules, same sha256); on: +16 bytes per glyph, MSDF indexed reading both at exactly the WebGPU default of 8 vertex storage buffers. Decorations (Three): each rect carries first/last glyph index and the first glyph's origin; `glyphIndex` on a decoration context is a float interpolated along the rect, so one expression draws glyphs and their underline (device read-back: 60 glyphs and 444 underline pixels agree with `glyphs()`). Bug fixed on the way (`a9b6cc3f1`): the first edit after a root's first publication left an underline at its old rect when the glyph count was unchanged. New extended oracle stage `decorated` (no frozen reference includes it). Core shaper +0.8 kB gzip (527.6 kB). Gates: clippy, shaper tests, both oracles (605 equal, 56,400 requests, 0 unlisted), package tests, `pnpm check`, typegpu/pixi3d parity, v1-bitmap. Open: PixiJS 3D decorations still ignore the text material (needs a `'decoration'` member on `Pixi3DTextMaterialFormat`, Justin's call); TypeGPU has no decorations; carets and selection are app-drawn from CPU geometry; `stableGlyphId` exists per glyph but is not exposed to materials; origin is paragraph-space (rotation exact only in direct mode or under translate-only ancestors); the retained-line decoration rebase is proven only by a unit test.
- **`sil-green-74`: TypeGPU Bitmap filters like Three.** Cause of the `-72` finding: not strike choice (CPU lanes, pages and strike selection byte-identical) but filtering: Three and PixiJS 3D sample the strike page through a linear clamp-to-edge sampler, the TypeGPU paths loaded the nearest texel (`/three/typegpu` since v0.1.0; the package test pinned it against a stand-in page with nearest filters). Fixed in `/shaders/typegpu`, `/typegpu` and `/three/typegpu`; breaking for hosts binding `TypeGpuBitmapPageLayout` themselves (a sampler entry is required; changelog and migration note). Direct TypeGPU vs Three: 29,588 pixels over 8/255 → 0 differing; the 20 MSDF and Slug rows unchanged (non-bitmap shader hash equal). The parity harness holds Bitmap to Three at budget 0 and the stale `typegpu-start/bitmap.png` is deleted (it recorded the nearest-texel output). The glyph-facts read-back now thresholds coverage at 0.5 for TypeGPU specimens. Gates: package tests, `pnpm check`, typegpu/pixi3d parity, v1-bitmap (both), typegpu live check; parity re-run after deleting the capture. Not covered: `/three/typegpu` on WebGL2 by pixels.
- **`sil-green-75`: `bitmapFilter` option** (Justin: add it if missing). `bitmapFilter?: 'linear' | 'nearest'`, default `'linear'`, on `defineThreeConfig` (`/three`, `/three/typegpu`, React and Vue through the handle), `defineTypeGpuConfig` and `definePixi3DConfig`. Per handle, not per text or material (direct TypeGPU has no material; mixing filters takes two handles). Default programs unchanged (TypeGPU default-scene shader hash `539505d7…` before and after; Three default WGSL and GLSL equal). Mechanism: page texture filter (Three; its WebGPU backend compiles a nearest page to a floor-based `textureLoad`), sampler descriptor (TypeGPU, same WGSL), page `scaleMode` (PixiJS 3D). New `bitmap-nearest` scene in both parity proofs: 0 pixels differ from Three (TypeGPU, PixiJS 3D on WebGPU and WebGL2). Finding: these strikes' quads sit on half pixels, so at 1:1 unsnapped, pixel centres land on texel edges where Three's floor fetch and a hardware nearest sampler pick different texels (1,240 pixels before the scene was moved off the edges). `pixelSnapping` inventory: Three, `/three/typegpu`, React, Vue have it (default false, Bitmap glyphs only); direct TypeGPU and PixiJS 3D do not; Three decorations under a snapped text are not snapped. Gates: package tests, `pnpm check`, typegpu/pixi3d parity, v1-bitmap (both), typegpu live check. `fallow` not run.
- **`sil-green-76`: `pixelSnapping` in every renderer.** New on direct TypeGPU and PixiJS 3D (`createText({ pixelSnapping })`, construction-fixed, default false, Bitmap glyphs only), matching Three, React, Vue and `/three/typegpu`. Decorations of a snapped text now snap by the same rule in Three and PixiJS 3D (also under MSDF and Slug texts). Shared rule changed: `snapClipAxis` is `floor(p + 0.5 − 1/256)` instead of `round(p)`; at whole-pixel positions strike quads sit on half pixels and `round` sent a quad's two edges different ways (snapped 1:1 linear vs nearest differed in 1,143 pixels, TypeGPU vs Three in 85; now 0 and 0). New `snapped-bitmap` and `snapped-bitmap-nearest` scenes: 0 pixels differ from Three in TypeGPU and PixiJS 3D (WebGPU and WebGL2); snapped linear equals nearest exactly. Unsnapped programs unchanged (TypeGPU hash `e6368083…` on the 22 earlier scenes before and after). Open: a snapped underline's offset from its baseline varies by 1 px with sub-pixel position (the decoration shader does not snap relative to the baseline); direct TypeGPU snaps to the viewport passed to `draw()`, exact only when that is device pixels; PixiJS 3D decoration paint is display-encoded where Three's proof material is not (colour-only mismatch, unrelated to snapping); no public `pixelSnapping` getter on `TypeGpuText`/`Pixi3DText`. Gates: package tests, `pnpm check`, typegpu/pixi3d parity, v1-bitmap (both), typegpu live check.
- **`sil-green-77`: snapped decorations keep their distance from the baseline.** A snapped underline or line-through is placed at `snap(baseline) + round(offset)` with a whole-pixel thickness of at least 1, in Three, `/three/typegpu` and PixiJS 3D (shared `snapDecorationClipAxis`). Underline row under the 16 px line across four sub-pixel bands: 18/19/18/19 → 19/19/19/19; line-through 2 px thick in every band (was 3 px in one). Three↔PixiJS 3D and TypeGPU↔Three still 0 pixels in the snapped scenes. Cost: every decoration program publishes a one-float `baseline` lane (`decorationSchema.buffers.baseline` on `/core`), so decorated text carries 4 more codec bytes per decoration row whether snapped or not; unsnapped shader source and pixels unchanged (TypeGPU hash `e6368083…` equal). No Rust changed. Gates: package tests, `pnpm check`, typegpu/pixi3d parity, v1-bitmap (both), typegpu live check. Merged tree is the lane tip plus the `-76` log commit.
- **2026-12-01: integration branch stacked on GitHub.** Merged #310's head (`955e54b0d`, which stops tracking 1,182 generated report files) into `experiments/segment-indexed-layout` and opened draft PR #325 on top of #310; stack #293 is now #292 → #301 → #302 → #310 → #325. Not merged: `main` at #317 (conflicts in `command-buffer-renderer.ts`, `verify-three-storage-lifetime.mts`, `packages/glyph.md`) and the two newer commits on `experiments/held-rope-ascii-anchor-wip` (`8f0724457`, `6668f9b77`), which extend the ASCII-anchor path this branch deleted at `sil-green-69`.
- **`sil-green-78`: `main` merged (#317).** The branch already carried #317's fix as a port (`eb4a76376`, `31854b5ad`, `a9cba7227`), so the merge changes no file under `packages/`, `benches/`, `apps/` or `vendor/`; it adds main's log records and attestations and one clause in `glyph.md`. Six conflicts resolved to our side, each checked to be a superset (our storage-lifetime script is main's plus a revived-draw check; our `three-v1` tests include main's two with one more assertion). Evidence: main's two tests and main's own `verify-three-storage-lifetime.mts` pass against pre-merge code on Three 0.186.1; reverting the commit path to `geometry.dispose()` makes both tests fail. Built `dist` hash identical before and after. Gates: package tests (1,548 node, 920 cargo), `pnpm check`, storage lifetime (0.186.1 and 0.185.1), material position, frustum culling, typegpu/pixi3d parity, v1-bitmap (both), typegpu live check.
- **`sil-green-79`: release-fix audit, two ports.** Each open fix PR's own tests were run against this branch. Already here: #316 measured line spans (`ae33cc841`), #314 browser imports (`846d7a0eb`, `0153b74f2`), #311 material position (`e7d86e345`, `e6a8ca934`), #319's culling (automatic, with `benchmark:frustum-culling`). Ported now: #303 README and codemod paths (`41d790124`); #322 column-measure check moved before adoption, so an invalid `layout.columns` update throws `GlyphInputError` at the call instead of a `RangeError` at the next read (`9f74cd9ed`). Still open: #313 bidi line edges (2 of its 3 tests fail here; changes mixed-direction line breaks, so it needs an oracle re-freeze; 0.3.0 unless Justin says otherwise); #320 `init()` keeps a rejected promise (decision: retry always or only transient failures); #312 differs by design (our CFF subset keeps the whole CFF table silently: Noto Sans CJK with one character prepares 15.98 of 16.47 MB; the PR fails unless `allowWholeFaceFallback`); #315 conflicts with our Tres probe (3 draws vs `batching="shared"`); #321 custom-Wasm ABI note not written (shaper ABI is 2, main 1); #318 R3F alpha.6 and #254 adapters suite not started; #324 quiet comparison pending. Gate: package tests (1,549 node, 920 cargo).
- **2026-12-01: first CI run of #325 failed in `benchmark:v1-bitmap`; the proof was wrong, not the renderer.** `proveMsdfDistanceMaterial` compared a caller material (untrimmed quads) with the default material (quads trimmed to ink since `sil-green-4`) within one byte. SwiftShader, the runner's GPU, keeps 4 sub-pixel bits: measured vertex placement error 1/32 px against under 1/500,000 px on Metal. The two geometries then sit up to 1/16 px apart, which moved 2387 edge channels by up to 12/255 (800 pixels, every one partly covered, none saturated); Metal moves 818 channels by 1. Reproduced on macOS with `-- --software-gpu` (same 2387 and 12 as CI). First failing commit under SwiftShader: `91b1d08f7` (trim; it fails there on a ninth vertex storage buffer, and with the pixel error from `e49cf7f3f`); `2f3e21507` and `955e54b0d` pass. Fix in the proof only: caller-material comparisons start from the default graph handed back unchanged and are exact (0 channels on both rasterizers, both backends, both shader sets); trimmed against untrimmed is its own comparison bounded by `floor(1 + 255 * 2 * sqrt(2) * error)` from a placement error the proof measures (1 on Metal, 23 on SwiftShader). Open: under SwiftShader that bound cannot see a trim that clips coverage below 23/255; the hardware run still holds it to 1.
- **`sil-green-81`: custom-Wasm migration note (#321) and one-line bake errors.** `MIGRATION-0.2.md` gains "Deploy custom Wasm with the matching JavaScript": shaper ABI is 2 here (`main` 1; v0.1.0 unversioned), checked in `readExports` before `initialize`, a mismatch throws `incompatible text shaper Wasm ABI: expected 2…` and the failed `init()` stays cached (#320). Shipped `.wasm` names and export paths are unchanged; the font baker ABI is still 0 and unchecked (a 0.1 baker lacks the outline exports); 0.1 font artifacts still load. CLI: every `bake-failed` error prints as `REASON: message (path)` (was a raw stack for `FontBakeError`, e.g. `--layout-features -mark` or an unparsable font). Still raw: a missing `--input` (plain `ENOENT`). Gates: package tests (1,550 node, 920 cargo), `pnpm check`.
- **`sil-green-82`: React Three Fiber `10.0.0-alpha.6` (#318) and the R3F lifecycle culling lane (#323).** Fiber and the test renderer bumped together; the app, probes and bench use the root entry (`/webgpu` is deprecated; the root entry rejects `gl`, v10 consumers pass `renderer`). Three package defects found and fixed: (1) `src/react.ts` imported `getScheduler` by name, which no v9 release exports, so v9 was broken since `2e568d4e9` (peer check failed with TS2305; now read through the namespace); (2) configured-handle proxies cached a bound copy of the first `root.onInvalidate`, so adapters could never restore the callback they replaced and an unmounted canvas left its frame request on the root ("Root root_0 not found" warnings); (3) `Text` and `GlyphProvider` called `use()` only while uninitialized, which React rejects when it replays a suspended render; they now always call `use()` with an already-fulfilled promise when ready. v9 evidence (manual `glyph:peer-check`, not in CI): Fiber 9.7.0 with React 19.0.0 and 9.8.2 pass types, 73 lifecycle tests and browser on WebGPU and WebGL2; alpha.6 passes 73 + 32. New R3F lane in `benchmark:frustum-culling`: 10 lifecycle cases (mount off-screen, enter, edit off-screen, re-enter, unmount one group, unmount canvas, remount on a fresh renderer) pass on WebGPU and WebGL2, indexed and direct. Not run: the alpha.4 floor after the `renderer` change; a real v9 app build (expect one bundler warning for the namespace read). Gates: package tests, `pnpm check`, frustum culling, storage lifetime, v1-bitmap.
- **`sil-green-83`: `glyph.init()` retries on request (#320), without breaking suspense.** Engine: a rejected attempt is forgotten, so the next explicit `init()` starts a new one with that call's options; callers during an attempt share it; a promise already handed out stays rejected; any failure is retryable. React: the default-handle promise keeps its identity after rejecting, so `use()` throws it to the boundary once and a re-render starts nothing; `GlyphErrorBoundary`'s `reset` forgets it and starts exactly one new attempt; a handle made ready by a later successful `glyph.init()` wins (the path for apps with their own boundary). Vue: init failures were swallowed (components stayed empty) and a stale rejected promise outlived a later success; failures now reach `onErrorCaptured` once and a ready handle wins; Vue retries by `await glyph.init()` then remount. Renders never retry, which keeps the old protection against repeatedly allocating Wasm memory. Tests (fail before, pass after): engine retry contract; React under StrictMode (one request, boundary sees one failure, re-render starts none, `reset` starts one shared attempt); app-boundary retry with `useFont.preload`; Vue. Two tests that pinned the sticky rejection rewritten (`shaper-compatibility`, `three-v1`). Not covered: a real browser with a failing Wasm request; the retry tests against Fiber v9 (peer check passes on 9.7.0 and alpha.6 but does not run them). Gates: package tests, `pnpm check`, peer check with browser on both Fiber lines.
- **`sil-green-84`: small release fixes.** CLI: every value-taking option accepts `--name value` and `--name=value` (was: `--layout-features=tnum` rejected as unknown); an unreadable `--input` prints `INPUT_UNREADABLE: …` and an unwritable output `OUTPUT_UNWRITABLE: …`, exit 1 (discovery mode with `--project-root` still prints file-system stacks). `MIGRATION-0.2.md` gains a Fiber `10.0.0-alpha.6` section (root entry, `renderer` not `gl`, `useRenderPipeline` from `@react-three/tsl`, animate in `update` since `physics` is a fixed step). CI's Check job now runs `glyph:peer-check --prebuilt` for Fiber 9.7.0 with React 19.0.0 and for alpha.6 (Node tests and types; the browser part stays manual, with a new `--software-gpu` flag); the init-retry tests run in it and pass on v9. Gates: package tests, `pnpm check`, peer check on both lines (75/75; 34/34 on `/webgpu`). The CI change itself has not run on GitHub yet.
- **`sil-green-85`: package Labs `adapters` suite (#254).** 28 rows, seven per adapter (React on Fiber 10.0.0-alpha.6, React on Fiber 9.7.0, Vue through Tres, TypeGPU), run from installed archives through each consumer's own `exports` resolution; no row reads `dist/`. Every row checks its output (glyph counts, committed revision or publication count, final state equal to the recorded expectation); a row that did no work fails. Selected by `--suite adapters`, the `benchmark:adapters` label or the CI dispatch choice; `full` leaves it out. Two `framework-publication` rows that imported package internals are retired. Limits: Node only (mock renderers, TypeGPU recording stub), cold rows exclude `glyph.init()`, fixed sizes. Sample on a loaded machine (not evidence): versus `main`, 10 faster, 6 slower, 12 neutral; reflow by width slower on all four adapters (React 1.08 → 1.28 ms, Vue 0.69 → 0.80, TypeGPU 0.35 → 0.51), to check in the quiet comparison. Possible package defect found: with Fiber alpha.6's test renderer, `advanceFrames` calls `scene.onBeforeRender` twice and `onAfterRender` never, after which no Text publishes again (`commitState()` stays pending); `main` and 0.1.0 keep committing. Suspected: the render-depth count in `three/text.ts` is never decremented. Repro: `glyph-scratch/adapters/repro-react-depth.mjs`.
- **`sil-green-86`: an abandoned render no longer stops publication.** Cause: the root's render-depth count (added with the throw-from-`onAfterRender` work; `main` has none) rose in `Scene.onBeforeRender` and fell only in `onAfterRender`, and three 0.185/0.186 call `onAfterRender` as a plain statement, not in a `finally`. Any throw while drawing (an application's `onBeforeRender`, a material that fails to build, Fiber's test renderer without a device) left the depth above zero, so every later traversal was read as nested and nothing published. Fix: the first counted `onBeforeRender` of a task queues one preallocated microtask that returns the depth to zero; a render is synchronous, so the reset cannot end a genuine nesting, and no count outlives its task. A failure found by an abandoned render is thrown by the next render that completes. Residual: later renders in the same synchronous run as an abandoned one still read as nested until that run returns. Tests: four abandoned sequences at the hook layer (failed before, pass now) and Fiber's `advanceFrames` case. No analogous latch in TypeGPU `draw()` or PixiJS 3D `shape()`. Gates: package tests, `pnpm check`, storage lifetime, frustum culling, v1-bitmap, peer check on both Fiber lines.
- **`sil-green-87`: a Unicode subset of a CFF font packages only its range** ([decision](decisions/cff-subset-outline-table.md), accepted; Justin: "if we ask for an ascii range we should package that range"). The baker subsets `CFF `/`CFF2` itself (`font-baker/src/postscript_outlines.rs`, no new dependency): kept charstrings copied, called subroutines renumbered and the rest dropped, charset and FDSelect rebuilt, glyphs renumbered like a TrueType subset; a rewritten table is kept only if read-fonts' evaluator reports the same commands, hints and width for every kept glyph. Correction to issue 03: retained IDs plus the whole CFF meant every ID still had an outline, so the rasters covered the whole font too. Noto Sans CJK JP with U+3042: prepared 15,981,356 → 3,864 bytes, 65,159 → 3 glyphs, Bitmap 16 artifact 22.6 MB → 3,992 bytes, Slug 194.9 MB → 38.5 kB, MSDF failed → 58.7 kB; ASCII Bitmap 22.1 MB → 53.5 kB. Evidence: 21 full-bake and `glyf` artifacts fingerprint-identical; rasters per kept glyph identical to a whole-font bake (Bitmap against whole Noto; MSDF and Slug against the hb-subset showcase font); shaping identical; `hb-subset(source, code points)` equals `hb-subset(our prepared font, everything)` byte for byte on the five fixture subsets and on 167 of 180 subsets of 60 real CFF fonts (the 13 differ by a dropped `Encoding`, skera GSUB, MATH closure, or a legacy `kern` table). No fixture bytes changed. `font-baker.wasm` +22.5 kB gzip. Limits: CFF2 tested with a synthetic static table only; CFF with a legacy `kern` table still keeps source glyph IDs; CFF subset glyph IDs are no longer source IDs (migration note). 0.1.0 and `main` fail this request outright. Defect found, not fixed: the Slug packer leaves the last texel of a 4,096-texel curve row empty when the next curve would start there, and the runtime reads the previous curve's end point from that texel as (0, 0) (seen in Dancing Script's full Slug bake at glyphs 173 and 312; not checked in a render).
- **`sil-green-88`: Slug curves at a row end draw correctly.** Defect in the packer, present in v0.1.0 and `main`: a curve's end point is the first half of the next texel, no curve may start on the last texel of a 4,096-texel row, and the packer skipped that texel but left it zero, so the curve before it ended at (0, 0). Visible in every renderer (one shared reader): Inter `ò я Ё „ ư Ў Ṇ ḝ` at 200 px drew cut bowls and wedges to the origin, 6,416 pixels lit by only one of Slug and MSDF; 1 after. Affected curves per committed fixture: Inter 16, Dancing Script 19, Font Awesome 11, Source Serif 7, Noto CJK showcase 3, Devanagari 8, DotGothic16 147, Amiri 59. Fix in both places, format still version 0: the decoder copies the next texel's start into a zero last-column texel inside a glyph (0.1.0 bakes render correctly without a rebake), and the packer writes the shared point (a 0.1.0 runtime reads new bakes correctly). New bakes mark a contour that truly ends at (0, 0) there; that one case is not recoverable from 0.1.0 bytes and no fixture has it. Eight Slug fixtures rebaked (12 to 594 bytes each, same length); no render reference moved. New `msdf-row-end`/`slug-row-end` scenes in both parity benches and a row-end count in the v1 Slug proof. Report only: curve pages are sized to a power-of-two row count from a worst-case estimate, so 49–69% of every committed curve page is zero rows (Inter 20 of 64 rows used, 1.44 MB; DotGothic16 166 of 512, 11.3 MB); gzip hides it in transport, raw size and CPU memory pay it.
- **`sil-green-89`: Slug curve pages sized to the rows written.** No reader needs a power-of-two height or a 4,096 width (contract, validator, decoder, `SlugBandResidency`, every renderer: the baked curve page is never uploaded now); pages use the same `grid(texels, 4096)` rule as header and reference grids. Format stays version 0: the v0.1.0 validator and decoder, bundled from the tag, accept all 11 rebaked artifacts and resolve identical curves (its GPU upload of the new shape is inferred from source, not run); old power-of-two artifacts still load. Raw sizes: Inter 3.42 → 1.97 MB, DotGothic16 22.2 → 10.9 MB, Amiri 7.5 → 5.5 MB, Dancing Script 2.9 → 1.5 MB; gzip moves under 1%. Decode: Inter 0.192 → 0.130 ms, DotGothic16 1.00 → 0.68 ms; retained bytes halved; first-frame residency unchanged. A one-glyph subset's curve page is 792 bytes (was a 32,768-byte floor). Eight fixtures and three app assets rebaked; parity images byte-identical before and after (52 TypeGPU, 96 PixiJS 3D), no reference re-captured. Note: `glyph bake` reports an old-shape asset "up to date" (raster identity excludes page layout), so untouched assets keep their padding until forced.
- **CI performance against `main` (canary `e4e265b7`), 2026-12-02.** `publication`: 69 faster, 14 slower, 24 neutral (median workload p50 2.76 → 1.71 ms); every row flagged on #310 is now faster or neutral (publication after font-size −10.6%, rewrite 512 labels −14.6%, publish 1024 retained −11.7%, publish after color −16.6%, after text −19.4%, relayout after font-size +3.6% neutral). `reflow`: 8 faster, 0 slower. `edit`: 66 faster, 10 slower, 23 neutral. The `full` suite does not finish inside CI's 90 minutes; suites are run one at a time. Reports: `glyph-scratch/ci-perf-suites/`.
- **`sil-green-90`: reorder tier and TypeGPU move cost; the typing rows explained.** "Type one character … and measure" (CI +29% Inter, +94% Fredoka) is not slower typing: the bench alternates an insert with its undo, and on `main` the undo is a cheap side query against the published paragraph, so half of `main`'s samples are ~1.4 ms and half ~5 ms and Labs' p50 lands in the cheap mode. Per step, warm: Inter insert + measure 1880 → 245 µs, Fredoka 1358 → 466 µs; undo to exactly the drawn text 72–78 → 244–456 µs (a read now commits what it prepared). Not changed; a restore-to-published shortcut is possible and not built. Reorder 1,000 unchanged labels: one sort with a claim bit, `sort_pairs` its own instantiation again (reverses a size cut, +1.0 kB gzip), `InlineLeaf::drawn_glyph` reads only the drawn identity, hinted search: 1640 → 1258 µs warm (`main` 1346). TypeGPU move 1,000: Set and WeakMap replaced by two fields, 172 → 134 µs (`main` 79; the rest is one table write per label at draw). `[setter only]`, 10-label and toggle rows are faster than `main` warm and slower only under Labs' cold sampling (about 0.7 kB more allocation per text setter); not changed. No faster row gave anything back. Core shaper 528.7 kB gzip. Gates: clippy, shaper tests, both oracles (605 equal, 56,400 requests, 0 unlisted), package tests, `pnpm check`.
- **2026-12-02: merged into `main`.** Justin: merge so canary users can test before 0.2.0 is tagged; no tag or publish yet. GitHub's atomic stack merge refused (#310 conflicts with `main` on its own; only #325 carried the resolution), and a stacked PR cannot be retargeted, so stack #293 was dissolved, #325 retargeted to `main` and merged with a merge commit (`c40f9c55f`); `main`'s tree equals `sil-green-90` (`f10e7f31b`), which was green on CI. #292 was marked merged by GitHub; #301, #302, #310 (heads are ancestors of `main`) and the superseded #311, #314, #316, #319, #303, #315 were closed with pointers to #325; #318, #320, #321, #322 closed by the merge. The push starts `main` CI and the Release workflow, which publishes a `canary` (`0.1.0-canary-c40f9c55-<date>`); a stable publish needs a `v*` tag equal to the package version. CI suites against the previous `main`: `measure` 7 faster, 0 slower; `layout` 22 faster, 1 slower (+0.07 ms).
