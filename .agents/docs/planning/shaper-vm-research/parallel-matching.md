---
type: Research Note
title: 'Matching many rules at once'
description: 'Regex, transducer, packet-classification and SIMD parsing methods judged for short runs of glyph classes.'
status: draft
---

# Parallel matching and rule-compilation techniques for rewriting short sequences of 16-bit symbols

Conventions used in these notes:

- **[M]** = measured by the source, with hardware/input given. **[C]** = claim, theory, or manual statement without a measurement. **[S]** = seen only in a search extract or abstract, full text not read.
- **HW flag**: `128-OK` = needs only 128-bit SIMD + byte shuffle + logic. `NEEDS-WIDE` = the published numbers depend on 256/512-bit vectors. `NEEDS-GATHER`, `NEEDS-PEXT/PDEP`. `SCALAR` = no SIMD needed.
- Almost every published number is for **long byte streams** (network traffic, books, JSON). None is for short runs of 16-bit symbols. Treat transfer as a hypothesis to benchmark.
- "Inferences" are the researcher's own reasoning, not sourced facts.

Target baseline, for reference: WebAssembly SIMD is an example of this exact profile. It has only 128-bit vectors, `i8x16.swizzle` gives 0 for any index outside 0–15, it has `bitmask` for 8/16/32/64-bit lanes, 16-bit lane compares, `bitselect`, no per-lane variable shift, and no gather — [WebAssembly SIMD proposal](https://raw.githubusercontent.com/WebAssembly/simd/main/proposals/simd/SIMD.md)

## 1. Multi-pattern and regex engines: how do they prefilter, and what does each cost?

### Takeaway

All fast engines do the same thing: run a cheap, over-approximate SIMD or bit-parallel scan that yields candidate positions plus an 8-way bucket mask, then verify exactly. The two that fit 128-bit hardware directly are Teddy (nibble shuffles) and Sheng (a ≤16-state DFA in one shuffle). They fail when fingerprints are common in the input, when there are too many patterns per bucket, or when the input is short.

### Cited Findings

**Teddy (shuffle-based multi-literal filter) — `128-OK`**

- Mechanism: each input byte is split into two nibbles, each nibble indexes a 16-byte table (byte shuffle), and the two results are ANDed. Each result byte is a bitmask of 8 buckets. Fingerprints of N bytes use N table pairs, with vectors shifted into alignment and ANDed. Candidates are then verified naively per bucket — [aho-corasick Teddy README](https://raw.githubusercontent.com/BurntSushi/aho-corasick/master/src/packed/teddy/README.md)
- Required operations: byte shuffle, 4-bit shift, AND, cross-vector byte align, movemask. The 16-bucket "Fat" variant needs AVX2 (`NEEDS-WIDE`) — [same README](https://raw.githubusercontent.com/BurntSushi/aho-corasick/master/src/packed/teddy/README.md)
- Limits in shipping code: fingerprint length is min(4, shortest pattern). More than 64 patterns means Teddy is not built by default, because verification dominates. On x86, a 1-byte fingerprint with more than 16 patterns is refused. There is a 128-bit NEON build, but no Fat variant on aarch64 — [builder.rs](https://raw.githubusercontent.com/BurntSushi/aho-corasick/master/src/packed/teddy/builder.rs)
- The design doc says it does best below roughly 100 patterns and needs a haystack of at least about 16–34 bytes; shorter haystacks use Rabin-Karp instead — [aho-corasick DESIGN.md](https://raw.githubusercontent.com/BurntSushi/aho-corasick/master/DESIGN.md)
- [M, informal] NEON port on an M2 Mac mini: a case-insensitive two-word search over a 5.5 GB subtitle file fell from about 8.2 s to about 1.1 s. The author calls these ad hoc timings [S] — [author's post, mirrored](https://feddit.nl/post/3486668)
- Hyperscan's own version is described as a shift-or over 2–8 four-bit regions of each string's suffix, used for fewer than 80 strings, on SSSE3 `PSHUFB` — [Hyperscan, NSDI'19 §5](https://www.usenix.org/system/files/nsdi19-wang-xiang.pdf)

**FDR (bucketed shift-or for large literal sets) — `128-OK` for the vector part, but one table load per input byte**

- Mechanism: patterns go into 8 buckets. Each (super-)character indexes a 128-bit mask in which byte k, bit b is 0 if bucket b has that character at position k. Eight masks are pre-shifted by 0–7 bytes and ORed, so 8 input bytes are handled per iteration without a serial dependency. Zero bits are candidates, then hash + exact compare — [NSDI'19 §4.1](https://www.usenix.org/system/files/nsdi19-wang-xiang.pdf)
- "Super characters" of 9–15 bits (the byte plus low bits of the next one) cut cross-pattern false positives such as `ad` matching {`ab`,`cd`}, at the price of bigger tables. Pattern length is capped at 8. Buckets are assigned by dynamic programming, keeping similar lengths together and short patterns apart (cost exponents α=1.05, β=3) — [NSDI'19 §4.1](https://www.usenix.org/system/files/nsdi19-wang-xiang.pdf)
- [M] Against Aho-Corasick: 3.2–8.2× faster on a real HTTP trace, 4.2–8.8× on random packets. Against DFC: 1.3–2.5× and 1.1–3.2×. One core of a Xeon Platinum 8180 at 2.5 GHz, rule sets of 1k–26k strings. The lead over DFC shrinks as the set grows, because of cache use — [NSDI'19 §6.3](https://www.usenix.org/system/files/nsdi19-wang-xiang.pdf)
- Follow-up: "Harry" (INFOCOM 2023) changes to a column-vector layout to raise vector utilisation. Reported about 2.09× FDR, implemented with AVX-512 (`NEEDS-WIDE`) [S] — [Harry PDF, search extract only; direct fetch returned 404](https://haoxufd.github.io/files/Harry.pdf). A 2024 journal paper on Teddy reports up to 43.07× Aho-Corasick and 2.17× FDR on small rule sets [S] — [abstract page](https://www.aminer.org/pub/65b0e830939a5f408263d216/accelerating-deep-packet-inspection-with-simd-based-multi-literal-matching-engine)

**Literal decomposition (the biggest single win in Hyperscan)**

- Regexes are split into strings and small automata using graph analysis (dominant path, dominant region, min-cut). An automaton runs only when its neighbouring string has matched. 87–94% of real rules were decomposable, and dominant-path analysis alone handled 97.2–99.2% of those (computed from Table 1 for the first figure) — [NSDI'19 §3, Table 1](https://www.usenix.org/system/files/nsdi19-wang-xiang.pdf)
- [M] Regex invocations fell from 156.3 M to 0.86 M (182×) for 2,500 ET-Open rules, and from 25.1 M to 0.036 M (698×) for 1,300 Talos rules, on a 1 GB HTTP trace. The baseline is a hand-chosen-keyword prefilter whose keywords include single characters — [NSDI'19 Tables 3–4](https://www.usenix.org/system/files/nsdi19-wang-xiang.pdf)
- [M] Total time for 1,300 Talos regexes on that trace: PCRE 6,942 s, PCRE2-JIT 394 s, RE2 one-at-a-time 1,777 s, RE2 all-at-once 29 s, Hyperscan one-at-a-time 173 s, Hyperscan all-at-once 2.15 s — [NSDI'19 Table 5](https://www.usenix.org/system/files/nsdi19-wang-xiang.pdf). Matching all rules together, not SIMD per rule, gives the largest factor (173 → 2.15 s).
- Failure case the authors report from their own v2.0: when prefilter strings are usually present, prefiltering costs more than running the automata over everything. They also had matches emerging in undefined order and duplicated, and replaced the design with one that orders matches — [NSDI'19 §7.1](https://www.usenix.org/system/files/nsdi19-wang-xiang.pdf)

**Glushkov NFA with shifts (LimEx) — `128-OK`**

- Mechanism: one bit per state, states numbered topologically so most transitions jump forward a small distance. Successors = OR over k of `(S & shiftmask[k]) << k` for k up to 7, plus explicit successor masks for "exceptional" states (back edges, long jumps), then AND with `reach[c]`. Cost per symbol is O(shift limit + active exceptional states). It uses 128-bit masks, extended to 512 bits with four variables; more than 512 states was extremely slow — [NSDI'19 §4.2, §7.1](https://www.usenix.org/system/files/nsdi19-wang-xiang.pdf)
- The AND with `reach[c]` is valid because in a Glushkov automaton all edges into a state carry the same symbol class — [NSDI'19 §4.2](https://www.usenix.org/system/files/nsdi19-wang-xiang.pdf)
- Futile runs are suppressed by lookaround checks: SIMD class tests on nearby input run before the automaton is started — [NSDI'19 §5](https://www.usenix.org/system/files/nsdi19-wang-xiang.pdf)

**Sheng (≤16-state DFA in a shuffle) — `128-OK`**

- `state = shuffle(transitions[c], state)`: the input symbol picks a 16-byte vector, and the state indexes into it. The load is off the critical path because the input is known ahead, leaving only the shuffle latency (1 cycle) — [branchfree.org](https://branchfree.org/2018/05/25/say-hello-to-my-little-friend-sheng-a-small-but-fast-deterministic-finite-automaton/)
- [M] 3.93 bytes/ns against 0.60 bytes/ns for an ordinary table DFA, Skylake at 4 GHz. This is the "silent" version that does not report match positions; reading the state out each step roughly halves speed — [branchfree.org](https://branchfree.org/2018/05/25/say-hello-to-my-little-friend-sheng-a-small-but-fast-deterministic-finite-automaton/)
- Table cost is 16 bytes per symbol class; limit is 16 states at 128 bits (64+ states needs AVX-512 VBMI, `NEEDS-WIDE`) — [branchfree.org](https://branchfree.org/2018/05/25/say-hello-to-my-little-friend-sheng-a-small-but-fast-deterministic-finite-automaton/)

**Shift-And / Shift-Or / BNDM — `SCALAR` or `128-OK`**

- BNDM simulates a suffix automaton with bit operations, so it can skip input. Reported 30–40% faster than BDM, up to 7× faster than Shift-Or, and from 20% slower to 3× faster than the best Boyer-Moore family. It extends to symbol classes and multiple patterns [S] — [Navarro & Raffinot, JEA 2000 abstract](https://users.dcc.uchile.cl/~gnavarro/abstracts/jea00.html), [CPM'98 abstract](https://users.dcc.uchile.cl/~gnavarro/abstracts/cpm98.html)
- Bit-parallel methods degrade as pattern length exceeds the machine word [S] — [Cantone, Faro, Giaquinta](https://www.dmi.unict.it/faro/papers/conference/faro25.pdf)

**RE2 / Rust regex-automata / aho-corasick — mostly `SCALAR`**

- Strategy order: if a literal search answers the query, never build an automaton; otherwise use prefix literals as a prefilter, then lazy DFA, then one-pass DFA / bounded backtracker / PikeVM for captures — [Regex engine internals as a library](https://burntsushi.net/regex-internals/)
- Prefilters are deliberately switched off when literals are too common (a literal set containing a bare space is treated as unusable). A prefilter that fires often adds latency even with zero false positives — [same](https://burntsushi.net/regex-internals/)
- Lazy DFA: states built on demand in a fixed-size cache that is wiped when full; if wiped too often the search gives up and another engine takes over. Average O(n), worst O(m·n) — [same](https://burntsushi.net/regex-internals/)
- [M] Size example, Unicode `\w`: NFA 17,668 bytes, dense DFA 159,296, sparse DFA 102,257. ASCII-only: 732 and 384 bytes — [same](https://burntsushi.net/regex-internals/)
- DFA blow-up is real: `[01]*1[01]{N}` has a linear NFA but about 2^N DFA states — [same](https://burntsushi.net/regex-internals/)
- Suffix/inner-literal tricks that scan backwards can go quadratic; the engine bounds the reverse scan at the previous match end and falls back — [same](https://burntsushi.net/regex-internals/)
- Aho-Corasick layouts: the default "contiguous NFA" keeps all states in one allocation, stores states near the root densely and the rest sparsely, and is said to use orders of magnitude less memory than a DFA at close to DFA speed [C] — [DESIGN.md](https://raw.githubusercontent.com/BurntSushi/aho-corasick/master/DESIGN.md)
- Leftmost-first and leftmost-longest priority are compiled **into the automaton** by dropping failure edges that would lose an earlier match, so the scan needs no priority logic — [DESIGN.md](https://raw.githubusercontent.com/BurntSushi/aho-corasick/master/DESIGN.md)

**Portability status**

- Vectorscan is the BSD fork of Hyperscan 5.4 and reports full NEON and VSX function, with SVE2 in progress and a SIMDe emulation backend. Its README gives no speed numbers. Intel Hyperscan after 5.4 is under a proprietary licence — [Vectorscan README](https://raw.githubusercontent.com/VectorCamp/vectorscan/develop/README.md)

### Inferences

- **Teddy on 16-bit symbols.** Split a 16-symbol block into a low-byte and a high-byte vector. Each position then needs 4 shuffles (4 nibbles) instead of 2, ANDed into one 8-bucket mask. A 2-symbol fingerprint costs about 8 shuffles + 11 logic/align ops per 16 symbols, with 128 bytes of tables. This is a paper estimate, not measured.
- **Better: map symbols to dense 8-bit classes first**, then all byte-oriented methods (Teddy, Sheng, LimEx) work unchanged. The mapping has no SIMD form without gather, so it is one scalar two-stage lookup per symbol, done once and reused by every rule group.
- **Buckets map naturally to rule groups.** An 8-bit bucket mask per position can answer "which of 8 ordered groups could start here", letting the interpreter skip whole groups when the ORed mask is zero.
- **Short input is the main threat.** Teddy's 16–34 byte minimum means a run under about 8–16 symbols gets no benefit unless runs are padded or batched together. Verification cost also dominates when most symbols are rule starters (connected scripts), which is the same failure Hyperscan v2.0 hit.
- **Sheng fits context checks** with ≤16 states over symbol classes: 16 bytes per class, one shuffle per symbol, and no branches.
- **LimEx fits "many short overlapping rules at once"**: 128 bits holds e.g. 32 four-symbol rules, one step per symbol, with only a shift, two ANDs and a table load when rules are linear chains.

### Gaps

- No published Teddy, FDR or Sheng result for a 16-bit alphabet was found.
- Harry and the 2024 Teddy paper could not be read in full (404); figures are from search extracts.
- FDR's absolute Gbps values are only in charts and were not transcribed; ratios are given instead.
- Bounded repeats: the NSDI paper text read here does not describe Hyperscan's bounded-repeat engines, so no sourced detail is given.

## 2. SIMD classification, parsing, and data-parallel state machines

### Takeaway

Nibble-pair classification labels 16 bytes in two shuffles with no branches, and "enumerative" FSMs turn state transitions into shuffles, which is associative and so parallelisable. Both work at 128 bits. Enumerative FSMs only pay off on one core when the machine (or its per-symbol range) is ≤16 states.

### Cited Findings

**simdjson nibble-table classification — `128-OK` (paper's numbers are AVX2)**

- Two table lookups (low nibble, high nibble) and an AND classify every byte into structural / whitespace / other. A set works directly only if it is a product of low-nibble and high-nibble sets; e.g. {0x21, 0x33} is not and must be split over separate bits — [Langdale & Lemire, arXiv 1902.08318 §3.1.2](https://arxiv.org/pdf/1902.08318)
- Results become 64-bit masks (one bit per byte), later phases are bit arithmetic, and set bits are turned into an index list for a second, scalar stage — [same, §3.1](https://arxiv.org/pdf/1902.08318)
- Quoted regions are found with a carry-less multiply as prefix-XOR — [same](https://arxiv.org/pdf/1902.08318). HW flag: needs CLMUL; not in the 128-bit profile above.
- [M] Over 2 GB/s on six files and 3 GB/s on one, Skylake 3.4 GHz, single core, 256-bit AVX2 (`NEEDS-WIDE` for this figure). 3.2–14.3 instructions per input byte depending on file — [same, §5, Table 8](https://arxiv.org/pdf/1902.08318)

**Table-driven shuffles for variable-length rewriting (simdutf) — `128-OK`**

- UTF-8→UTF-16: a 12-bit mask of character ends indexes a 1,024-entry table giving bytes consumed and a shuffle-mask number, then one shuffle moves all bytes into place. Total tables about 11 KiB, against 105 KiB (Inoue et al.) and 2 MiB (utf8lut) for earlier designs — [Lemire & Muła, arXiv 2109.10433](https://arxiv.org/pdf/2109.10433)
- [M] **128-bit result, Apple M1 at 3.2 GHz**, UTF-8→UTF-16 with validation, gigacharacters/s: Arabic 1.1, Chinese 1.2, Hindi 0.70, Emoji 0.48, Latin 21 — against ICU at 0.39, 0.43, 0.33, 0.19, 0.43 — [same, Table 6b](https://arxiv.org/pdf/2109.10433)
- [M] UTF-16→UTF-8 on the same M1: Arabic 6.6, Chinese 3.3, Hindi 3.3, Emoji 0.59 (no fast path outside the BMP), against ICU at 0.43, 0.33, 0.24, 0.30. Uses two tables of 256 × 17 bytes (8.5 KiB). The M1 often beat an AVX2 AMD Rome machine at 3.39 GHz here — [same, Table 9](https://arxiv.org/pdf/2109.10433)
- Failure case: speed collapses on inputs that leave the fast path (Emoji) and large tables hurt instructions per cycle — [same, §6](https://arxiv.org/pdf/2109.10433)

**Data-parallel FSMs (Mytkowicz, Musuvathi, Schulte, ASPLOS 2014) — `128-OK`**

- Mechanism: a symbol is a function from state to state, so it is a vector; composing functions is a shuffle, and composition is associative. Run all start states at once, then pick the right one — [ASPLOS'14 PDF](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/asplos302-mytkowicz.pdf)
- "Gather" in this paper is emulated with 16-byte shuffles and blends: m start states over n total states cost about m·n/16 shuffles. The code used 128-bit registers only, because AVX lacked a byte shuffle then — [same, §4.2–4.3](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/asplos302-mytkowicz.pdf)
- Convergence: across 2,711 Snort regex FSMs (1–4,020 states, median 25), on worst-case inputs around 90% collapse to ≤16 distinct active states within 10 steps and 95% within 200, but fewer than 70% ever reach ≤4 — [same, §5.2](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/asplos302-mytkowicz.pdf).
- Range coalescing: rename states per symbol so each symbol's table covers only the states it can reach. 78% of the regex FSMs had a maximum range ≤16. For Huffman trees of up to about 300 states, all had range ≤16 — [same, §5.3, §6](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/asplos302-mytkowicz.pdf)
- [M] Single core, Xeon X5650 at 2.67 GHz: up to 3× (regex, ≤16 states, convergence), 2.2× (range coalescing), 2× for Huffman over a tuned 300 MB/s baseline, 2.3× for a 27-state HTML tokenizer. Multi-core scaling is near linear to 8 cores, 21× at best — [same, §6](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/asplos302-mytkowicz.pdf)
- Failure cases: permutation-like FSMs never converge; range tables can be big (256 tables × 4 KiB = 1 MiB for Huffman, which overflowed L1); merging all regexes into one FSM may not work at all — [same, §6](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/asplos302-mytkowicz.pdf)
- Output-producing machines need a second pass, or precomputed output strings per transition — [same, §6.2–6.3](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/asplos302-mytkowicz.pdf)
- Follow-up, Jiang & Agrawal (PPoPP 2017): speculate over a few likely states instead of one or all. Up to 2.5× with SIMD on one core and 95× with SIMD on 60 Xeon Phi cores [S] (`NEEDS-WIDE`, `NEEDS-GATHER` likely, not confirmed) — [abstract](https://augusta.elsevierpure.com/en/publications/combining-simd-and-manymulti-core-parallelism-for-finite-state-ma-3/)

### Inferences

- **Splitting one short run into chunks is pointless.** Enumeration pays through long inputs and many cores. The useful part for short symbol runs is the _representation_: a ≤16-state machine as one 16-byte vector per symbol class.
- **The associative form has one real use here**: precomputing the combined transition vector of a frequent symbol pair.
- **simdjson's two-stage shape transfers well**: stage 1 makes bitmasks over the whole run (which positions could start any rule, which are marks, which are skippable), stage 2 walks only set bits. Bitmasks also make skip-over-ignored-symbols a bit-scan instead of a loop.
- **simdutf's shuffle-from-table idea suits compaction after rewriting.** Deleting merged symbols from a block of eight 16-bit lanes needs a 256-entry × 16-byte table (4 KiB), or an 8-entry-per-half scheme that is smaller. This replaces the PEXT/VCOMPRESS approach used on wider hardware.
- **Any set of 16-bit ids that is not a nibble product** needs either class remapping or multiple bucket bits. After remapping you can choose class numbers so that the common sets _are_ nibble products, which removes the main weakness of nibble classification.

### Gaps

- No NEON-only throughput for simdjson was extracted.
- No published data-parallel FSM work on inputs as short as tens of symbols was found.

## 3. Finite-state transducers: when can ordered rewrite rules be merged into one pass?

### Takeaway

An ordered cascade of context-dependent rules can always be merged into one transducer if no rule rewrites its own output without bound. It can be merged into one _deterministic left-to-right_ pass if each rule looks at only a bounded window. Merging is a speed win and usually a size loss, and the practical fixes are factoring (two passes in opposite directions, runtime flags, failure edges, lazy composition) rather than full expansion.

### Cited Findings

**The theory of merging**

- Kaplan & Kay (1994): an ordered set of context-sensitive rewriting rules defines a regular relation, so a single transducer can simulate the whole ordered set — [Computational Linguistics 20(3)](https://aclanthology.org/J94-3001.pdf). The condition is that a rule may not apply more than a finite number of times to its own output — [restated in Mohri & Sproat 1996](https://aclanthology.org/P96-1031.pdf)
- They also define **batch rules**: a set of rules tried together at each position, not feeding each other. Turkish vowel harmony is their example where _no_ ordering of separate passes works but one batched pass does — [J94-3001 §§4–5.5](https://aclanthology.org/J94-3001.pdf)
- Roche & Schabes (1995) prove the sharper result: a sequence of subsequential functions with **bounded domains**, each applied left to right at every site, composes to a function that is itself subsequential — i.e. one deterministic pass — [J95-2004 §10](https://aclanthology.org/J95-2004.pdf)
- Counter-example: `a+ b → x` under left-to-right longest match is unambiguous but cannot be made sequential, because output must be delayed without limit until the `b` is seen — [Karttunen 1996](https://arxiv.org/pdf/cmp-lg/9606029)
- Elgot & Mezei (as cited by Mohri): every rational function is a left-to-right sequential pass followed by a right-to-left one, using an enlarged intermediate alphabet to carry pending ambiguity — [Mohri 1997](https://cs.nyu.edu/~mohri/pub/cl1.pdf). This is the bimachine idea.
- Turning a functional transducer into a bimachine can cost 2^Θ(n) states in the worst case [S] — [arXiv 1804.10146](https://arxiv.org/pdf/1804.10146)
- p-subsequential transducers allow up to p alternative final outputs, and are closed under composition and union — [Mohri 1997](https://cs.nyu.edu/~mohri/pub/cl1.pdf)

**Replace operators**

- Parallel replacement `{a→b, b→c}` applies all rules to the same input so none sees another's output; it is Kaplan & Kay's batch mode with multiple contexts — [Kempe & Karttunen 1996](https://arxiv.org/pdf/cmp-lg/9607007)
- Directed replacement `@->` (leftmost, longest) forces a unique factorisation of the input. It is built by composing initial-match, left-to-right, longest-match and replacement stages in advance, so runtime is one step — [Karttunen 1996](https://arxiv.org/pdf/cmp-lg/9606029)
- Intermediate size, not final size, is the practical barrier. The auxiliary markers made large cases hard or impossible to compute, though simple phonological rules were fine — [Karttunen 1996 §2](https://arxiv.org/pdf/cmp-lg/9606029)
- A 2026 compiler (PyFoma) uses a simpler method: generate all candidates, then discard those beaten by a better one. It matched foma's output on 31 grammars (427 rules) and 2,217 cases. It reports no size figures — [arXiv 2606.10059](https://arxiv.org/html/2606.10059)

**Measured sizes**

| Rule set                                                       | Result                                                                                                             | Cost                                             | Source                                                                     |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------ | -------------------------------------------------------------------------- |
| 12 German pronunciation rules, 194-symbol alphabet             | 394 states, 47,491 arcs                                                                                            | 47 s compile, 100 MHz SGI Indigo                 | [Mohri & Sproat 1996, Table 1](https://aclanthology.org/P96-1031.pdf)      |
| 25 German pronunciation rules, same alphabet                   | 1,927 states, 213,408 arcs                                                                                         | 240 s                                            | [same](https://aclanthology.org/P96-1031.pdf)                              |
| about 200–300 contextual tag rules (280 from the Brown corpus) | subsequential transducer 440 KB                                                                                    | 125,100 words/s for the contextual step on HP720 | [Roche & Schabes 1995, Figs. 11–12](https://aclanthology.org/J95-2004.pdf) |
| 40 ranked tagging rules                                        | bimachine built in 6.48 s vs 115.29 s for the FST route; about 30% less RAM; 25% more states, 35% more transitions | Pentium 4 1.7 GHz                                | [Skut et al. 2004](https://ar5iv.labs.arxiv.org/html/cs/0407046)           |
| French morphological dictionary, 21.2 MB text                  | 1.3 MB p-subsequential transducer                                                                                  | "a few minutes"                                  | [Mohri 1997](https://cs.nyu.edu/~mohri/pub/cl1.pdf)                        |

- [M] End to end, the merged finite-state tagger ran at 10,800 words/s against 500 for the same rules applied one after another (HP720). It used 815 KB against 379 KB. So: about 22× faster, about 2.2× bigger — [Roche & Schabes 1995, Fig. 11](https://aclanthology.org/J95-2004.pdf)
- Compile-time blow-up: determinising right-context machines with the older method grew exponentially with context length (alphabet 194, contexts 0–10). Mohri & Sproat avoid it by placing markers only where needed and determinising three smaller automata — [Mohri & Sproat 1996 §5](https://aclanthology.org/P96-1031.pdf)
- Skut et al. skip composition altogether. Two plain automata record which context patterns match at each point, and an output function picks the lowest-numbered matching rule — [Skut et al. 2004](https://ar5iv.labs.arxiv.org/html/cs/0407046)

**How toolkits keep machines small**

- OpenFst: `ConstFst`/`CompactFst` are immutable packed layouts with per-type "compactors". Composition can be **delayed**, expanding only visited states, with a cache garbage-collected at 1 MiB by default (the state table is never collected). φ (failure, consumes nothing) and ρ (everything else, consumes one) labels replace many explicit arcs. Lookahead matchers avoid dead paths — [OpenFst Advanced Usage](https://www.openfst.org/twiki/bin/view/FST/FstAdvancedUsage)
- Failure functions let the needed determinisations be done independently of alphabet size — [Mohri & Sproat 1996 §6](https://aclanthology.org/P96-1031.pdf)
- Flag diacritics keep long-distance dependencies as runtime variables instead of duplicated subgraphs. Automatic insertion ("hyper-minimisation") shrank a transducer to 10.1% of its size for a 9.5% lookup slowdown; the biggest gain was on Greenlandic [S] — [Drobac et al., LREC 2014](https://aclanthology.org/L14-1609/)
- HFST optimised-lookup packs sparse state rows into each other's gaps (Liang-style, i.e. row displacement): 119,000–408,000 words/s on running text [S] — [Silfverberg & Lindén 2009, abstract](https://openpolar.no/Record/ftciteseerx:oai:CiteSeerX.psu:10.1.1.541.1753)
- Roche & Schabes' 440 KB table is also stored with a sparse-row method (Tarjan & Yao) — [J95-2004 §11](https://aclanthology.org/J95-2004.pdf)

### Inferences

- **Merge test for two adjacent rule groups A then B:**
  1. If no output symbol of A appears in any input or context of B, and no output of B's sites overlaps A's, they are independent: run them as one batched pass.
  2. If A feeds B but both windows are bounded, compose them offline: replace each B rule by versions that match A's _input_ where A would have fired. This is Roche & Schabes' case.
  3. If either has unbounded context (skipping any number of ignorable marks counts), one left-to-right pass is not guaranteed. Use a two-direction bimachine or keep the passes separate.
- **Do not aim for one fully merged machine.** 25 rules over 194 symbols gave about 111 arcs per state (213,408/1,927). With thousands of 16-bit symbols, unclassed tables would explode. Class compression plus ρ/φ default edges is mandatory.
- **User-switchable rule groups multiply merged machines** (each on/off combination is a different cascade). Lazy composition with a small cache, or runtime flags as a predicate mask, avoids that.
- **The bimachine shape is attractive for a VM**: a right-to-left pass writes one small "right-context class" per position, then the left-to-right pass decides with no lookahead or backtracking. Cost is one extra byte per symbol and two linear passes.
- **Skut's ranked rules are the closest published analogue** to "first matching rule in the list wins". The method records the set of matching rules as a state and precomputes the winner.

### Gaps

- No published size result was found for cascades of hundreds to thousands of _rewrite_ rules over a 16-bit alphabet.
- foma's internal memory layout was not sourced. HFST and flag-diacritic numbers are from abstracts only.
- The question "how often are adjacent rule groups independent in practice?" needs measurement on real rule data.

## 4. Packet classification and decision tables: what transfers to overlapping rules plus context?

### Takeaway

Bit-vector classification is the best fit: look up each position once, get a bitmap of rules that accept that symbol there, AND the bitmaps, take the lowest set bit as the priority winner. It uses exactly AND + find-first-set, both available at 128 bits. Decision trees fit poorly because overlapping wildcard rules get copied; tuple space search is a good fallback when rules come in few shapes.

### Cited Findings

**Lucent bit vector (BV) — `128-OK`**

- For each field, find the bitmap of rules matching that field, then intersect the bitmaps; the first set bit is the highest-priority rule. It is linear in the number of rules but reads many at once (up to 128 bits per access in software, per the 2001 paper), and scales to roughly 10,000 rules — [Baboescu & Varghese, SIGCOMM'01 §2](https://cseweb.ucsd.edu/~varghese/PAPERS/sigcom01.pdf)

**Aggregated bit vector (ABV) — `SCALAR`/`128-OK`**

- Adds a summary bitmap (one bit per 32 rule bits) that is ANDed first, so only promising words are read. Rules are re-sorted so matches cluster — [same](https://cseweb.ucsd.edu/~varghese/PAPERS/sigcom01.pdf)
- [M, simulated memory accesses, 32-bit words] 21,226 synthetic five-field rules: BV 3,320 accesses, ABV 140. 20,000 random two-field rules, half wildcards: BV 1,250, two-level ABV 20 — [same, §6–7](https://cseweb.ucsd.edu/~varghese/PAPERS/sigcom01.pdf)
- Extra memory under 3% at aggregate sizes above 32 — [same](https://cseweb.ucsd.edu/~varghese/PAPERS/sigcom01.pdf)
- Failure case: "false matches", where summaries intersect but the rules do not. With 20% full wildcards in a field and no re-sorting, ABV became slightly _worse_ than BV; sorting restored a tenfold lead — [same, §7](https://cseweb.ucsd.edu/~varghese/PAPERS/sigcom01.pdf)
- Enabling observation: even with 100,000 rules, a packet usually matches only a few (about 10) — [same](https://cseweb.ucsd.edu/~varghese/PAPERS/sigcom01.pdf)

**eBPF: bpf-iptables (linear bit-vector search in generated code)**

- One small program per field, each doing a map lookup and an AND into a running bitmap, with early exit if it becomes zero. Only fields actually used by the rule set are compiled in. Runs of same-shaped rules are pulled out into a hash lookup placed first ("HORUS") — [Miano et al.](https://mbertrone.github.io/documents/21-Securing_Linux_with_a_Faster_and_Scalable_Iptables.pdf)
- [M] About 2× iptables and almost 5× nftables at just 50 rules, single core, Xeon Gold 5120 at 2.2 GHz, 64-byte UDP. The gap over iptables widens with more rules, but its own speed also falls because the whole bitmap must be scanned — [same, §6](https://mbertrone.github.io/documents/21-Securing_Linux_with_a_Faster_and_Scalable_Iptables.pdf)
- Failure case: any rule change means recomputing the bitmaps — [same, §4.4.3](https://mbertrone.github.io/documents/21-Securing_Linux_with_a_Faster_and_Scalable_Iptables.pdf)

**Tuple space search and Open vSwitch — `SCALAR`**

- Group rules by _shape_ (which fields they test), one hash table per shape. Constant-time updates and memory linear in rules, but every shape must be probed — [Pfaff et al., NSDI'15 §3.2](https://www.usenix.org/system/files/conference/nsdi15/nsdi15-paper-pfaff.pdf)
- Priority sorting: store the best priority in each table and stop once a match beats all remaining tables. A production table had 29 shapes, 26 of them holding a single priority — [same, §5.2](https://www.usenix.org/system/files/conference/nsdi15/nsdi15-paper-pfaff.pdf)
- Staged lookup: hash fields in stages from least to most variable, and stop at the first miss. This was slightly _faster_ as well as producing better cache entries — [same, §5.3](https://www.usenix.org/system/files/conference/nsdi15/nsdi15-paper-pfaff.pdf)
- [M] About 6.8 M hash lookups/s on one core (half a million random entries), i.e. 680,000 classifications/s at 10 tuples. Testbed 2.0 GHz Xeon — [same, §7.2](https://www.usenix.org/system/files/conference/nsdi15/nsdi15-paper-pfaff.pdf)
- Megaflow cache: remember the result together with a mask of _which bits were examined_, so one entry covers all inputs that agree on those bits. Entries are disjoint, so lookup can stop at the first hit. [M] All optimisations together raised transactions from 37k to 117k/s and cut kernel entries from 1,051,884 to 15 — [same, §4, Table 1](https://www.usenix.org/system/files/conference/nsdi15/nsdi15-paper-pfaff.pdf)
- [M] Adding an exact-match cache in front: 92k → 120k transactions/s, with average tuples probed falling from 3.21 to 1.68 — [same, Table 2](https://www.usenix.org/system/files/conference/nsdi15/nsdi15-paper-pfaff.pdf)

**Decision trees (HiCuts, HyperCuts, EffiCuts) — `SCALAR`**

- They cut the rule space into boxes. Overlapping large and small rules force fine cuts that copy the large rules. In 100,000-rule sets HyperCuts copies rules 2,000–10,000× on average — [EffiCuts, SIGCOMM'10](https://www.cs.uic.edu/~balajee//papers/efficuts.pdf)
- EffiCuts puts rules that are "large" in the same fields in separate trees, cutting replication below 9× worst case — [same](https://www.cs.uic.edu/~balajee//papers/efficuts.pdf)
- [M, simulated, 45 nm model] 100K rules, HyperCuts → EffiCuts: ACL 1,084 MB / 37 accesses → 5.3 MB / 83; firewall 2,433 MB / 48 → 3.7 MB / 53; IP-chain 575 MB / 24 → 5.5 MB / 17 — [same, Table 3](https://www.cs.uic.edu/~balajee//papers/efficuts.pdf). The abstract's headline is **57×** less memory at similar throughput. Table 2 gives a mean reduction of 57.4×. Some search extracts render this as "5–7×", which is wrong.

**P4 compilers**

- Compile to a table dependency graph: nodes are match-action tables, edges are dependencies. A _match_ dependency (an earlier table writes a field a later one reads) forces separate stages; an _action_ dependency means both write the same field and the later one wins [S for the definitions] — [Robin & Khan, arXiv 2208.12892](https://arxiv.org/pdf/2208.12892); original compiler: [Jose et al., NSDI'15](https://usenix.org/conference/nsdi15/technical-sessions/presentation/jose)

**Recent work**

- NuevoMatch (learned models) reports 1.6–2.6× throughput over baselines at 500K rules, but the same or lower at 1K–10K rules [S] — [arXiv 2002.07584](https://arxiv.org/pdf/2002.07584). Not relevant at small scale.

### Inferences

- **Direct mapping:** "field" = position relative to the cursor (−2, −1, 0, +1, +2). "Rule" = one entry in an ordered list. Per position, store class → 128-bit rule bitmap. Matching costs one load per position, k−1 ANDs and one find-first-set, evaluates 128 rules at once, and _preserves list order_. The bitmaps cost 16 bytes per class per position for each block of 128 rules.
- **This is FDR/LimEx in another guise.** All three are bitmaps indexed by symbol, combined with AND/OR. One opcode, "AND the class bitmap at offset i into the accumulator; exit if zero", could serve all of them.
- **Fields that a rule ignores set its bit in every class at that position**, so mixed rule lengths work without extra logic. This also drives ABV's false-match problem: many wildcard positions make early exit rarer. Test the cursor position and the most selective neighbour first.
- **Tuple space by shape** suits large fixed-length lists such as pair tables: one hash per (length, mask), longest first.
- **Megaflow-style caching suits repeated text**: cache the result for a word plus the record of how far outside it the matcher looked. If it never looked beyond the word, the entry is reusable anywhere.
- **P4's dependency graph is a ready recipe for opcode scheduling.** Compute, per rule group, the sets of symbols read and written; groups without match dependencies can be tested in one parallel op.
- **Avoid decision trees** over symbol ranges here: overlapping class-based rules are the case that made them blow up.

### Gaps

- No published SIMD bit-vector classifier with 128-bit-only results was found.
- bpf-iptables absolute Mpps values are in charts only.
- Jose et al.'s own dependency definitions were not read directly.

## 5. Compact table encodings

### Takeaway

Class compression comes first, since it shrinks every other table and costs one lookup. Then default/failure edges, then row displacement for what is still sparse. Minimal perfect hashing is excellent for large static key sets but only fills in where a small, dense trie cannot.

### Cited Findings

**Alphabet / class compression**

- flex: equivalence classes typically cut tables 2–5× for one array lookup per character. Meta-classes help further with compressed tables but add one or two tests and a lookup per character. Aligned tables can be 4× larger. The manual ranks `-Cem` slowest and smallest, `-Cfa`/`-CFa` fastest and largest [C] — [flex manual](https://www.cs.virginia.edu/~cr4bd/flex-manual/Options-for-Scanner-Speed-and-Size.html)
- aho-corasick: an ASCII-letter pattern set needs 53 classes instead of 256. State ids are stored pre-multiplied by the row width to save a multiply per step, at the cost of using up id space sooner — [DESIGN.md](https://raw.githubusercontent.com/BurntSushi/aho-corasick/master/DESIGN.md)

**Default transitions and templates**

- flex builds artificial "template" states holding only the shared transitions and chains similar states to them through a default array. Other states are compared with the 50 most recently used ones to find a close parent — [Paxson, comp.compilers 1994](https://compilers.iecc.com/comparch/article/94-10-091)

**Row displacement / comb vectors**

- Mechanism: slide sparse rows over one another in a single array so that real entries never collide; a parallel check array (or caller knowledge) detects holes. Placing dense rows first is reported to compress better. If the caller only asks for entries known to be real, the check array can go — [Menhir RowDisplacement.ml](https://sources.debian.org/src/menhir/20220210+ds-2/lib/RowDisplacement.ml)
- Dencker, Dürre & Heuft (TOPLAS 1984) compared methods on 11 LALR(1) grammars: graph colouring compressed best on average but was slower to access and to build; row displacement was faster [S, secondary summary] — [summary page](https://www.bohrium.com/paper-details/optimization-of-parser-tables-for-portable-compilers/812454763965710336-2699)
- Used in practice for transducers (HFST, Roche & Schabes; see section 3).

**Multi-stage tables / tries**

- ICU's code-point trie: "fast" type uses two stages for the whole 16-bit range (10:6 bits) and is about 14% smaller than its predecessor; "small" type uses two stages only below U+1000 and four stages above, about 34% smaller, but slower outside that range. Overlapping identical block tails saves more space — [ICU design doc](https://icu.unicode.org/design/struct/utrie)
- [M] Replacing binary search with a trie in Rust's Unicode tables: 29,288 → 30,451 bytes for about 10× faster lookups in its benchmark [S] — [rust-lang/rust PR 33098](https://github.com/rust-lang/rust/pull/33098)

**Minimal perfect hashing — `SCALAR`**

- [M] i7-10750H pinned at 2.6 GHz, 3×10⁸ string keys: PtrHash 2.99 bits/key at 33 ns (fast) or 2.40 bits/key at 37 ns; PTHash 3.19 bits at 77 ns; PHOBIC 2.44 bits at 108 ns; SIMDRecSplit 1.81–2.96 bits at 258–310 ns; Consensus-RecSplit 1.49–1.58 bits at 528–565 ns — [PtrHash, arXiv 2502.15539 Table 2](https://arxiv.org/html/2502.15539v2)
- Integer keys, 10⁹ of them: about 12 ns in a loop, about 8 ns streaming with prefetch. A sub-structure of the default configuration uses PDEP (`NEEDS-PDEP`); the fast configuration uses a plain vector — [same](https://arxiv.org/html/2502.15539v2)
- The smallest known constructions come within 0.1% of the log₂e (about 1.44) bits/key floor [S] — [survey, arXiv 2506.06536](https://arxiv.org/pdf/2506.06536v3)

### Inferences

- **Order of work:** (1) one global symbol → class map per rule set as a two-stage table with byte output; (2) per-group remaps only if a group needs more than 256 classes; (3) default/ρ edges; (4) row displacement of the residual sparse rows.
- **Class numbers can be chosen, not just assigned.** Numbering them so that frequent sets are nibble products or contiguous ranges turns set tests into one shuffle pair or one subtract-and-compare.
- **An MPH does not store the keys**, so a match still needs a key compare. For a few hundred pairs, the 2–3 bits/key saving is trivial next to the stored key and value. The published timings are dominated by cache misses at 10⁸+ keys and say nothing about tables that fit in L1.
- **Row displacement suits pair tables** (left class × right class) and state × class tables. The check array doubles as the "no entry" test and costs one compare.

### Gaps

- Dencker et al. was not read in full; no exact percentages available.
- No comparison of these encodings on small tables (under about 10 KB) was found.

## 6. Synthesis: suitability for short 16-bit rewriting on 128-bit SIMD

### Takeaway

The most promising stack is: class-map once → bitmask prefilter over the whole run → bit-vector rule matching at surviving positions → offline merging of independent or bounded-window rule groups. Every step needs only 128-bit logic, a byte shuffle and scalar loads. None of this has been measured on this workload.

### Cited Findings

- The table summarises findings cited in sections 1–5; the fit column is inference.

| Technique                | Core op                 | Works at 128-bit, no gather? | Best published evidence                                                                                                                     | Fit (inference)                                 |
| ------------------------ | ----------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Teddy                    | nibble shuffle + AND    | Yes                          | [≤64 patterns](https://raw.githubusercontent.com/BurntSushi/aho-corasick/master/src/packed/teddy/builder.rs)                                | Good, on 8-bit classes; poor on very short runs |
| Fat Teddy / Harry        | same, wider             | No (AVX2 / AVX-512)          | [2.09× FDR](https://haoxufd.github.io/files/Harry.pdf)                                                                                      | Skip                                            |
| FDR                      | table load + shift + OR | Yes                          | [3.2–8.2× AC](https://www.usenix.org/system/files/nsdi19-wang-xiang.pdf)                                                                    | Overkill below about 100 patterns               |
| LimEx NFA                | shift-k + AND           | Yes                          | [≤512 states](https://www.usenix.org/system/files/nsdi19-wang-xiang.pdf)                                                                    | Good for many short overlapping rules           |
| Sheng                    | shuffle as transition   | Yes, ≤16 states              | [3.93 vs 0.60 B/ns](https://branchfree.org/2018/05/25/say-hello-to-my-little-friend-sheng-a-small-but-fast-deterministic-finite-automaton/) | Good for context machines                       |
| Enumerative FSM          | shuffle composition     | Yes                          | [up to 3× one core](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/asplos302-mytkowicz.pdf)                            | Poor: inputs too short                          |
| Nibble classification    | 2 shuffles + AND        | Yes                          | [2–3 GB/s, but AVX2](https://arxiv.org/pdf/1902.08318)                                                                                      | Good for symbol-kind masks                      |
| Shuffle-table compaction | table-indexed shuffle   | Yes                          | [1.1–1.2 Gchar/s on M1](https://arxiv.org/pdf/2109.10433)                                                                                   | Good for deleting merged symbols                |
| Bit-vector (BV)          | AND + find-first-set    | Yes                          | [2× iptables at 50 rules](https://mbertrone.github.io/documents/21-Securing_Linux_with_a_Faster_and_Scalable_Iptables.pdf)                  | **Best fit**: keeps rule order                  |
| ABV                      | two-level AND           | Yes                          | [3,320 → 140 accesses](https://cseweb.ucsd.edu/~varghese/PAPERS/sigcom01.pdf)                                                               | Only above several hundred rules                |
| Tuple space              | hash per shape          | Scalar                       | [6.8 M lookups/s](https://www.usenix.org/system/files/conference/nsdi15/nsdi15-paper-pfaff.pdf)                                             | Good for big same-shape lists                   |
| Decision trees           | branches                | Scalar                       | [up to 10,000× replication](https://www.cs.uic.edu/~balajee//papers/efficuts.pdf)                                                           | Poor                                            |
| Merged transducer        | one table step          | Scalar                       | [22× faster, 2.2× bigger](https://aclanthology.org/J95-2004.pdf)                                                                            | Good for bounded, always-on groups              |
| Bimachine                | two scans               | Scalar                       | [18× faster compile](https://ar5iv.labs.arxiv.org/html/cs/0407046)                                                                          | Good where right context is long                |

### Inferences

- **Candidate parallel opcodes:** `CLASSMAP run`; `MASK set` (nibble classify to bitmask); `SKIPGROUPS` (8-bucket Teddy mask); `ANDPOS offset` (AND a 128-bit rule bitmap, exit on zero); `FIRSTRULE` (find-first-set to rule id); `COMPACT` (table-driven shuffle).
- **Where the big factors come from in every field surveyed:** not running work at all (Hyperscan 182–698× fewer automaton runs; Open vSwitch 1.05 M → 15 entries). Vector width gives 2–6×. Design the skip test first.
- **Correctness risk:** rewriting changes the stream, so any bitmask computed up front goes stale. Hyperscan-style prefilters never face this. After a rewrite, either patch class and mask bits near the edit, or prove at compile time that a group's outputs are not in later groups' trigger sets.
- **Benchmarks to run before committing:** (a) candidate rate of a Teddy/bitmap prefilter on real runs, by script; (b) run-length distribution, to see whether 16-symbol blocks ever fill; (c) share of adjacent rule groups with no read/write dependency; (d) bitmap size per rule set after class compression.

### Gaps

- No source evaluates any of these on short 16-bit symbol runs with in-place rewriting. This is the central unknown.
