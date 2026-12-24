---
type: Research Note
title: 'Wasm SIMD and compact tables'
description: 'Browser support, instruction costs, short-run tests and Unicode table encodings at the end of 2026.'
status: draft
---

# WebAssembly SIMD and compact Unicode tables for text processing (state at 22 December 2026)

Conventions used in these notes:

- **[LOCAL]** marks a measurement made for these notes, not a published result. Setup: Apple M4, macOS 26.7.1. V8 14.6.202.34 (Node 26.9.0, `--no-liftoff`), and the system JavaScriptCore `jsc` shell. rustc 1.97.1, `wasm32-unknown-unknown`, Brotli quality 11. Best of 9 runs. No x86-64 machine, no Firefox and no shipping Chrome or Safari window was tested. LOCAL results are kept under "Inferences", because they have no URL.
- Engine source was read from each project's `main` branch on 22 December 2026, so it can be ahead of the shipped browser.

## 1. Which SIMD and related features ship in Chrome, Firefox and Safari?

### Takeaway

simd128 is universal. Relaxed SIMD became available in all three engines only on 14 December 2026, with Safari 27.3, so a build that must support older Safari still needs a plain simd128 path. No gather, no variable two-register shuffle and no vectors wider than 128 bits are available on the web. Flexible vectors is still at phase 1 and its repository has had no commits since April 2024.

### Cited Findings

