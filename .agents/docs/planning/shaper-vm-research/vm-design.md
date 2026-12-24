---
type: Research Note
title: 'Bytecode VM design'
description: 'Dispatch, pre-decoding, block opcodes, program shrinking and small runtimes, with measured effects.'
status: draft
---

# VM and interpreter design for small, table-heavy, domain-specific runtimes inside WebAssembly

Current as of 22 December 2026. Labels: **[M]** = measured result, setup given; **[C]** = claim or description without independent measurement. "Read directly" means the paper's text was extracted and read. Other web pages were read through a summarising fetch tool, so exact quotes should be re-checked before being quoted in print. All percentages are the authors' own.

## 1. Dispatch: switch, threading, tail calls, register vs stack, and what changes inside Wasm

### Takeaway

On modern native CPUs the dispatch style is worth only a few percent. Inside WebAssembly the best evidence says a plain `switch` (`br_table`) loop is as good as or better than tail-call threading in most engines, and that pre-decoding and executing fewer instructions are worth far more (about +57% to +146%) than any dispatch trick.

### Cited Findings

**Native dispatch**

- [M] Rohou, Swamy and Seznec (CGO 2015), as quoted on python-dev: Python 3.3.2 without computed gotos averaged 12.8 mispredictions per thousand instructions (MPKI) on Nehalem, 3.5 on Sandy Bridge and 1.4 on Haswell. In simulation with ITTAGE the rate can fall below 0.5 MPKI. The same post notes the paper did not compare against a computed-goto build. Secondary source; the paper itself was not accessible — [python-dev, 2015](https://mail.python.org/pipermail/python-dev/2015-August/141172.html)
- [M] Counter-evidence for large interpreters, September 2026 (read directly): on an Intel Core i7-13700H, CPython 3.13 server workloads show 15.2x and 25.5x the indirect-branch MPKI of the SPEC CPU 2026 intspeed and intrate averages. In gem5, growing ITTAGE from 16 KB to 64 KB raises IPC by a harmonic mean of 5.1%. Dispatch branches are 80.9% of indirect mispredictions — [Zheng & Sasaki, arXiv 2609.34263](https://arxiv.org/pdf/2609.34263)
- [M] CPython's tail-call interpreter, corrected (pyperformance, relative to clang 18 computed goto): i5-13500: clang 19 is 1.09x slower, clang 19 with tail duplication restored 1.01x faster, tail-call 1.03x faster, gcc 1.02x faster. Apple M1: clang 19 1.12x slower, tail-call unchanged. The first-announced 10–15% gain was mostly an LLVM 19 regression in the baseline; the real gain is about 1–5% — [Nelson Elhage](https://blog.nelhage.com/post/cpython-tail-call/)
- [M] In the same tests a plain `switch` under clang 18 was 1.01x faster than computed goto, because clang duplicates the dispatch branch by itself. Duplicated dispatch is worth about 2% on current hardware, not the historical 20–100% — [Nelson Elhage](https://blog.nelhage.com/post/cpython-tail-call/)
- [M] The Python 3.14 documentation gives a 3–5% geometric mean on pyperformance, against 3.14 built with Clang 19 without the new interpreter — [Python 3.14 What's New](https://docs.python.org/3/whatsnew/3.14.html)

**Interpreters compiled to Wasm**

- [M] CPU-emulator cores (PowerPC, 48 instructions), Emscripten 4.0.10 `-O2 -mtail-call`, shared cloud Xeon 8370C, 1 September 2026, change against a one-function `switch`: — [emu-core-bench](https://github.com/pappadf/emu-core-bench)

  | Design                                                           | V8 (Node 22)  | Chromium 145  | Native gcc 13  |
  | ---------------------------------------------------------------- | ------------- | ------------- | -------------- |
  | Tail-call (`return_call_indirect`)                               | −16% to −59%  | −24% to −54%  | −9.4% to +6.4% |
  | Central loop with `call_indirect`                                | −19% to −27%  | −29% to −35%  | −6.7% to +6.4% |
  | Pre-decoded, raw instruction kept                                | +60% to +100% | +57% to +86%  | +41% to +52%   |
  | Pre-decoded, operands extracted, specialised ids, 8-byte entries | +79% to +138% | +74% to +146% | +67% to +108%  |
  | Same with 16-byte entries                                        | +77% to +122% | +65% to +138% | +69% to +110%  |

- The same project blames the per-dispatch cost of `call_indirect` (table bounds check, signature check, call) for the tail-call loss. It recommends "a flat `br_table` switch over a specialized-id, operand-pre-extracted, 8-byte predecoded format". Its Firefox 146 run had tail-call about equal to switch and pre-decode at +55% to +99%, but the author calls that run compromised (about 8x slower than V8, apparently stuck in a non-optimising tier). Safari was not measured. One author, synthetic kernels — [emu-core-bench README](https://raw.githubusercontent.com/pappadf/emu-core-bench/main/README.md)
- [M] Independent agreement, April 2026: a Rust CPU-emulator VM, Mandelbrot, Apple M1 Max, milliseconds, switch-style VM vs tail-call: Firefox 264 vs 311; Chrome 244 vs 905; Wasmtime 128 vs 595; native ARM64 125 vs 76. Tail calls won clearly in native code and lost in every Wasm engine tested — [Matt Keeter](https://www.mattkeeter.com/blog/2026-04-05-tailcall/)
- [M] On x86-64 (Threadripper 5955WX) the same program had 4.3x (switch) and 6.5x (tail-call) overhead over the best native version in Wasmtime, but 2.4x and 2.3x under an ahead-of-time Wasm-to-C compiler. The author reads the browser gap as an implementation accident, not a limit of Wasm; Wasm engines also give few register arguments (6 on x86-64, 8 on AArch64 in SpiderMonkey) — [Andy Wingo](https://wingolog.org/archives/2026/04/07/the-value-of-a-performance-oracle)
- [M] Conflicting older result: a 2023 toy experiment under Emscripten had tail calls about 12% faster than switch — [discuss.python.org](https://discuss.python.org/t/interpreter-dispatch-and-performance-on-webassembly/27246). It used a tiny opcode set, and the 2026 results on larger interpreters point the other way.
- V8 since Chrome 137 can speculatively inline up to four `call_indirect` targets. A 200-million-call microbenchmark fell from about 675 ms to about 90 ms, but a SQLite Wasm build gained only about 1% — [V8 blog](https://v8.dev/blog/wasm-speculative-optimizations)
- Giant switch loops can hit optimiser faults. In a 2020 SpiderMonkey bug a 1,000-case microbenchmark ran about 10x slower than in V8. The cause was loop-invariant code motion hoisting work out of handlers, not `br_table` itself — [Mozilla bug 1641599](https://bugzilla.mozilla.org/show_bug.cgi?id=1641599)
- WAMR reports about 7% on CoreMark from label-table dispatch, after translating stack bytecode to register form [C, vendor; native] — [Intel/WAMR](https://www.intel.com/content/www/us/en/developer/articles/technical/webassembly-interpreter-design-wasm-micro-runtime.html)

**Browser support (WebAssembly project's feature data, read 22 December 2026)**

| Feature                   | Chrome     | Firefox         | Safari             |
| ------------------------- | ---------- | --------------- | ------------------ |
| Tail calls                | 112        | 121             | 18.2               |
| Fixed-width SIMD          | 91         | 89              | 16.4               |
| Relaxed SIMD              | 114        | 145             | 27.3               |
| Multi-memory              | 120        | 125             | not listed         |
| Branch hinting            | 137        | 148             | 16                 |
| Typed function references | 119        | 120             | 18                 |
| Wide arithmetic           | flag       | Nightly or flag | Technology Preview |
| Custom page sizes         | not listed | not listed      | not listed         |

— [WebAssembly features.json](https://raw.githubusercontent.com/WebAssembly/website/main/features.json)

**Register vs stack**

- [M] Shi et al. 2005 (read directly), Java VM, Pentium 4: register code removes more than 47% of executed VM instructions, bytecode is 25% larger, and running time falls 32.3% with switch dispatch and about 26.5% with threaded dispatch — [Virtual Machine Showdown](https://www.usenix.org/legacy/events/vee05/full_papers/p153-yunhe.pdf)
- V8's Ignition uses registers plus an implicit accumulator operand to shorten encodings. Its bytecode is 25–50% of the size of baseline machine code [M, vendor] — [V8 blog](https://v8.dev/blog/ignition-interpreter)

### Inferences

- For a small VM in Wasm: one function, one dense `switch`, no tail calls. Hold hot state in locals.
- The dispatch-count reduction from register code matters more here than on native hardware, because Wasm adds a bounds check and jump per dispatch that the program cannot remove. Pentium 4 percentages should not be carried over, but the instruction-count reduction can be.
- Rohou and the 2026 paper do not conflict: small stable programs predict well, large indirect-branch footprints do not. A small opcode set running a few table programs is nearer the first case.
- 8-byte pre-decoded entries beating 16-byte ones on V8's memory-heavy kernel suggests keeping instruction words compact.

### Gaps

- No Safari/JavaScriptCore interpreter-dispatch benchmark was found, and no clean optimised-Firefox figure beyond Keeter's.
- No per-operation `br_table` cost in cycles was found for any current engine.
- `call_ref` dispatch (no signature check) is untested in the sources; emu-core-bench says it is not reachable from C/LLVM.

## 2. Superinstructions, operand specialisation, inline caching, quickening

### Takeaway

Fusing common sequences and specialising operands reliably help, because they cut the number of dispatches. The large published speedups (up to 4.55x) come from old CPUs and simple stack VMs; modern whole-system gains are nearer 1.2x to 1.5x. A fused opcode that contains the loop itself is the strongest form.

### Cited Findings

- [M] Casey, Ertl and Gregg (TOPLAS 2007, read directly), Celeron-800 and Pentium 4: superinstructions up to 3.39x, replication up to 3.07x and both together up to 4.55x over threaded code. Build-time-only variants reach up to 2.35x. The Java VM gained less (best 2.76x; best build-time variant 1.83x), because its instructions do more work each — [Casey et al.](https://mural.maynoothuniversity.ie/id/eprint/10188/1/KC-Optimizing-2007.pdf)
- [M] Selection method in the same paper: 400 extra instructions chosen from a training run, then greedy longest-match parsing, which was nearly as good as optimal parsing. Static superinstructions depend more than replication on how well the training run matches real use — [Casey et al.](https://mural.maynoothuniversity.ie/id/eprint/10188/1/KC-Optimizing-2007.pdf)
- [M] Costs in the same paper: run-time replication generated about 1 MB of native code for a 30,000-line Forth program; superinstructions without replication about 200 KB. On one benchmark on the small-cache Celeron, instruction-cache misses took 23% of cycles and caused a 1.11x slowdown. 400 superinstructions needed only 60% of the indirect branches that 400 replicas needed — [Casey et al.](https://mural.maynoothuniversity.ie/id/eprint/10188/1/KC-Optimizing-2007.pdf)
- Proebsting (POPL 1995): inferred superoperators "can double or triple" interpreted speed and shrink executables [M per abstract] — [abstract](https://experts.arizona.edu/en/publications/optimizing-an-ansi-c-interpreter-with-superoperators/). Candidates are weighted by static count (for size) or expected execution count (for speed), and larger interpreters can be offset by smaller bytecode [via search summary] — [paper copy](https://scispace.com/pdf/optimizing-an-ansi-c-interpreter-with-superoperators-2p3d66qy4e.pdf). A course handout says about twenty superoperators are enough [C] — [handout](https://www2.cs.arizona.edu/~collberg/Teaching/553/2011/Resources/sam-handout.pdf)
- [M] V8's regular-expression interpreter: after peephole fusion the new interpreter averaged about 1.45x and up to 2x the old one. For `/[^_]*/`, a fused bytecode that contains the loop replaces 17 dispatches with one. Patterns were chosen from the most frequent sequences on real websites. It came close to JIT code on most benchmarks, except very long inputs — [V8 blog](https://v8.dev/blog/regexp-tier-up)
- [M] CPython 3.11 is on average 1.22x faster than 3.10 on pyperformance, for the whole project rather than specialisation alone — [What's New commit](https://www.python.org/pipermail/python-checkins/2022-April/175583.html). PEP 659 estimates 10–60% by workload [C] — [PEP 659](https://peps.python.org/pep-0659/)
- CPython started with five superinstructions — [commit, 2021](https://www.python.org/pipermail/python-checkins/2021-August/171866.html) — and later replaced several pairs with single designed instructions — [GH-105230](https://www.python.org/pipermail/python-checkins/2023-June/183285.html)
- wasm3 specialises by operand location: up to three handlers per opcode with one virtual register; a second register would push that to about ten. It says fusing common sequences helps only sometimes [C] — [wasm3 Interpreter.md](https://raw.githubusercontent.com/wasm3/wasm3/main/docs/Interpreter.md)
- Lua 5.4 has immediate and constant operand variants such as `OP_ADDI` and `OP_ADDK` — [lopcodes.h](https://www.lua.org/source/5.4/lopcodes.h.html)
- [M] In a 68K emulator core on V8, removing unneeded flag writes at decode time raised the gain over switch from +82–142% to +89–174%. This is liveness analysis on the program, not faster dispatch — [emu-core-bench](https://github.com/pappadf/emu-core-bench)

### Inferences

- If programs are built ahead of time from known tables, quickening has little to add: type and operand facts are already known, so do the specialisation in the compiler and emit the specialised opcode.
- Choose fused opcodes from execution counts over a representative corpus, not one input; keep a held-out set, given the training sensitivity Casey et al. report.
- Prefer opcodes that own a loop ("skip while class in set", "scan coverage") to pairs of small ones: the saving grows with input length.
- Replication should be skipped: it costs bytes and its benefit depended on predictors that have since improved.

### Gaps

- No isolated, modern measurement of superinstructions alone in CPython, Lua or Ignition was found.
- No published figure was found for bytes per added superinstruction in a Wasm build; measure it locally.

## 3. Vectorised and data-parallel interpreters, and small inputs

### Takeaway

Processing a block per instruction removes interpretation overhead, but database engines need roughly 128 to 8,000 items for the full effect and slow down below about 64. At 8 to 32 items the gain comes from fitting the input in one or two SIMD registers, with a scalar path for anything shorter than one register.

### Cited Findings

- [M] MonetDB/X100 (read directly), TPC-H Query 1, AthlonMP and Itanium 2: best vector size about 1,000, with all sizes from 128 to 8K working well. Size 1 suffers heavy interpretation overhead — [Boncz et al., CIDR 2005](https://www.cidrdb.org/cidr2005/papers/P19.pdf)
- [M] Same paper: compound primitives (several operations fused in one loop) often ran twice as fast as single-operation primitives, because intermediates stay in registers instead of memory. It has hundreds of primitives, generated from patterns, in a binary under 1 MB. Dropping some specialised versions to save size is suggested, with fallback to vector size 1 — [Boncz et al., CIDR 2005](https://www.cidrdb.org/cidr2005/papers/P19.pdf)
- [M] Kersten et al. (VLDB 2018, read directly), Skylake-X: sizes below 64 and above 64K "decrease performance significantly"; 1,000 is a good default. Vectorised and compiled engines are close overall — [Kersten et al.](https://www.vldb.org/pvldb/vol11/p2209-kersten.pdf)
- [M] Same paper on AVX-512: 8.4x on a dense selection microbenchmark, at most 2.7x with a selection vector (sparse), and 1.4x on the full query. Gather instructions gave at most 1.1x — [Kersten et al.](https://www.vldb.org/pvldb/vol11/p2209-kersten.pdf)
- DuckDB uses 2,048 tuples and has constant and dictionary vector forms that avoid repeated work — [DuckDB docs](https://www.duckdb.org/docs/current/internals/vector)
- [M] Velox Unicode length functions, Apple M3: 9.7x and 7.7x at 16 bytes and 15.3x and 11.3x at 64 bytes (50% ASCII), but 1.02x to 1.25x slower at 4 bytes. Strings shorter than one register skip the SIMD loop — [Velox blog](https://velox-lib.io/blog/simd-capped-unicode-length/)
- [M] Data-parallel finite-state machines (ASPLOS 2014, abstract and text read directly): following transitions from all states at once with byte shuffles gives up to 3x on one core and up to 21x with 8 cores. All tested machines fell to 16 or fewer active states within 20 steps on random input — [Mytkowicz et al.](https://microsoft.com/en-us/research/wp-content/uploads/2016/02/asplos302-mytkowicz.pdf)
- [M, vendor] ispc reports 3x or better on 4-wide SSE and 5–6x on 8-wide AVX over scalar code — [ispc](https://ispc.github.io/perf.html)
- [M] Bytecode on a GPU (read directly): Keeter's 2020 renderer interprets a 6,056-instruction program per pixel. Brute-force interpretation had 19x overhead over compiled code (58 vs 3 ms per megapixel). Shortening the program per region cut it to 356 instructions per tile and 28 per subtile on average, and the full interpreter then beat the compiled version from about 1,536² pixels — [Keeter, SIGGRAPH 2020](https://www.mattkeeter.com/research/mpr/keeter_mpr20.pdf)
- [M] CPU successor (Fidget), 7,867-expression model: interpreter 5.8 s vs JIT 182 ms when evaluated by brute force (31x), but 6 ms vs 4.6 ms with program simplification — [Fidget](https://www.mattkeeter.com/projects/fidget/)

### Inferences

- With 16-bit items, 8 to 32 items fill only one to four 128-bit registers. "Vector size" should mean the whole run, one opcode touching all of it, with no selection vectors for such short inputs; use bit masks.
- Sparse and gather-heavy steps gain little (1.1x to 2.7x above). Class lookup by table is gather-shaped, and Wasm fixed-width SIMD has no gather. Real SIMD wins should be sought in dense steps: classifying, comparing against small sets, finding candidate positions, adding positions.
- Best use of a "parallel opcode": first produce a mask of positions where any rule could start, then run scalar matching only there. This is the regular-expression prefilter idea.
- The Keeter results are the strongest evidence for this project: reducing the program to what the input can trigger turned a 19–31x interpreter penalty into parity or better.
- Following all state-machine states at once is unlikely to pay for 8 to 32 items: the paper's gain relies on long inputs.

### Gaps

- No published vectorised-interpreter measurement at exactly 8–32 items was found. Kersten's plot covers that range, but only "<64 is significantly slower" is stated in the text.
- No SIMD short-input benchmark inside Wasm engines was found.
- No small-batch figures were found for Velox operators.

## 4. Compile-time optimisation of table programs

### Takeaway

Doing work ahead of time is the safest way to add speed without runtime bytes, and dead-rule removal is the largest single lever. Full partial evaluation into Wasm gives about 2x but multiplies code size, so it suits a few hot programs rather than every input.

### Cited Findings

- [M] weval (PLDI 2025, read directly), Octane on Wasmtime: 2.17x average speedup from specialising SpiderMonkey's interpreter, up to 2.93x. Of that, 1.37x came from keeping interpreter state (locals and operand stack) out of memory. PUC-Rio Lua gained 1.84x on simple benchmarks — [Fallin & Bernstein](https://arxiv.org/pdf/2411.10559)
- [M] Costs in the same paper: the Wasm module grew from 8 MiB to 52 MiB for 7.5 MiB of JavaScript plus 2,320 inline-cache stubs. Compilation took 350 CPU-seconds, 44 s on 12 cores. The tool is about 5,000 lines of Rust and the interpreter needed 133 lines of changes — [Fallin & Bernstein](https://arxiv.org/pdf/2411.10559)
- The project README still describes it as beta and not ready for production — [weval](https://github.com/tekknolagi/weval)
- [M] Superoptimising a real bytecode, eBPF: K2 cuts size 6–26% against the best clang output — [K2](https://k2.cs.rutgers.edu/). EPSO (2025) averages 24.37%, up to 68.87% — [EPSO](https://arxiv.org/abs/2511.15589v1)
- [M] Minotaur (OOPSLA 2024) for SIMD code, Cascade Lake: 7.3% average on GMP (13% maximum), 1.5% average on SPEC CPU 2017. Results are formally verified — [OOPSLA listing](https://2024.splashcon.org/details/splash-2024-oopsla/109/Minotaur-A-SIMD-Oriented-Synthesizing-Superoptimizer)
- [M] Equality saturation: Diospyros kernels beat existing DSP library implementations by 3.1x on average, on small fixed-size kernels — [Diospyros](https://par.nsf.gov/biblio/10232895). Isaria takes an executable interpreter of the instruction set as its specification and derives the rewrite rules from it — [Isaria slides](https://cs.utexas.edu/~sgt/papers/isaria-slides.pdf)
- [M] Compiling DWARF unwind tables, themselves programs for a small stack machine, to native code ahead of time gave 11x–25x faster unwinding — [Bastian et al., OOPSLA 2019](https://hal-univ-tlse3.archives-ouvertes.fr/INRIA/hal-02297690)
- Per-region program shortening: see Keeter in section 3 (6,056 instructions to 28 on average).

### Inferences

- Suggested order: remove rules the character set can never trigger; group rules by first item; fuse sequences; specialise operands; only then search for better opcodes.
- The Isaria approach fits well: an executable description of the VM can serve as both test oracle and rewrite-rule source. Use equality saturation offline, never at run time.
- The 1.37x weval got from state handling applies by hand: keep cursor, mask and accumulator in Wasm locals, not linear memory.
- Superoptimiser gains on already-optimised code are modest (1.5–26%). Expect a tidy-up, not a breakthrough.

### Gaps

- No work was found using egg or a superoptimiser to choose a whole VM instruction set from a corpus.
- No Souper figures were collected.
- No weval result was found for a small, table-driven interpreter.

## 5. Generating Wasm per input in the browser vs interpreting

### Takeaway

Browser code generation costs roughly 0.1 to 1 ms per module and pays back only after a lot of repeated work. For short runs of text an interpreter should win, and generation should at most be an optional tier.

### Cited Findings

- [M] v86 fork, V8 with lazy function compilation: synchronous `new WebAssembly.Module()` took 0.1–0.6 ms for 12–150 KB modules. Asynchronous `instantiate` averaged 12–17 ms during a boot, up to about 400 ms. Loaded machine, indicative only — [v86 fork PR](https://github.com/portlandhodl/v86_64/pull/4)
- [M] PowerPC emulator, Node/V8: asynchronous compile plus instantiate took 0.917 ms for an 866-byte module. The warm kernel ran 10.8x faster than the native interpreter. A real workload gained 2.28x over 50M guest instructions, but only 1.35x over 100M as coverage fell — [ppc-rs PR](https://github.com/benletchford/ppc-rs/pull/133)
- [M] A SQLite-compatible Go engine that generates Wasm from query bytecode: entering generated code cost about 36 ns under js/wasm against 4.7 ns natively. Its hot-count threshold had to rise from 3 to 24; at 8, one query was slower than with no JIT. The PR gives no clean JIT vs interpreter figure — [musql PR](https://github.com/samyfodil/musql/pull/10)
- [M] JIT from inside Wasm by importing the main module's memory and function table: about 1.5x on a small Python example (1.716 s to 1.161 s) under Wasmtime — [Andy Wingo, 2022](https://wingolog.org/archives/2022/08/18/just-in-time-code-generation-within-webassembly)
- Baseline compile throughput: about 50 ns per Wasm byte on one desktop core (2020) — [Andy Wingo, 2020](https://wingolog.org/archives/2020/04/14/understanding-webassembly-code-generation-throughput); V8 says "tens of megabytes per second" [C] — [V8 docs](https://v8.dev/docs/wasm-compilation-pipeline)
- [M] SQL to Wasm on V8: complex queries compile in under a millisecond (abstract), and the optimising tier compiles up to 36x faster than HyPer's LLVM pipeline — [Haffner & Dittrich](https://arxiv.org/abs/2104.15098)
- [M] Copy-and-patch (native only; figures checked in the paper): a WebAssembly compiler with 1,666 stencils in 35 kB. It compiles 4.9–6.5x faster than V8's baseline compiler, and its code runs 39–63% faster — [Xu & Kjolstad](https://arxiv.org/pdf/2011.13127)
- V8 interprets a regular expression once and compiles to native code on the second run, or immediately for long subjects — [V8 blog](https://v8.dev/blog/regexp-tier-up)
- **Synchronous size limit, sources conflict.** Chromium raised the main-thread limit from 4 KB to 8 MB in May 2023, after an 8 MB module compiled in under 200 ms on a Pixel 1 — [Chromium commit](https://chromium.googlesource.com/chromium/src/+/d1a1a8fdd9b28feaf5d3accc0578092444a1083e). The blink-dev thread targeted Chrome 114 — [blink-dev](https://groups.google.com/a/chromium.org/g/blink-dev/c/nJw2zwaiJ2s). web.dev — [guide](https://web.dev/articles/loading-wasm) — and the v86 PR above still say 4 KB. The commit is the primary source; the others look stale.
- **Content security policy.** With a CSP header and no `'wasm-unsafe-eval'` (or `'unsafe-eval'`) in `script-src`, all WebAssembly loading is blocked — [MDN](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/script-src)

### Inferences

- Any page that can run the Wasm VM already permits Wasm compilation, so CSP is not an extra barrier to generating more Wasm, unless the VM also has a non-Wasm fallback.
- Rough break-even: at 0.5 ms per module, saving 1 µs per run needs about 500 runs of the same program. Per-call entry cost (tens of ns) is negligible for long loops but not for calls that handle one item.
- True copy-and-patch is not available to code running in Wasm, which cannot write executable memory. The equivalent is joining prebuilt Wasm function bodies into a new module.
- A code generator also costs download bytes, which competes directly with adding opcodes.

### Gaps

- No measured case was found of per-query Wasm generation paying off for SQLite itself in a browser.
- No peer-reviewed study was found of break-even thresholds for browser Wasm JITs; the figures above are single-project pull requests.
- Regex-to-Wasm (EPFL's Rawr) is reported to beat V8's linear engine, but the numbers were not accessible — [EPFL record](https://infoscience.epfl.ch/entities/publication/d4e2dcb1-370b-43e1-ab42-7f952e74230e)

## 6. Tiny VMs with a rich domain: what kept runtimes small

### Takeaway

Small runtimes keep a fixed, narrow core and put growth in data, in the ahead-of-time compiler, or in optional modules. Those that grow do so mainly through optional features, not through core opcodes.

### Cited Findings

- eBPF: a fixed 64-bit instruction (128-bit form for wide immediates) and named conformance groups, so implementations can support subsets — [RFC 9669](https://www.rfc-editor.org/rfc/rfc9669.html). Platform features come through numbered helper functions rather than new instructions — [kernel docs](https://kernel.org/doc/html/v6.4/bpf/instruction-set.html)
- zstd: the smallest decoder uses one Huffman decoder variant (`HUF_FORCE_DECOMPRESS_X1`) and one sequence decoder variant (`ZSTD_FORCE_DECOMPRESS_SEQUENCES_SHORT`), both implied by `ZSTD_LIB_MINIFY`. The specialised fast loops are the removable part — [zstd lib README](https://raw.githubusercontent.com/facebook/zstd/dev/lib/README.md)
- Brotli ships a predefined dictionary of roughly 120 KiB: domain knowledge kept as data — [Wikipedia](https://en.wikipedia.org/wiki/Brotli)
- Hermes moves parsing and compiling to build time and memory-maps the bytecode, so pages load only when needed. Compressed bytecode is a little larger than compressed JavaScript, but smaller native code gives a smaller app overall [C, vendor] — [Meta Engineering](https://engineering.fb.com/2019/07/12/android/hermes/)
- [M, vendor] Rive web runtime, brotli -9: 222 KB lite, 567 KB canvas, 648 KB WebGL2 (707, 1,728 and 2,179 KB raw) — [Rive docs](https://rive.app/docs/runtimes/runtime-sizes). The search summary says lite omits text and audio.
- dotLottie's docs give about 500 KB compressed for its Wasm engine — [LottieFiles docs](https://docs.lottiefiles.com/en/runtimes/distributions/js/v0.x/core-concepts.md); its marketing page says about 150 KB — [LottieFiles](https://lottiefiles.com/dotlottie). Unresolved conflict; prefer the docs.
- `regex-lite` gets smaller by dropping Unicode classes, set operations and fast engines, and is "typically substantially slower". No byte figures on the page — [regex-lite docs](https://docs.rs/regex-lite/latest/regex_lite/)
- wasm3: about 64 KB of code and 10 KB of RAM as minimum requirements — [wasm3](https://github.com/wasm3/wasm3)
- Ignition cut Chrome memory per tab by about 5% in early trials, by storing bytecode in place of machine code [M, vendor] — [V8 blog](https://v8.dev/blog/ignition-interpreter)

### Inferences

- Three habits recur: one general slow path per feature, with fast paths as removable extras; domain facts as compressed data; complex decisions made at build time.
- For rare or irregular behaviour, a helper call (one opcode taking a function number) keeps the opcode space and dispatch loop stable, as in eBPF.
- The Rive figures warn that whole feature areas dominate size; separate modules control growth better than trimming opcodes.

### Gaps

- No documented size history over time was found for any of these runtimes, so "stayed small as features grew" is not proven by data.
- No byte sizes were found for a minimal zstd decoder, uBPF or a DWARF expression interpreter.
- Whether Rive files can skip unknown properties was not confirmed.

## 7. Comparison and recommendation for the instruction set

### Takeaway

Order of expected value for a small VM in Wasm: shrink the program, reduce dispatches, work on the whole run at once, and only then tune dispatch.

### Cited Findings

| Technique                                    | Measured effect                                                                                                                                                                    | Size effect             | Fit for a tiny VM in Wasm      |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------ |
| Remove inactive program parts                | 6,056 to 28 instructions; 31x JIT gap falls to about 1.3x — [MPR](https://www.mattkeeter.com/research/mpr/keeter_mpr20.pdf), [Fidget](https://www.mattkeeter.com/projects/fidget/) | Smaller programs        | Best first step                |
| Pre-decoded, specialised 8-byte instructions | +74% to +146% on V8 — [emu-core-bench](https://github.com/pappadf/emu-core-bench)                                                                                                  | Larger program data     | Strong, if built ahead of time |
| Loop-owning fused opcodes                    | 17 dispatches to 1; new interpreter 1.45x on average — [V8](https://v8.dev/blog/regexp-tier-up)                                                                                    | A handler each          | Strong                         |
| Compound block primitives                    | Often 2x over single primitives — [X100](https://www.cidrdb.org/cidr2005/papers/P19.pdf)                                                                                           | A handler each          | Good for dense steps           |
| Register rather than stack code              | 47% fewer instructions, 26–32% less time (2005) — [Shi et al.](https://www.usenix.org/legacy/events/vee05/full_papers/p153-yunhe.pdf)                                              | +25% bytecode           | Good                           |
| SIMD at 16 bytes or more                     | 7.7–9.7x at 16 bytes; slower at 4 — [Velox](https://velox-lib.io/blog/simd-capped-unicode-length/)                                                                                 | Needs a scalar path     | Good for dense steps only      |
| Partial evaluation to Wasm                   | 1.84–2.17x — [weval](https://arxiv.org/pdf/2411.10559)                                                                                                                             | 8 to 52 MiB in the test | Few hot programs only          |
| Tail-call dispatch in Wasm                   | −16% to −59% on V8 — [emu-core-bench](https://github.com/pappadf/emu-core-bench); slower in 3 of 3 engines — [Keeter](https://www.mattkeeter.com/blog/2026-04-05-tailcall/)        | Function per opcode     | Avoid for now                  |
| Wasm generated in the browser                | About 0.1–1 ms per module — [v86 fork](https://github.com/portlandhodl/v86_64/pull/4), [ppc-rs](https://github.com/benletchford/ppc-rs/pull/133)                                   | Generator code          | Optional, later                |

### Inferences

- Suggested shape: a compact register or accumulator VM; fixed 8-byte pre-decoded instructions pointing into read-only tables; one dense `switch`; a small set of whole-run opcodes that return bit masks; scalar match opcodes run only at masked positions; one helper-call opcode for rare behaviour.
- What would change this advice: a Safari measurement favouring tail calls, or a compiler route to `call_ref` dispatch without signature checks.

### Gaps

- None of these measurements comes from text shaping. The combination is a reasoned proposal and needs a local benchmark in Chrome, Firefox and Safari, at 8, 16, 32 and 128 items.