Current stable versions: Chrome 159 (2026-12-08), Firefox 162 (2026-12-08), Safari 27.3 (2026-12-14) — [MDN browser-compat-data 8.1.14, built 2026-12-17](https://unpkg.com/@mdn/browser-compat-data/data.json)

| Feature                    | Chrome                 | Firefox                                      | Safari (macOS and iOS)                | Proposal phase                            |
| -------------------------- | ---------------------- | -------------------------------------------- | ------------------------------------- | ----------------------------------------- |
| Fixed-width SIMD (simd128) | 91 (2021-05-25)        | 89 (2021-06-01)                              | 16.4 (2023-03-27)                     | Finished, spec 2.0                        |
| Relaxed SIMD               | 114 (2023-05-30)       | 146 (2025-12-09), see conflict below         | 27.3 (2026-12-14)                     | Finished, spec 3.0                        |
| Threads and atomics        | 74 (2019-04-23)        | 79 (2020-07-28)                              | 15.2 (2021-12-13), see conflict below | 4                                         |
| Memory64                   | 133 (2025-02-04)       | 134 (2025-01-07)                             | 27.3 (2026-12-14)                     | Finished, spec 3.0                        |
| Multi-memory               | 120 (2023-12-05)       | 125 (2024-04-16)                             | 27.3 per MDN; disputed, see below     | Finished, spec 3.0                        |
| Tail calls                 | 112 (2023-04-04)       | 121 (2023-12-19)                             | 18.2 (2024-12-11)                     | Finished, spec 3.0                        |
| Bulk memory                | 75 (2019-06-04)        | 79 (2020-07-28)                              | 15.1 (2021-10-25)                     | Finished, spec 2.0                        |
| Wide arithmetic            | flag only              | 155 (2026-09-01) per MDN; wasm.org says flag | preview only                          | 4                                         |
| Flexible vectors           | none                   | none                                         | none                                  | 1                                         |
| Half precision (FP16)      | not listed as shipping | not listed                                   | not listed                            | 2 in proposals README, 1 in features.json |

- Version numbers and dates in the table — [MDN browser-compat-data](https://unpkg.com/@mdn/browser-compat-data/data.json); cross-checked with [webassembly.org features.json](https://raw.githubusercontent.com/WebAssembly/website/main/features.json)
- Phases — [active proposals](https://raw.githubusercontent.com/WebAssembly/proposals/main/README.md) and [finished proposals](https://raw.githubusercontent.com/WebAssembly/proposals/main/finished-proposals.md)
- Apple's notes for Safari 27.3, released 14 December 2026, list "relaxed SIMD instructions" and "WebAssembly Memory64" as new. It runs on iOS 27.3, macOS 27.3, macOS 26 and macOS Sequoia — [Safari 27.3 release notes](https://developer.apple.com/documentation/safari-release-notes/safari-27_3-release-notes.md)
- **Conflict, Safari multi-memory.** MDN says 27.3. Apple's 27.3 WebAssembly section does not mention it, and webassembly.org has no Safari entry. Support did land in Safari Technology Preview 250 — [STP 250 notes](https://developer.apple.com/documentation/safari-technology-preview-release-notes/stp-release-250.md). Treat it as unconfirmed; feature-detect.
- **Conflict, Firefox relaxed SIMD.** webassembly.org says 145, MDN says 146. Firefox's history has "Enable Relaxed SIMD for release" (2025-10-08) and then "Enable relaxed_simd preference for browser" (2025-10-26) — [bug 1930192](https://bugzilla.mozilla.org/show_bug.cgi?id=1930192), [bug 1995531](https://bugzilla.mozilla.org/show_bug.cgi?id=1995531). The second commit supports 146 for the browser.
- **Conflict, Safari threads.** webassembly.org says 14.1; MDN says 15.2 — same two sources as the table.
- Flexible vectors: last commit 2024-04-08 — [flexible-vectors repository](https://github.com/WebAssembly/flexible-vectors). Its scatter/gather issue has been open since 2020 and notes that only AVX-512 and SVE support both natively — [issue 12](https://github.com/WebAssembly/flexible-vectors/issues/12)
- A November 2026 issue suggests fixed 128×N types as an alternative to flexible vectors. It is an issue from one person, not a proposal — [design #1597](https://github.com/WebAssembly/design/issues/1597)
- Per-lane variable shifts (shift each lane by its own amount) do not exist. This was raised again in June 2026 — [design #1586](https://github.com/WebAssembly/design/issues/1586)
- V8 can merge pairs of 128-bit operations into 256-bit ones on x64. It is in a field trial for desktop x64 on Canary/Dev as of December 2026, not in stable — [V8 feature-flags.h](https://raw.githubusercontent.com/v8/v8/main/src/flags/feature-flags.h)

### Inferences

- Ship simd128 as the baseline. Relaxed SIMD in Safari is eight days old, so use it only through a second build or not at all. Section 2 explains when strict swizzle already costs the same.
- Wasm validation covers the whole module, so one relaxed opcode makes the module fail to compile on an older engine. A second binary is needed, not a branch at run time.
- Because tail calls ship everywhere since December 2024, a threaded interpreter loop is possible on the web with no fallback for current browsers.

### Gaps

- No usage-share data was collected for Safari 27.3 or for versions before it.
- Chrome's stable shipping of multi-memory and memory64 was taken from the two status tables only.

## 2. How do engines lower the instructions that matter, and which are slow?

### Takeaway

`i8x16.swizzle` is one instruction on Arm64 and two on x64 (one with constant or relaxed indices). `bitmask` is one instruction on x64 and roughly 6 to 11 on Arm64. The larger trap on Arm64 is any vector-to-scalar move, and the least predictable instruction is `i8x16.shuffle` with a mask the engine does not recognise.

### Cited Findings

Lowering by engine:

| Wasm instruction        | V8 x64                                                                                                   | V8 Arm64                                                                                     | SpiderMonkey                                             | JavaScriptCore                                                             |
| ----------------------- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------- |
| `i8x16.swizzle`         | `paddusb` + `pshufb`; only `pshufb` when indices are constants that are in range or have the top bit set | `TBL`, 1 instruction                                                                         | x86: `paddusb` + `pshufb`. Arm64: `TBL`                  | x86: saturating add + `pshufb`. Arm64: `TBL`                               |
| `i8x16.relaxed_swizzle` | `pshufb`                                                                                                 | `TBL` (same as strict)                                                                       | x86: `pshufb`. Arm64: `TBL`                              | direct swizzle                                                             |
| `i8x16.bitmask`         | `pmovmskb`, 1                                                                                            | SVE BitPerm: `BEXT` path. Otherwise PMULL path. Otherwise shift, and, ext, zip, `ADDV`, move | Arm64: load constant, shift, and, ext, zip, `ADDV`, move | Arm64: load constant, shift, and, ext, zip, horizontal add, move           |
| `i16x8.bitmask`         | `packsswb` + `pmovmskb` + shift                                                                          | PMULL path or `ADDV` path                                                                    | Arm64: shift, and, `ADDV`, move                          | as above without ext and zip                                               |
| `i32x4.bitmask`         | `movmskps`, 1                                                                                            | 8 scalar instructions                                                                        | Arm64: shift, and, `ADDV`, move                          | as above                                                                   |
| `v128.any_true`         | `ptest` + set                                                                                            | `UMAXP`, move, compare, set                                                                  | Arm64: `UMAXV`, move, compare, set                       | Arm64: unsigned max across lanes + move; branches test the scalar directly |
| `all_true`              | zero, compare, `ptest`, set                                                                              | `UMINV`, move, compare, set                                                                  | Arm64: `CMEQ`, `ADDP`, move, compare, set                | Arm64: `UMINV` + move + compare                                            |
| `i32x4.dot_i16x8_s`     | `pmaddwd`, 1                                                                                             | two widening multiplies + pairwise add                                                       | not checked                                              | not checked                                                                |
| `i8x16.narrow_i16x8_u`  | `packuswb`, 1                                                                                            | not extracted                                                                                | not checked                                              | not checked                                                                |
| `v128.load8x8_u`        | `pmovzxbw` from memory, 1                                                                                | not extracted                                                                                | not checked                                              | not checked                                                                |
| `v128.loadN_lane`       | `pinsr*` from memory                                                                                     | `LD1` single lane                                                                            | not checked                                              | not checked                                                                |

- V8 x64 — [swizzle macro](https://raw.githubusercontent.com/v8/v8/main/src/codegen/shared-ia32-x64/macro-assembler-shared-ia32-x64.h), [code generator](https://raw.githubusercontent.com/v8/v8/main/src/compiler/backend/x64/code-generator-x64.cc), [instruction selector with the constant-index check](https://raw.githubusercontent.com/v8/v8/main/src/compiler/backend/x64/instruction-selector-x64.cc)
- V8 Arm64 — [bitmask macros](https://raw.githubusercontent.com/v8/v8/main/src/codegen/arm64/macro-assembler-arm64.cc), [code generator](https://raw.githubusercontent.com/v8/v8/main/src/compiler/backend/arm64/code-generator-arm64.cc), [selector](https://raw.githubusercontent.com/v8/v8/main/src/compiler/backend/arm64/instruction-selector-arm64.cc). V8's own comment says `any_true` uses `UMAXP` "to avoid an expensive horizontal reduction".
- SpiderMonkey — [Arm64](https://raw.githubusercontent.com/mozilla-firefox/firefox/main/js/src/jit/arm64/MacroAssembler-arm64-inl.h), [x86](https://raw.githubusercontent.com/mozilla-firefox/firefox/main/js/src/jit/x86-shared/MacroAssembler-x86-shared-inl.h)
- JavaScriptCore — [Arm64 lowering](https://raw.githubusercontent.com/WebKit/WebKit/main/Source/JavaScriptCore/b3/B3LowerToAir.cpp), [x86 swizzle and shuffle](https://raw.githubusercontent.com/WebKit/WebKit/main/Source/JavaScriptCore/wasm/WasmOMGIRGenerator.cpp)

Shuffle:

- V8 pattern-matches shuffle masks (concat, unpack, blend, 32-bit and 16-bit forms, splat). Anything else falls back to building a mask and doing a general shuffle — [V8 x64 selector](https://raw.githubusercontent.com/v8/v8/main/src/compiler/backend/x64/instruction-selector-x64.cc)
- A 2020 analysis put that fallback at about 11 instructions on x64 and more than 10 on Arm64, and noted that patterns fast on one can be slow on the other — [zeux/wasm-simd Shuffles](https://github.com/zeux/wasm-simd/blob/master/Shuffles.md). It describes V8 as of 28 February 2020, so treat the counts as dated.
- On x86, JavaScriptCore builds a two-input shuffle from two swizzles and an OR — [OMG generator](https://raw.githubusercontent.com/WebKit/WebKit/main/Source/JavaScriptCore/wasm/WasmOMGIRGenerator.cpp)
- Every `i8x16.shuffle` is 18 bytes in the binary. In one 424,594-byte library, 888 shuffles took about 3.8% of the file — [design #1559](https://github.com/WebAssembly/design/issues/1559)

Other x64 costs in the same 2020 table (instruction counts, V8 x64 against Arm64): unsigned less-than and greater-than 4 against 1; not-equal 3 against 2; `bitselect` 4 against 1; 8-bit shifts 5–10 against 1–4; `i64x2.mul` 10 against 7 — [zeux/wasm-simd Instructions](https://github.com/zeux/wasm-simd/blob/master/Instructions.md)

- Emscripten still documents 8-bit shifts as 5–11 x86 instructions in V8, and says to use constant swizzle indices to avoid 3 extra x86 instructions — [Emscripten SIMD guide](https://emscripten.org/docs/porting/simd.html)

Hardware costs:

- Apple M1 performance core: `TBL` with one or two table registers has latency 2 and throughput 4 per cycle; three registers, up to 4 cycles and 2 per cycle; four registers, 4 cycles. `ADDV`, `UMAXV`, `UMINV`, `PMULL` and `SHRN` have latency 3 and 4 per cycle. Vector-to-general moves (`UMOV`) are at most 10 cycles, 2 per cycle. `DUP` from a general register is at most 12 cycles. `LD1` to one lane is 2 uops, one per 2 cycles — [Firestorm SIMD tables](https://dougallj.github.io/applecpu/firestorm-simd.html)
- `UMINV`/`UMAXV` on 8-bit lanes is fast on Apple cores but only 1 per cycle with 4-cycle latency on Neoverse V2 — [arXiv 2503.01662](https://arxiv.org/html/2503.01662v2)
- x86 `pshufb` has latency 1 on the first few cores listed, the only entries checked — [uops.info](https://uops.info/html-instr/PSHUFB_XMM_XMM.html)
- `i8x16.bitmask` alternatives on Arm, latency relative to the original sequence (higher is faster): scalar multiply 114% on Cortex-A55 and 164% on Cortex-X1; PMULL 120% and 156%; SDOT 89% and 114% — [Arm blog](https://developer.arm.com/community/arm-community-blogs/b/architectures-and-processors-blog/posts/webassembly-bitmask-operations)
- Replacing `ADDV` with three `ADDP` gave 114.7% on Ampere eMAG, 126.7% on Neoverse N1 and 90.5% on Cortex-A53 — [Wasmtime #2296](https://github.com/bytecodealliance/wasmtime/issues/2296)

### Inferences

- **[LOCAL] Latency of one step plus one vector add**, in ns (M4, so 1 ns is roughly 4.4 cycles):

| Step                                      | V8   | JSC                                |
| ----------------------------------------- | ---- | ---------------------------------- |
| `swizzle`                                 | 1.02 | 1.02                               |
| `relaxed_swizzle`                         | 1.02 | not tested (JSC build used strict) |
| general two-input `shuffle`               | 0.89 | 0.89                               |
| `dot_i16x8`                               | 1.78 | 1.78                               |
| lane to scalar, shift and xor, splat back | 3.93 | 3.94                               |
| `any_true`, splat back                    | 4.57 | 4.83                               |
| `all_true` (i8x16), splat back            | 4.83 | 4.83                               |
| `i8x16.bitmask`, splat back               | 5.34 | 6.35                               |
| `i16x8.bitmask`, splat back               | 5.34 | 5.34                               |
| `i32x4.bitmask`, splat back               | 4.85 | 5.34                               |

Most of the bitmask cost is the round trip between register files. `bitmask` adds about 0.8 ns over `any_true` in V8 and 1.5 ns in JSC. **On Apple cores, avoiding a scalar round trip matters more than choosing `any_true` over `bitmask`.** For a plain yes/no test, `any_true` is still the better choice on both architectures.

- Strict and relaxed swizzle are the same instruction on Arm64 in all three engines, and measured the same in V8. The gain is x64 only: one `paddusb`. If the index vector is a compile-time constant with entries in 0–15 or with the top bit set, V8 already drops it. **If indices come from a loaded table, masking or using 0x80 for "zero" does not help strict swizzle**, since V8 only checks constants.
- **[LOCAL] A shuffle that shifts zeros into a vector was slow in V8 on Arm64.** `shuffle(x, zero)` for `{0, x0, x1, x2}` compiled to four chained lane inserts into a register that is not cleared first, which creates a dependency from one loop iteration to the next. Writing the same operation as `swizzle(x, constant)` ran about 2 times faster. LLVM had turned that swizzle back into an `i8x16.shuffle` with a different, byte-level mask, which V8 compiled to a two-register `TBL`. That avoided the insert chain, but V8 still rebuilt the 16-byte mask with about 6 to 8 instructions on every iteration. In JSC both forms ran equally fast.
- Practical rule from the above: check the compiled output of any shuffle with a zero operand. A constant index in the source may not survive LLVM. Loading the index vector from memory at run time should keep a real `swizzle` and a hoisted mask; this was not measured.
- Prefer signed comparisons, or `min_u` + `eq`, over unsigned less-than on x64.

### Gaps

- No x64 timings were run. x64 claims rest on source code and instruction tables.
- Lowering of narrow, extend and lane loads was not read in SpiderMonkey or JavaScriptCore.
- V8 source is `main`; the local V8 is 14.6. The slow zero-shuffle pattern may already be fixed in Chrome 159. V8 `main` has a new canonical shuffle matcher for Arm64 that was not timed.
- No published before/after benchmark for relaxed swizzle on x64 was found.

## 3. Practical patterns without gather, and measured gains or losses

### Takeaway

SIMD pays off for classification, range tests, block skipping and left-packing, even at 8 items. It gives almost nothing for table lookups, because lane-by-lane loading is the bottleneck. For prefix sums over 8 to 32 items it ranged from about 30% faster to nearly 3 times slower depending on the engine.

### Cited Findings

Classification and block skipping:

- HTML scanning with nibble-table classification on NEON, GB/s on Apple M2: standard function 2.0–2.1, WebKit 6.9–10, Blink 6.6–10, 64-byte indexing 33–36. On Graviton 4 (Neoverse V2): 0.78–0.93, 4.5–6.8, 5.1–7.5, 20–22. The 64-byte version builds one mask per block and then walks its bits, which used about 40% fewer instructions — [arXiv 2503.01662](https://arxiv.org/html/2503.01662v2). This is native code, not Wasm.
- The same paper says arbitrary Unicode classes are a harder open case than ASCII ones.

Compress and expand:

- Space removal with a shuffle-index table on a Cortex-A57: scalar 1.40 ns, older NEON 0.92 ns, table lookup 0.52 ns (units as given; the post gives 2.4 cycles per input byte for scalar and 0.88 for vector code). A commenter's iPhone 5s gave 1.28 ns scalar and 0.24 ns with the table. The best table-free version there reached 0.37 ns, unrolled to 256-byte blocks — [Lemire, 2017](https://lemire.me/blog/2017/07/10/pruning-spaces-faster-on-arm-processors-with-vector-table-lookups/). Native code, not Wasm.
- Byte expand with two 8-entry shuffle halves and a count table, 256 entries each, is the standard form where AVX-512 is missing — [zeux.io](https://zeux.io/2022/09/02/vpexpandb-neon-z3/)
- A SIMD vertex decoder built on swizzle and bitmask was about 3 times faster than its scalar Wasm version in 2019 (Chrome Canary, machine not stated) — [meshoptimizer v0.13](https://github.com/zeux/meshoptimizer/releases/tag/v0.13). The current Wasm decoders are quoted at 1–3 GB/s — [JS README](https://github.com/zeux/meshoptimizer/blob/master/js/README.md)

Gather:

- Gather is missing in simd128. Emscripten marks x86 instructions with no Wasm equivalent as emulated with several slower instructions or scalar code — [Emscripten SIMD guide](https://emscripten.org/docs/porting/simd.html)

### Inferences

- **[LOCAL] Short-run results**, ns per run on M4. Autovectorisation was off. Each run reads a different block of a 4,096-item array.

| Task                                 | Version                                    | V8: 8 / 16 / 32 items | JSC: 8 / 16 / 32 items |
| ------------------------------------ | ------------------------------------------ | --------------------- | ---------------------- |
| Two-stage property lookup, u16 to u8 | scalar                                     | 3.45 / 6.48 / 12.63   | 3.40 / 6.42 / 12.48    |
|                                      | `load8_lane` per lane                      | 3.22 / 5.92 / 11.22   | 3.27 / 6.18 / 11.94    |
| "Is any item in these 4 ranges?"     | scalar                                     | 7.32 / 14.31 / 27.41  | 7.20 / 14.01 / 27.05   |
|                                      | SIMD, `any_true` at the end                | 1.40 / 2.67 / 5.21    | 0.89 / 1.65 / 3.18     |
| Left-pack u16 below a threshold      | scalar, branchless                         | 2.58 / 5.10 / 10.15   | 2.54 / 5.02 / 10.14    |
|                                      | `bitmask` + 4 KB swizzle table             | 1.12 / 1.80 / 3.26    | 1.04 / 1.86 / 3.50     |
| Prefix sum, i32                      | scalar, 20-byte records                    | 1.65 / 2.95 / 5.62    | 1.50 / 2.76 / 5.52     |
|                                      | scalar, separate column                    | 2.03 / 3.28 / 6.04    | 1.59 / 2.86 / 5.64     |
|                                      | SIMD with `shuffle`                        | 4.07 / 8.13 / 16.26   | 1.12 / 2.04 / 4.07     |
|                                      | SIMD, source written as constant `swizzle` | 2.26 / 4.12 / 7.83    | 1.11 / 2.01 / 4.02     |
| Sum one field, i32                   | scalar, 20-byte records                    | 2.06 / 4.13 / 8.25    | 1.10 / 2.09 / 4.20     |
|                                      | SIMD, separate column                      | 1.02 / 2.03 / 4.07    | 1.02 / 2.03 / 4.06     |

- Reading the table:
  - Range tests: 5 to 5.5 times faster in V8, about 8 times in JSC. Fastest way to answer "can this rule touch this run at all?"
  - Left-pack: 2.3 to 3.1 times faster, table cost 4 KB for 16-bit lanes (256 × 16). For 32-bit lanes the table is 256 bytes (16 × 16). Both can be generated at start-up instead of shipped.
  - Lane-loaded lookup: 4–11% faster. Not worth extra code size by itself; useful only when the next step needs a vector anyway.
  - Prefix sum: a clear reason to keep pen positions scalar, or defer them to one final pass.
- **[LOCAL] LLVM autovectorisation made the scalar lookup worse.** At opt-level 3 the 16-item two-stage lookup went from 6.48 to 9.25 ns. At `s` and `z` it was about 7.3 ns. Consider `-C no-vectorize-loops -C no-vectorize-slp` with hand-written kernels.
- Struct-of-arrays against array-of-structs for 8 to 32 items: the layout alone changed scalar prefix sums by under 25%, and the record layout was sometimes faster. Columns pay off only for fields that vector code tests or edits: glyph ids, classes, masks. A mixed layout fits this: columns for ids and classes, records for positions.
- Two-level byte-shuffle lookup: one swizzle resolves 16 entries. A 64-entry byte table takes 4 swizzles plus index arithmetic, where native Arm64 has a 4-register `TBL` that Wasm does not expose. Beyond about 64 entries, plain loads should win; this was not measured.
- Skipping blocks: keep a small per-table digest (ranges, or a Bloom-style bitmap), test the entire run once with vectors, and enter scalar code only on a hit.
- A run of 8 to 32 items is 1 to 8 vectors, so loop set-up and the final scalar round trip (about 4–5 ns on M4) dominate. Do one round trip per run, not one per vector.

### Gaps

- No published Wasm benchmark was found for left-pack, prefix sum, or record-against-column layouts at 8 to 32 items.
- One crate claims compress is "~2× faster" than scalar on NEON but gives no method, so it was excluded.
- LOCAL inputs fit in L1 cache. Real property tables that miss L1 will make lookups slower than shown.
- simdutf and simdjson publish no Wasm-specific numbers that this search found.

## 4. Compact Unicode property and character-map tables: published sizes

### Takeaway

Three-stage and packed tables hold most single properties in 5 to 26 KB raw. The smallest published full shaping data set found is HarfBuzz's size-optimised build, at about 34 KB for category, combining class, mirroring, script and composition. Storing run lengths and rebuilding the lookup at load is far smaller on the wire than any ready-to-use table.

### Cited Findings

HarfBuzz (Unicode data generated by packTab):

- `hb-ucd-table.hh` holds three builds of the same data. Summing the declared arrays: default 42,755 bytes; `HB_OPTIMIZE_SIZE` 37,735; `HB_OPTIMIZE_SIZE` with `HB_NO_UCD_UNASSIGNED` 26,427. Each adds 7,686 bytes of composition and decomposition maps — computed from [hb-ucd-table.hh](https://raw.githubusercontent.com/harfbuzz/harfbuzz/main/src/hb-ucd-table.hh)
- The tables cover general category, combining class, mirroring (as a difference), script, and canonical composition/decomposition. Hangul syllables are left out and computed — [gen-ucd-table.py](https://raw.githubusercontent.com/harfbuzz/harfbuzz/main/src/gen-ucd-table.py)
- Shaper tables, same method: Universal Shaping Engine categories 5,281 bytes (4,817 size-optimised) — [USE table](https://raw.githubusercontent.com/harfbuzz/harfbuzz/main/src/hb-ot-shaper-use-table.hh); Indic 1,432 bytes — [Indic table](https://raw.githubusercontent.com/harfbuzz/harfbuzz/main/src/hb-ot-shaper-indic-table.cc); Arabic joining 749 bytes — [Arabic table](https://raw.githubusercontent.com/harfbuzz/harfbuzz/main/src/hb-ot-shaper-arabic-table.hh); emoji 624 bytes — [emoji table](https://raw.githubusercontent.com/harfbuzz/harfbuzz/main/src/hb-unicode-emoji-table.hh)
- packTab picks split points by dynamic programming, packs values into 1, 2 or 4 bits, factors out common divisors and offsets, and returns a set of size/speed trade-offs. It generates C or Rust — [packTab](https://github.com/harfbuzz/packtab)

ICU4X (`main`, December 2026). Sizes are the serialised payload from the project's own fingerprint files:

| Data                                            | Bytes                     |
| ----------------------------------------------- | ------------------------- |
| NFD data / tables / supplement                  | 35,300 / 2,133 / 4,403    |
| NFC composition                                 | 12,445                    |
| NFKD data / tables                              | 52,460 / 5,921            |
| Grapheme break rules + data (v2)                | 12,282                    |
| Word break (v2)                                 | 18,349                    |
| Sentence break (v2)                             | 18,240                    |
| Line break (v3; v2 was 30,472)                  | 26,472                    |
| Bidi class                                      | 9,848                     |
| Bidi mirroring                                  | 4,887                     |
| General category                                | 17,924                    |
| Script / script extensions                      | 26,201 / 28,812           |
| Line break property                             | 15,404                    |
| Joining type                                    | 7,107                     |
| Combining class                                 | 5,446                     |
| Indic syllabic category                         | 6,269                     |
| Thai segmentation, LSTM / dictionary / AdaBoost | 72,030 / 131,759 / 41,205 |
| Chinese-Japanese dictionary                     | 2,007,114                 |

— [normalizer](https://raw.githubusercontent.com/unicode-org/icu4x/main/provider/data/normalizer/fingerprints.csv), [segmenter](https://raw.githubusercontent.com/unicode-org/icu4x/main/provider/data/segmenter/fingerprints.csv), [properties](https://raw.githubusercontent.com/unicode-org/icu4x/main/provider/data/properties/fingerprints.csv)

Rust standard library:

- 15,290 bytes in total for 17 properties, including Alphabetic 1,763, Grapheme_Extend 911, White_Space 256, to_upper 2,068. Boolean properties use "skiplist" (run lengths with a coarse index) or de-duplicated bitsets — [unicode_data.rs](https://raw.githubusercontent.com/rust-lang/rust/main/library/core/src/unicode/unicode_data.rs)

SheenBidi (its files state "REQUIRED MEMORY"):

- Bidi class 12,784 bytes — [BidiTypeLookup.c](https://raw.githubusercontent.com/Tehreer/SheenBidi/master/Source/Data/BidiTypeLookup.c); pairing and mirroring 4,635 — [PairingLookup.c](https://raw.githubusercontent.com/Tehreer/SheenBidi/master/Source/Data/PairingLookup.c); category 22,544 — [GeneralCategoryLookup.c](https://raw.githubusercontent.com/Tehreer/SheenBidi/master/Source/Data/GeneralCategoryLookup.c); script 22,112 — [ScriptLookup.c](https://raw.githubusercontent.com/Tehreer/SheenBidi/master/Source/Data/ScriptLookup.c)

Others:

- utf8proc: `uint16` stage tables of 4,352 and 47,360 entries plus 8,555 property records, so the stage tables alone are about 103 KB — counted from [utf8proc_data.c](https://raw.githubusercontent.com/JuliaStrings/utf8proc/master/utf8proc_data.c)
- libunibreak 8 stores line-break classes as a flat byte array for the Basic Multilingual Plane plus sorted ranges above it — [linebreakdata.c](https://raw.githubusercontent.com/adah1972/libunibreak/master/src/linebreakdata.c)
- ICU's code point trie has a "fast" type, using two stages for the whole Basic Multilingual Plane, and a "small" type, using two stages only up to U+0FFF — [ICU design notes](https://icu.unicode.org/design/struct/utrie)

### Inferences

- **[LOCAL] Encodings compared**, Unicode 17.0, raw bytes → Brotli bytes. "3-stage" is the smallest raw variant of those tried.

| Property                     | Runs  | 2-stage, 256 block | 3-stage        | Sorted `(u32 start, u8 value)` | Run lengths column + values column |
| ---------------------------- | ----- | ------------------ | -------------- | ------------------------------ | ---------------------------------- |
| General category (30 values) | 4,144 | 45,824 → 3,282     | 20,240 → 4,511 | 20,720 → 8,542                 | 8,378 → **2,905**                  |
| Bidi class (23)              | 1,267 | 34,816 → 1,471     | 11,664 → 1,827 | 6,335 → 2,781                  | 2,644 → **1,137**                  |
| Combining class (56)         | 606   | 22,016 → 758       | 5,408 → 899    | 3,030 → 1,546                  | 1,270 → **646**                    |

- Three points follow:
  1. The layout that is smallest in memory is not the smallest after Brotli. Larger, more repetitive blocks compressed better than tightly split ones.
  2. Run lengths plus values is smallest both raw and compressed.
  3. All three properties together cost about 4.7 KB compressed in this form.
- **[LOCAL]** HarfBuzz's smallest variant (26,271 bytes in its two main arrays) compresses to 10,439 bytes with Brotli. It also contains script and composition indices, so this is not a like-for-like comparison with the row above. It does show that sub-byte packing leaves little for Brotli to remove.
- **[LOCAL] Decode cost at load is negligible.** Expanding the 4,144 category runs into a sorted `u32` key array took 2.4 µs in V8 and 1.8 µs in JSC. Filling a flat 128 KB table for planes 0 and 1 took 19 µs and 18 µs.
- Suggested design: ship run lengths; at start-up build a two-stage table, or a flat byte array for the Basic Multilingual Plane plus sorted keys above it. Memory use rises but download size does not.
- Combine properties into one class byte only when they are used together. Joint classes multiply the number of runs, so test the compressed size before merging.

### Gaps

- ICU4X's baked tables were not compressed here. No library publishes Brotli-compressed sizes.
- libunibreak and utf8proc do not publish total byte sizes. The utf8proc record size was not computed.
- Script data was not included in the LOCAL test, because Python's Unicode module lacks it. It has many runs and will be one of the larger columns.
- unicode-rs crates store `(char, char, class)` range tables, visible in source, but no byte totals are published.

## 5. How to arrange binary tables for good Brotli results

### Takeaway

Split records into columns, delta-code sorted columns, and split multi-byte integers into byte planes. On canonical decomposition pairs this halved the compressed size. The largest single gain came from leaving the interleaved record layout.

### Cited Findings

- WOFF2's `glyf` transform, which is a column split plus variable-length coding, gave a median reduction of about 14% in file size after Brotli on Google Fonts files. The analysis dates from 2016 — [W3C Web Fonts list, 2024](https://lists.w3.org/Archives/Public/public-webfonts-wg/2024Apr/0006.html)
- Splitting fixed-width values into byte streams before a general compressor gave "additional gains usually around 30%" on 16-bit float columns. For integers the results were mixed; timestamps always gained, and with zstd it was consistently better than bit-packed deltas — [PARQUET-2414](https://issues.apache.org/jira/browse/PARQUET-2414). This used lz4, snappy and zstd, not Brotli.
- meshoptimizer follows the same principle: its encoded vertex data is designed to stay compressible by a general compressor, and decodes at 3–6 GB/s natively — [meshoptimizer README](https://github.com/zeux/meshoptimizer/blob/master/README.md)

### Inferences

- **[LOCAL] 2,081 canonical decompositions** (code point, first, second; Hangul excluded), Brotli 11:

| Layout                                  | Raw    | Brotli    |
| --------------------------------------- | ------ | --------- |
| Records, 3 × u32                        | 24,972 | 6,666     |
| Records, 3 × u24                        | 18,729 | 6,418     |
| Columns, u24                            | 18,729 | 5,969     |
| Columns, split into byte planes         | 18,729 | 4,065     |
| Columns, varint, delta on the key       | 10,091 | 3,919     |
| Columns, varint, delta on key and first | 8,611  | **3,459** |
| Columns, varint, delta on all three     | 7,621  | 3,464     |
| Sorted by second then first, all delta  | 7,996  | 4,008     |

- Notes on the table:
  - Byte planes gained 32% over plain columns with no size change and a trivial decoder. Delta plus varint gained about 15% more.
  - Keeping the natural sort order beat re-sorting by the second character.
  - Interleaving lengths with values cost 9–22% more than separate columns: 3,177 against 2,905 bytes for general category, 1,382 against 1,137 for bidi class.
- On already packed trie index arrays, byte planes gained almost nothing: 7,467 → 7,447 bytes on HarfBuzz's default `u16` array. Apply them to raw columns, not to packed tries.
- Column order: put columns with similar byte statistics next to each other, so matches and context models carry over. This is a general property of the format and was not measured here.
- One decoder for all tables (varint, zigzag delta, run length) keeps the code cost to a single small routine. Weigh each extra transform against its decoder's own compressed size, often 50 to 150 bytes; that figure is an estimate.

### Gaps

- No published Brotli-specific study of byte planes or delta coding on small integer tables was found.
- Tests compressed each table alone. Inside one Wasm file, tables share a window with code and other data, so real savings will differ.

## 6. Reducing Wasm code size

### Takeaway

Published gains from `wasm-opt` are about 10–20% with further savings from removing panic and formatting code. `s` and `z` save about 9–12% of code compared with opt-level 3, but data tables usually dominate text libraries and no optimisation level shrinks those.

### Cited Findings

- Rust and WebAssembly book: `"s"` can sometimes produce smaller output than `"z"`, so measure both. `wasm-opt` often saves another 15–20%. Formatting and panic code are listed as common causes of bloat — [code size reference](https://rustwasm.github.io/book/reference/code-size.html)
- The book's small example: 29,410 bytes by default; 17,317 after LTO, opt-level `z` and `wasm-opt -Oz`; 9,045 after gzip — [Shrinking .wasm size](https://rustwasm.github.io/book/game-of-life/code-size.html)
- `panic=immediate-abort` is now a panic strategy in the compiler and removes panic hooks and message code. It remains unstable, and needs the standard library to be rebuilt — [rustc codegen options](https://doc.rust-lang.org/nightly/rustc/codegen-options/index.html), [PR 146317](https://github.com/rust-lang/rust/pull/146317)
- Native macOS "hello world" sizes: 51 KB with a size-optimised standard library, 30 KB after adding `panic=immediate-abort` — [min-sized-rust](https://github.com/johnthagen/min-sized-rust). Not a Wasm figure.
- A guide for small on-chain Wasm contracts says rebuilding the standard library with immediate abort, combined with turning off a storage cache, saves roughly 20%, and that `wasm-opt` usually nets around 10% — [Arbitrum Stylus](https://docs.arbitrum.io/stylus/how-tos/optimizing-binaries)
- Embedded Rust study: applying its size guidelines cut one firmware image by 76 kB (19%) and an operating-system kernel by 23 kB (26%). Monomorphisation is one of its four main causes — [NSF paper](https://par.nsf.gov/servlets/purl/10349891). The numbers are for all guidelines together.
- Twiggy lists repeated generic copies and estimates the saving from removing them — [Twiggy, monomorphisation](https://rustwasm.github.io/twiggy/concepts/generic-functions-and-monomorphization.html)

### Inferences

- **[LOCAL] A module using three Unicode crates** (`unicode-normalization` 0.1.26, `unicode-segmentation` 1.14.0, `unicode-bidi` 0.3.18), with fat LTO, one codegen unit, `panic=abort`, stripped, no `wasm-opt`:

| opt-level | Total   | Code section | Data section | Brotli |
| --------- | ------- | ------------ | ------------ | ------ |
| 1         | 262,679 | 82,832       | 179,471      | 85,862 |
| 2         | 246,273 | 66,918       | 179,055      | 80,863 |
| 3         | 247,000 | 67,645       | 179,055      | 80,989 |
| s         | 240,727 | 61,454       | 178,979      | 79,600 |
| z         | 239,458 | 59,354       | 179,711      | 79,538 |

Going from 3 to `z` cut code by 12% but the compressed total by only 1.8%. Tables were 72–75% of the file. **For a text library, table encoding is worth far more than the optimisation level.**

- **[LOCAL] SIMD kernels lose little at small opt levels.** Same benchmark module at 3 / 2 / s / z: 10,830 / 10,731 / 8,497 / 8,510 bytes raw and 3,640 / 3,541 / 2,899 / 2,968 with Brotli. Hand-written range tests and lane lookups ran at the same speed at every level. Left-pack was 5–12% slower at `s` and `z`. Scalar prefix sums were 22–30% slower. The varint decoder at `z` took 37 µs against 24 µs to fill the flat table, which does not matter once per load.
- So build with `s` and hand-write the hot kernels with intrinsics.
- Since each `i8x16.shuffle` and `v128.const` carries 16 bytes of data plus an opcode, share masks through locals, or load them from one table when several kernels need them.
- Checks that help before reaching for nightly features: use `get_unchecked` or masked indices in hot table reads; avoid `format!`, `unwrap` with messages, and slice indexing in library code; make generic outer functions thin wrappers over one concrete inner function.

### Gaps

- `wasm-opt` was not installed, so no local figure exists for its passes, and no per-pass published numbers were found.
- `panic=immediate-abort` was not tested locally because it needs a nightly compiler.
- No Wasm case study was found that isolates monomorphisation or reports Brotli sizes.
