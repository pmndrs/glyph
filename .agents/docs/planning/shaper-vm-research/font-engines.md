---
type: Research Note
title: 'Font engines and font bytecode'
description: 'How shipping shapers and font VMs run, cache and compile large layout tables, and what blocks merging lookups.'
status: draft
---

# Font engines: how shapers and font VMs execute large tables

Scope and conventions. Read on 2026-12-22. HarfBuzz source was read at `main` = `8b91135d` (2026-12-21), after release 15.2.0 (2026-11-20). HarfRust was read up to 0.16.2 (2026-11-27).
Labels: **[measured]** = a number published by the authors of the change, on their own machine and corpus, not reproduced by us. **[claim]** = stated without data. **[source]** = read directly in code or a specification. Anything under "Inferences" is ours.
Benchmark words: "Roboto" = English, "Amiri" = Naskh Arabic, "Nastaliq" = Noto Nastaliq Urdu, "Gulzar" = heavy Nastaliq, "Duployan" = shorthand with extreme mark/context work.

## 1. How do HarfBuzz and its Rust ports speed up GSUB/GPOS?

### Takeaway

Almost every durable gain came from _not running work_: rejecting whole lookups, then glyphs, then subtables, then rule sets, with tiny set summaries. In September 2026 an experimental HarfRust branch did a true ahead-of-time-style partial evaluation of lookups and took 34% off shaping time over HarfRust's interpreter; its best ideas were then ported piecemeal into both engines and the branch was closed. Naive SIMD made HarfBuzz slower on every published attempt.

### Cited Findings

**The baseline loop and its limits**

- The model is: for each lookup, for each glyph, for each subtable, try to apply and stop at the first subtable that matches. One Gulzar lookup has about 3,800 subtables, because contextual format 3 holds one rule per subtable; lookups themselves number only "a few to a couple dozen" — [HarfBuzz Study: OpenType Layout lookup caches, 2025-08-06](https://docs.google.com/document/d/1hRd5oYQJLrt0JuwWhEJWi7wh_9rbaIJkX6IR9DW7rZQ/preview)
- Three workloads stress different parts: Latin (ligature and kerning lookups), cursive Arabic (contextual lookups), Indic (custom shaper code more than table rules) — [same study](https://docs.google.com/document/d/1hRd5oYQJLrt0JuwWhEJWi7wh_9rbaIJkX6IR9DW7rZQ/preview)
- HarfBuzz imposes memory rules on itself: 40 bytes per glyph in the buffer (20 info + 20 position) and nothing else that scales with text; no allocation linear in the font's glyph count; dozens of bytes per subtable and about 1,024 bytes per lookup — [same study](https://docs.google.com/document/d/1hRd5oYQJLrt0JuwWhEJWi7wh_9rbaIJkX6IR9DW7rZQ/preview)

**Set digests (approximate sets)**

- A digest is three 64-bit masks (24 bytes). Each mask takes 6 bits of the glyph ID at shifts 4, 0 and 6. Membership is a few bit operations; two digests can be intersected. False positives only. "No science in these. Intuition and testing only." **[source]** — [hb-set-digest.hh](https://github.com/harfbuzz/harfbuzz/blob/main/src/hb-set-digest.hh)
- Used at three levels: buffer digest against lookup digest (skip the lookup), glyph against lookup digest, glyph against subtable digest **[source]** — [hb-set-digest.hh](https://github.com/harfbuzz/harfbuzz/blob/main/src/hb-set-digest.hh)
- Gains **[measured]**: Amiri "over 3x faster" in 0.9.16 (2013); another 45% on Amiri from a digest revision — [NEWS](https://github.com/harfbuzz/harfbuzz/blob/main/NEWS), [commit 0d5798a137, 2013-04-17](https://github.com/harfbuzz/harfbuzz/commit/0d5798a137)
- Skipping a lookup when its digest misses the buffer: up to 10% on some fonts, 6.0.0 (2022) **[measured]** — [NEWS](https://github.com/harfbuzz/harfbuzz/blob/main/NEWS)
- Weakness: Latin ligature and kerning coverages flood the digest, so it admits every glyph — [lookup caches study](https://docs.google.com/document/d/1hRd5oYQJLrt0JuwWhEJWi7wh_9rbaIJkX6IR9DW7rZQ/preview)

**Second-glyph digest (2026; the largest single recent win)**

- Each lookup also stores a digest of glyphs that can fill the _second_ constrained position: possible bases for mark lookups, the next input for pair, context and ligature lookups. The lookup is skipped if either digest misses the buffer. Overall time -9.23% (geomean), best cases 20-30%, a few Arabic cases up to 2.6% worse **[measured]** — [HarfBuzz PR #6232, 2026-09-04](https://github.com/harfbuzz/harfbuzz/pull/6232)
- Why it works: English enters `ccmp` and `liga` at about three quarters of positions and ligates none, because the required combining mark is absent from the text — [HarfRust PR #463, commit 385194181](https://github.com/harfbuzz/harfrust/pull/463/commits)
- It must be turned off when the caller asks for unsafe-to-concat flags, since skipping suppresses them — [PR #6232](https://github.com/harfbuzz/harfbuzz/pull/6232)
- Per-pair-set second-glyph digests gave Roboto roughly another 10%, for about 20 kB **[measured, informal]** — [comment on PR #463](https://github.com/harfbuzz/harfrust/pull/463), [commit 8fa0d5da](https://github.com/harfbuzz/harfbuzz/commit/8fa0d5da39ab165c51f9d1cbf035f411de909130)

**Rule-set summaries**

- One 64-bit mask per contextual rule set, holding the classes accepted at the first input after the current glyph. A miss rejects hundreds or thousands of rules at once. Nastaliq -12.6% and -8.5%; others within about 2% **[measured]** — [HarfBuzz PR #6234, 2026-09-04](https://github.com/harfbuzz/harfbuzz/pull/6234)

**Exact small caches**

- `hb_cache_t` is a direct-mapped array of 8/16/32-bit words that packs the rest of the key with the value: one memory access per probe, lock-free with relaxed atomics **[source]** — [hb-cache.hh](https://github.com/harfbuzz/harfbuzz/blob/main/src/hb-cache.hh)
- The 2025 layout cache was 256 bytes: 128 entries, 15-bit glyph to 8-bit coverage index or class. Class-based kerning uses three (coverage, class 1, class 2) = 768 bytes — [lookup caches study](https://docs.google.com/document/d/1hRd5oYQJLrt0JuwWhEJWi7wh_9rbaIJkX6IR9DW7rZQ/preview). HarfRust doubled the entry count to 256 to cut collisions **[source, 0.12.0]** — [ot_layout_gsubgpos.rs](https://docs.rs/crate/harfrust/0.12.0/source/src/hb/ot_layout_gsubgpos.rs)
- Kerning/ligature caches: Roboto 10.3 → 9.4 ms (10.3.0, Feb 2025). An earlier 7.3.0 (2023) change gave "over 30%" on Roboto **[measured]** — [NEWS](https://github.com/harfbuzz/harfbuzz/blob/main/NEWS)
- Persistent class caches for chained context format 2, needed because _nested_ lookups cannot use the in-buffer cache: Gulzar 32.7-39.2% faster, Nastaliq 6.8-7.0%, overall 9.15%; 1 KiB per cached subtable **[measured]** — [HarfBuzz PR #6233, 2026-09-04](https://github.com/harfbuzz/harfbuzz/pull/6233)
- First-input coverage cache for chained format 3: Amiri -9.0% time and -5.6% instructions; 44 caches = 11 KiB for Amiri, 69 for Gulzar, none for Roboto **[measured]** — [HarfBuzz PR #6783, 2026-11-19](https://github.com/harfbuzz/harfbuzz/pull/6783)
- Caching all subtable coverages in a hash map gave Roboto another 15%, but was dropped for its memory cost **[measured]** — [commit 7a715d74e0, 2023-05-04](https://github.com/harfbuzz/harfbuzz/commit/7a715d74e0)

**In-buffer class cache**

- One free byte in each glyph record caches the class of that glyph for one subtable per lookup. Subtables "bid" with the search cost they would save; the most expensive wins. Chained contexts split the byte into two 4-bit classes (input, lookahead), so it only holds classes below 15 — [lookup caches study](https://docs.google.com/document/d/1hRd5oYQJLrt0JuwWhEJWi7wh_9rbaIJkX6IR9DW7rZQ/preview), [hb-ot-layout-gsubgpos.hh](https://github.com/harfbuzz/harfbuzz/blob/main/src/hb-ot-layout-gsubgpos.hh)
- Up to 20% on Gulzar and Nastaliq, 4.4.0 (2022) **[measured]** — [NEWS](https://github.com/harfbuzz/harfbuzz/blob/main/NEWS)

**Marks and skipping**

- Resolving a lookup's mark-filter bitmap once per lookup, not once per skipped mark, took 9-10% off Duployan. SIMD, unrolling and function-pointer versions were compared and lost **[measured]** — [HarfBuzz PR #6676, 2026-11-15](https://github.com/harfbuzz/harfbuzz/pull/6676)
- Splitting the skipping iterator into an inlined "next glyph matches" path and an outlined slow path helped Latin 1-2% but cost Gulzar 6-9% in HarfRust **[measured]** — [HarfRust PR #620, 2026-11-19](https://github.com/harfbuzz/harfrust/pull/620)

**Dispatch**

- HarfBuzz stores a direct function pointer per subtable, replacing two nested switches on type and format — [lookup caches study](https://docs.google.com/document/d/1hRd5oYQJLrt0JuwWhEJWi7wh_9rbaIJkX6IR9DW7rZQ/preview)
- The forward loop scans ahead with a register-held digest, the feature mask and the glyph property test, then copies the skipped run in one call **[source]** — [hb-ot-layout.cc `apply_forward`](https://github.com/harfbuzz/harfbuzz/blob/main/src/hb-ot-layout.cc). That fast skip gave 6% on Roboto in HarfBuzz ([PR #5575](https://github.com/harfbuzz/harfbuzz/pull/5575)) and 13% in HarfRust ([PR #269, Sept 2025](https://github.com/harfbuzz/harfrust/pull/269)) **[measured]**

**Compiled lookups: the closest prior art to a baked VM**

- HarfRust PR #463 ("HR-ng") lazily compiled each used lookup into typed heap metadata: exact reach set, second-glyph digest, class maps, function pointers and an optional glyph-to-subtable index. Bulky payloads (ligature records, value matrices, anchors) stayed in the font. It "does not JIT machine code"; a reviewer called it partial evaluation. +7,998 lines, all 13 lookup families — [PR #463 review, 2026-09-04](https://github.com/harfbuzz/harfrust/pull/463)
- Result **[measured]**: mean time ratio 0.656 against HarfRust's interpreter over seven cases (range 0.537-0.800). Compile cost about 0.2 ms (Latin) to under 1 ms (Amiri), once per face — [PR #463](https://github.com/harfbuzz/harfrust/pull/463)
- Memory with every lookup compiled, after clean-up: Roboto 44.5 KiB, Amiri 253.8, Nastaliq 112.4, Source Serif 35.4, Devanagari 197.5 (1.26-1.36x the interpreter's caches; 0.46x for Devanagari) **[measured]** — [PR #463 author reply](https://github.com/harfbuzz/harfrust/pull/463)
- Set shapes: contiguous range, bitmap, sorted ranges, sorted glyphs; class maps: dense 8-bit, dense 16-bit, ranges. The compiler takes the fastest form whose size is at most max(384 bytes, 8x the smallest) — [PR #463 review](https://github.com/harfbuzz/harfrust/pull/463)
- Individual lessons from its commits, each **[measured]** — [PR #463 commits](https://github.com/harfbuzz/harfrust/pull/463/commits):
  - Second-glyph digest: mean 0.848 (`385194181`). Rule-set word: Nastaliq another 4-9 points (`756ec136e`).
  - Choosing the set shape once per lookup rather than per glyph: mean 0.974; Amiri 0.928 (`325ca7bde`).
  - Letting the _scan_ set use a bigger bitmap: Amiri 0.897 for 23 KiB (`df52a184b`). The scan set is probed about five times as often as the candidate set.
  - Folding two bounds checks into one unsigned compare: mean 0.973 (`bc5124031`).
  - A membership-only set must stay separate from a ranked coverage; merging them to save memory cost 14% on an English case (`4f75b322d`).
  - Skipping a coverage test the scan already answered: mean 0.993 together with related changes; the gate had never once disagreed (`4f75b322d`).
  - Most lookups reached have one subtable (nine of ten in Source Serif), so a one-subtable path is worth having (`3718f9d86`).
  - A glyph-to-subtable index pays only when the average row is at most half the subtable count and there are at least four subtables (`2242546c8`, `3718f9d86`).
  - On English, only 19.2% of scanned positions are in reach, and the glyph-property test never rejected anything (`4f75b322d`).
- Ideas it tested and rejected **[measured]** — [PR #463 commits](https://github.com/harfbuzz/harfrust/pull/463/commits): a digest in front of the exact reach set (lost twice); replacing the per-subtable indirect call with a direct match and inlining (about 1% slower in all six cases, `27f443865`), because the call target is stable within a lookup and predicts well; a lookup-wide pair filter (0.8% slower, saturated by class zero).
- Fate: closed unmerged 2026-10-15; "the experiment served its purpose" — [PR #463](https://github.com/harfbuzz/harfrust/pull/463)
- Its ideas ported to HarfRust proper: overall 22.92% faster; Roboto 33%, Gulzar 47%, Nastaliq 15%, Duployan unchanged **[measured]** — [HarfRust PR #464, 2026-09-04](https://github.com/harfbuzz/harfrust/pull/464)
- HarfRust then parsed each lookup once per font, chose function pointers at build time, specialised advance-only kerning (i16 class matrix; pair sets packed into u32), and ran plain contexts as chained contexts with empty sides. Amiri -16.8%, Roboto -10 to -11%, Nastaliq -10%; and the library _shrank_ 853.1 → 813.2 KiB **[measured]** — [HarfRust PR #541, 2026-10-15](https://github.com/harfbuzz/harfrust/pull/541)

**HarfRust versus HarfBuzz over time**

- June 2025: "over 3x slower than HarfBuzz for major workloads" — [Introducing HarfRust, 2025-06-10](https://docs.google.com/document/d/1aH_waagdEM5UhslQxCeFEb82ECBhPlZjy5_MwLNLBYo/preview)
- Late 2026: similar on common Latin, each faster on some workloads, "no single percentage" — [HarfRust README](https://github.com/harfbuzz/harfrust/blob/main/README.md)

**Code size against speed (relevant to a small VM)**

- Sharing the contextual matcher across cache modes went from eight copies to three, saved about 52 KiB of code, and cost Nastaliq 6-8% **[measured]** — [HarfRust PR #502, 2026-10-05](https://github.com/harfbuzz/harfrust/pull/502)

**SIMD attempts (all negative or abandoned)**

- The 2017 plan was to vectorise `may_have()` in the glyph scan (skip 4-8 glyphs) and the binary search. A branchless binary search was slower however it was written — [issue #566](https://github.com/harfbuzz/harfbuzz/issues/566)
- 2019-20: vector search was "twice slower with NotoNastaliqUrdu". The author's conclusion: k-ary search pays only on tables larger than fonts have; linear SIMD search up to a larger size might help; not pursued — [PR #2065](https://github.com/harfbuzz/harfbuzz/pull/2065)
- 2022: AVX2 `apply_forward()` testing eight glyphs at a time, "Like the NEON instructions, this slows down shaping by up to 35%, for Amiri"; closed — [PR #3657](https://github.com/harfbuzz/harfbuzz/pull/3657)

**Fusing passes**

- Merging mask setup with Unicode properties, and glyph-class lookup with digest rebuilding, landed in both engines ([HarfBuzz PR #6231](https://github.com/harfbuzz/harfbuzz/pull/6231)). The branch, which also skipped clearing positions and removed a copy, reported 7.8% on Roboto words, 7.0% on Devanagari, 2.3% on Nastaliq **[measured]** — [PR #463 review](https://github.com/harfbuzz/harfrust/pull/463)

**Safety flags and buffer design**

- Unsafe-to-break (1.5.0, 2017) marks where text cannot be split and reshaped separately with the same result. Unsafe-to-concat (3.3.0, 2022) is opt-in from 4.0.0 because producing it costs time — [NEWS](https://github.com/harfbuzz/harfbuzz/blob/main/NEWS)
- GSUB runs forward with separate input and output arrays and a sync at the end; GPOS and reverse lookups run in place **[source]** — [hb-ot-layout.cc `apply_string`](https://github.com/harfbuzz/harfbuzz/blob/main/src/hb-ot-layout.cc)
- Work limits: nesting 64, context length 64, and an operation budget of 65,536 per input character (minimum 524,288), raised because Duployan spends about 4.3K operations per character **[source]** — [hb-limits.hh](https://github.com/harfbuzz/harfbuzz/blob/main/src/hb-limits.hh)
- Each lookup pass is charged buffer length / 16. Without that, a crafted font took 0.6 s instead of about 10 ms **[measured]** — [HarfBuzz PR #6632, 2026-11-11](https://github.com/harfbuzz/harfbuzz/pull/6632)

### Inferences

- A baked format can hold every one of these filters as static data: reach bitmap, second-glyph digest, rule-set masks, class maps, one-subtable flags. HarfBuzz builds them at run time only because it receives raw fonts. The compile cost (0.2-1 ms per face) disappears.
- The natural instruction order is: buffer-level reject, scan to next candidate, apply. The scan is the hot op and should have its set shape fixed in the opcode, not in the operand.
- The SIMD failures vectorised a three-mask test needing variable shifts per lane, per lookup. They do not test a different layout, such as mapping glyphs to dense classes once and then using byte shuffles over classes. That is untested, not proven.
- Indirect calls once per lookup or subtable are cheap; per-glyph shape decisions are not. So bytecode dispatch at lookup or pass granularity should cost little.
- A size-limited engine should share one contextual matcher and expect to pay several percent on Nastaliq.

### Gaps

- No published SIMD result on glyph classes or on more than one lookup at a time was found.
- All figures are the authors' own, on different machines and versions. They must not be multiplied together.
- The December 2025 Nastaliq figure (20%, 12.3.0) comes from NEWS; its individual commit was not located.

## 2. Which systems compile font layout into automata, bytecode or native code?

### Takeaway

Three shipping designs exist: AAT (tables of finite-state machines, one pass each), Graphite (a per-pass matching automaton that selects stack-machine bytecode), and HarfBuzz's Wasm shaper (general code in the font). No production system was found that compiles OpenType GSUB/GPOS into automata or native code. Theory says ordered rewrite rules without self-recursion can be composed into one transducer, but unrestricted GSUB is argued to be Turing complete.

### Cited Findings

**AAT `morx`/`kerx`**

- Subtable types: rearrangement, contextual, ligature, non-contextual, insertion. States are rows and glyph classes are columns of 16-bit entry indices. A "don't advance" flag allows moves without consuming a glyph — [Apple TrueType Reference, `morx`](https://developer.apple.com/fonts/TrueType-Reference-Manual/RM06/Chap6morx.html)
- Ligatures use a component stack plus a list of 32-bit actions with "last" and "store" bits and a signed 30-bit offset; component values are summed to index the ligature list — [Apple `morx`](https://developer.apple.com/fonts/TrueType-Reference-Manual/RM06/Chap6morx.html)
- The original Apple patent describes one pass through the glyph array by a state machine, an end-of-text class, and several subtables in fixed order, each feeding the next (filed 1992, granted 1995, expired) — [US5416898A](https://patents.google.com/patent/US5416898A/en)
- How HarfBuzz accelerates them:
  - Class cache per machine, plus exact bitmaps of glyphs that can leave the start state; a machine that misses the buffer is skipped — [AAT layout caches study, 2025-08-18](https://docs.google.com/document/d/1a3K6fHjsiWW36vSzwJwCwEBOgznunKs80PSpBbpfHiA/preview)
  - Lucida Grande 14.6 → 5.9 ms in 10.3.0 (Feb 2025); 13-30% in 8.5.0 (2024) **[measured]** — [NEWS](https://github.com/harfbuzz/harfbuzz/blob/main/NEWS). Class cache alone: Times 20% ([0e13e78153](https://github.com/harfbuzz/harfbuzz/commit/0e13e78153)). Skipping `kerx` machines: Geeza Pro 20% ([02733deded](https://github.com/harfbuzz/harfbuzz/commit/02733deded))
  - Start-state run loop: while the state stays at start with no action and the class repeats, skip the entry lookup and safety checks. 12% on Lucida Grande (12.3.0, Dec 2025) **[measured]** — [NEWS](https://github.com/harfbuzz/harfbuzz/blob/main/NEWS), [hb-aat-layout-common.hh](https://github.com/harfbuzz/harfbuzz/blob/main/src/hb-aat-layout-common.hh)
  - Skipping machines whose _completing_ glyphs are absent, not only the starting ones — [HarfRust PR #612, 2026-11-16](https://github.com/harfbuzz/harfrust/pull/612)
  - Exact break flags need up to three state lookups per glyph **[source]** — [hb-aat-layout-common.hh](https://github.com/harfbuzz/harfbuzz/blob/main/src/hb-aat-layout-common.hh). Both extra probes factor by class or by state, so HarfRust precomputes them as one u16 per class and one bit per state — [HarfRust PR #445, 2026-08-23](https://github.com/harfbuzz/harfrust/pull/445)
  - Predecoding legacy `kern` machines to packed u32 transitions: -4.8% instructions, -5.5% cycles on Geeza Pro; not merged **[measured]** — [HarfRust PR #440](https://github.com/harfbuzz/harfrust/pull/440). The same PR found a 256-entry class cache beat a direct class array read at about 99% hit rate, because its hit path has no data-dependent branches
  - A compiled state-machine cache was tried and reverted; it used 88-152 KiB for the tested fonts — [HarfRust PR #475, 2026-09-06](https://github.com/harfbuzz/harfrust/pull/475)

**SIL Graphite**

- Each pass holds a finite-state machine for finding rules, plus actions run on a match — [GTF format, Pass](https://github.com/silnrsi/graphite/blob/master/doc/GTF.adoc)
- Matching walks a dense transition table by glyph column, accumulating candidate rules at each success state. Candidates are tried in order; the first whose bytecode constraint passes runs its action. A match spans at most 64 slots and 128 rules **[source]** — [Pass.cpp](https://github.com/silnrsi/graphite/blob/master/src/Pass.cpp), [Rule.h](https://github.com/silnrsi/graphite/blob/master/src/inc/Rule.h)
- A stack machine with opcodes 0x00-0x3E: arithmetic, slot moves (`NEXT`, `INSERT`, `DELETE`, `PUT_SUBS`, `ASSOC`), slot and glyph attribute access. Unknown opcodes make the font fail to load — [OpCodes.adoc](https://github.com/silnrsi/graphite/blob/master/doc/OpCodes.adoc)
- Two interpreters share the opcode bodies. Direct-threaded (computed goto) is "twice as fast as the call threaded model" **[claim, code comment]** — [direct_machine.cpp](https://github.com/silnrsi/graphite/blob/master/src/direct_machine.cpp). No machine-code generator exists; "direct machine" is not a JIT
- The loader analyses code before running it and inserts a private `TEMP_COPY` opcode for slots that change and are read later, so rules can edit in place **[source]** — [Code.cpp](https://github.com/silnrsi/graphite/blob/master/src/Code.cpp), [hacking.adoc](https://github.com/silnrsi/graphite/blob/master/doc/hacking.adoc)
- Slots are a linked list in block allocations, to keep insertion and deletion cheap; passes run one at a time — [hacking.adoc](https://github.com/silnrsi/graphite/blob/master/doc/hacking.adoc)
- A per-glyph bitmap of passes it can matter to lets the engine skip whole passes (up to 32). "makes Charis 2x faster" **[measured, no method given]** — [ChangeLog 1.2.2](https://github.com/silnrsi/graphite/blob/master/ChangeLog), [Silf.cpp](https://github.com/silnrsi/graphite/blob/master/src/Silf.cpp)
- Graphite's side in 2011, replying to a report that it was slower than OpenType through HarfBuzz: faster for some scripts, slower for others, and "the more lookups that fire in your font (particularly contextual lookups) the more likely that Graphite will be faster" **[claim, 2011, no figures]** — [list post](https://lists.freedesktop.org/archives/harfbuzz/2011-August/001506.html)

**Wasm shaper**

- Added experimentally in 8.0.0 (July 2023), off by default — [NEWS](https://github.com/harfbuzz/harfbuzz/blob/main/NEWS). HarfRust added one in 0.16.2 (Nov 2026) — [release](https://github.com/harfbuzz/harfrust/releases/tag/0.16.2)
- The font supplies `shape()`; the buffer is copied in and out; it can call the OpenType shaper with `shape_with`. The table must hold Wasm bytecode; native code from `wamrc` is unsupported — [wasm-shaper.md](https://github.com/harfbuzz/harfbuzz/blob/main/docs/wasm-shaper.md)

**Ragel syllable machines**

- Indic, Khmer, Myanmar and USE syllables are found by Ragel grammars compiled ahead of time to C tables with options `-e -F1`; the output is index and transition arrays walked by a small loop **[source]** — [gen-ragel-artifacts.py](https://github.com/harfbuzz/harfbuzz/blob/main/src/gen-ragel-artifacts.py), [USE machine](https://github.com/harfbuzz/harfbuzz/blob/main/src/hb-ot-shaper-use-machine.hh)

**Glyph interpreters**

- Apple rewrote its TrueType hinting interpreter from C to Swift (shipped Fall 2025): 13% faster on average in CPU cycles per glyph. The gains came from removing copies (about 20% of early run time) and heap allocations and letting the compiler specialise, not from a new dispatch method **[measured]** — [Swift blog, 2026-06-12](https://swift.org/blog/migrating-truetype-hinting-to-swift/)
- HarfBuzz evaluates CFF2 blends immediately rather than keeping blend state on the stack; glyph extents about 35% faster **[measured]** — [commit 0a42410dc8, 2022-05-10](https://github.com/harfbuzz/harfbuzz/commit/0a42410dc8)

**Converters**

- FontForge converts some OpenType contextual substitutions to AAT, never the reverse, and says no converter can be complete. AAT substitutes _during_ matching, OpenType after it; AAT has no backtrack list; OpenType cannot see text start or end or match unbounded patterns — [FontForge techref](https://fontforge.org/docs/techref/gposgsub.html)
- No public complete OpenType-to-AAT converter was found — [TypeDrawers thread](https://typedrawers.com/discussion/comment/36085)

**Theory**

- Kaplan and Kay (1994): a rewrite rule defines a regular relation if its non-contextual part does not apply to its own output. Regular relations are closed under composition, so an ordered rule list can become _one_ transducer, "far more economical" than ordered rules run directly — [Computational Linguistics 20(3), abstract](https://aclanthology.org/J94-3001/)
- GSUB is argued to be Turing complete: a contextual lookup can call itself (loop), patterns are conditions, the glyph buffer is memory. A demonstration font adds decimal numbers with 75 rules, 14 glyphs and about 32 kB, on a HarfBuzz build with raised limits — [Litherum blog, 2019 (archived)](https://gwern.net/doc/www/litherum.blogspot.com/1117ff53fb3f14c957300e1d9bd826945284f20a.html)
- The same post reports the construction works in HarfBuzz and CoreText (both bounded in depth) but not in DirectWrite, which requires nested matches to stay inside the outer match. HarfBuzz's limit was 6 then; it is 64 now ([hb-limits.hh](https://github.com/harfbuzz/harfbuzz/blob/main/src/hb-limits.hh))

### Inferences

- Graphite's split is the best structural precedent: one automaton finds candidate rules for a pass, and bytecode runs only on a hit. It answers the "3,800 subtables" problem, which HarfBuzz only filters.
- The Kaplan-Kay condition fits most real GSUB lookups: one pass, no self-call. The Turing result needs recursion, so a compiler can check for cycles in the nested-lookup graph and fall back to an interpreter for those lookups only.
- Full composition risks state explosion. The reverted AAT state cache (88-152 KiB) is a small-scale warning. Per-lookup or per-group automata look safer than one machine per font.
- GPOS output is numeric and mark attachment refers to earlier glyphs, so it is not a finite-state problem as a whole; matching can still be an automaton.

### Gaps

- No academic paper treating OpenType layout itself as finite-state transducers was found, after two targeted searches. The Turing argument is a blog post, not a peer-reviewed proof.
- No published speed for the Wasm shaper against the OpenType shaper, nor a modern Graphite against HarfBuzz benchmark.
- No published interpreter comparison for FreeType against Skrifa hinting or CFF was found.

## 3. Which OpenType semantics block merging or reordering lookups?

### Takeaway

The specification defines a strict sequence: each lookup sees the previous one's complete output. Merging is therefore legal only when an analysis proves two lookups cannot feed, break or shadow each other. Skipped glyphs, nested position arithmetic, feature ranges, shaper pauses and the output safety flags are the hard cases.

### Cited Findings

- **Sequential results.** A lookup runs over the whole sequence before the next starts, and each "acts on the substitution or positioning results of the previous lookups" — [OpenType, Layout Common Tables](https://learn.microsoft.com/en-us/typography/opentype/spec/chapter2)
- **Order is LookupList order, not feature order,** so lookups from several features interleave; script stages may be separated, and within a stage list order is mandatory — [Layout Common Tables](https://learn.microsoft.com/en-us/typography/opentype/spec/chapter2)
- **First matching subtable wins,** and the order of subtables is significant — [Layout Common Tables](https://learn.microsoft.com/en-us/typography/opentype/spec/chapter2)
- **Cursor movement depends on the match.** After a match the client skips the whole input sequence but not the lookahead. Exception: in pair positioning, if the second value record is null, the second glyph becomes the next start — [GSUB](https://learn.microsoft.com/en-us/typography/opentype/spec/gsub), [GPOS](https://learn.microsoft.com/en-us/typography/opentype/spec/gpos)
- **Skipped glyphs.** Lookup flags make bases, ligatures, all marks, marks outside one attachment class, or marks outside a filtering set invisible to matching, including in backtrack and lookahead — [Layout Common Tables](https://learn.microsoft.com/en-us/typography/opentype/spec/chapter2)
- **Ligatures leave skipped glyphs in place;** only the matched components are deleted — [GSUB](https://learn.microsoft.com/en-us/typography/opentype/spec/gsub)
- **Nested lookups use their own flags,** not the outer lookup's. The outer pattern is matched once before any action. Records then run in listed order, each on the result of the last, and need not be in position order — [Layout Common Tables](https://learn.microsoft.com/en-us/typography/opentype/spec/chapter2)
- **Nested edits shift positions.** After a nested change HarfBuzz recomputes the match positions with a heuristic. Its source lists two known imprecise shrink cases, one caused by differing lookup flags **[source]** — [`apply_lookup`](https://github.com/harfbuzz/harfbuzz/blob/main/src/hb-ot-layout-gsubgpos.hh), [discussion #3538](https://github.com/harfbuzz/harfbuzz/discussions/3538)
- **Reverse chaining** (GSUB type 8) runs end to start and replaces one glyph, so each match can depend on the result to its right — [GSUB](https://learn.microsoft.com/en-us/typography/opentype/spec/gsub)
- **Feature ranges.** A lookup applies only where its feature was applied, yet backtrack and lookahead may read outside that range — [Layout Common Tables](https://learn.microsoft.com/en-us/typography/opentype/spec/chapter2). HarfBuzz gives each feature bits in a per-glyph 32-bit mask; when features share a lookup in a stage it sorts, removes duplicates and ORs the masks **[source]** — [hb-ot-map.cc](https://github.com/harfbuzz/harfbuzz/blob/main/src/hb-ot-map.cc)
- **Shaper pauses.** Complex shapers stop between stages to find syllables, record whether `rphf` or `pref` fired, and reorder glyphs. Early features are limited to one syllable **[source]** — [hb-ot-shaper-use.cc](https://github.com/harfbuzz/harfbuzz/blob/main/src/hb-ot-shaper-use.cc)
- **Buffer growth.** One-to-many substitution can grow a character to 65,025 glyphs in a HarfBuzz test that later lookups must walk — [PR #6632](https://github.com/harfbuzz/harfbuzz/pull/6632). The spec bans deletion through it — [GSUB](https://learn.microsoft.com/en-us/typography/opentype/spec/gsub) — but HarfRust notes that Uniscribe accepts it and fonts ship it — [PR #463, `36013c0af`](https://github.com/harfbuzz/harfrust/pull/463/commits)
- **Safety flags are observable output.** A more exact filter changed unsafe-to-concat flags in 7 of 3,169 cases with identical glyphs and positions — [PR #463](https://github.com/harfbuzz/harfrust/pull/463)
- **Hidden state across lookups.** Multiple and ligature substitutions assign ligature and component IDs that later mark lookups depend on — [PR #463 commits `526ec706e`, `36013c0af`](https://github.com/harfbuzz/harfrust/pull/463/commits). Random alternates depend on how often the lookup ran before — [`58ed8088e`](https://github.com/harfbuzz/harfrust/pull/463/commits)
- **Malformed tables differ by engine.** CoreText and HarfBuzz (since 12.3.0) discard the table; DirectWrite ignores bad offsets — [HarfBuzz issue #5535](https://github.com/harfbuzz/harfbuzz/issues/5535#issuecomment-3573738217)

### Inferences

Merge conditions a baker could check for adjacent lookups A then B (our derivation, needs proof or differential testing):

1. A's possible outputs are disjoint from every glyph B tests (input, backtrack, lookahead), and A does not delete or insert between B's glyphs.
2. B's outputs cannot matter to A at a position A has not yet reached.
3. The two have the same direction, compatible skip rules, and the same stage. Feature masks can differ if the merged instruction carries both.
4. Match spans do not interact through cursor skipping: a merged pass has one cursor, sequential passes have two.

- Easiest first targets: runs of single substitutions with disjoint coverage (one glyph map); nested single substitutions inlined into their parent context; many format 3 subtables of one lookup folded into one class-based automaton with "first match wins" priority. That last case stays inside one lookup, so condition 1 never arises.
- GPOS advance and offset adjustments add up, so they look easier to merge than GSUB, except for mark and cursive attachment, which overwrite links, and for pair cursor rules.
- Baking for a known feature set and script removes masks and pauses for that case, but multiplies programs.

### Gaps

- No published algorithm or tool for safely merging OpenType lookups at shaping time was found. A search of HarfBuzz issue titles for "merge lookups" returned nothing.
- How often real fonts have mergeable lookups is unmeasured. This is worth measuring on the target corpus before designing for it.

## 4. How do CoreText, DirectWrite and other closed engines organise shaping?

### Takeaway

Little is public. The best evidence is Microsoft's open-sourced WPF shaper, which inverts the index: each glyph lists the lookups it can start, so the engine jumps to the next useful lookup. Apple documents that CoreText skips AAT subtables by ANDing glyph bitfields. Claims about current internals beyond this are unsupported.

### Cited Findings

**Microsoft**

- WPF's OpenType layout services build a per-font cache: glyph → ascending list of lookups in which that glyph can be first, with identical neighbouring lists shared and 0xFFFF as terminator **[source]** — [dotnet/wpf OpenTypeLayoutCache.cs](https://github.com/dotnet/wpf/blob/main/src/Microsoft.DotNet.Wpf/src/PresentationCore/MS/internal/Shaping/OpenTypeLayoutCache.cs)
- At run time each glyph in the buffer keeps a pointer into its list. The engine takes the minimum over all glyphs as the next lookup to run, along with the first glyph it applies to, and renews pointers only for glyphs that changed **[source]** — [same file](https://github.com/dotnet/wpf/blob/main/src/Microsoft.DotNet.Wpf/src/PresentationCore/MS/internal/Shaping/OpenTypeLayoutCache.cs)
- The cache is capped at 64 KB. Lookups that do not fit are always tried **[source]** — [same file](https://github.com/dotnet/wpf/blob/main/src/Microsoft.DotNet.Wpf/src/PresentationCore/MS/internal/Shaping/OpenTypeLayoutCache.cs)
- WPF limits contextual nesting to 16 **[source]** — [Context.cs](https://github.com/dotnet/wpf/blob/main/src/Microsoft.DotNet.Wpf/src/PresentationCore/MS/internal/Shaping/Context.cs)
- Microsoft's 1997-98 layout-services patent application covers the client interface; the part we read describes no caching — [WO1999000760A2](https://patents.google.com/patent/WO1999000760A2/en)
- DirectWrite succeeded Uniscribe as the native engine — [State of Text Rendering 2024](https://behdad.org/text2024). A 2013 comparison of HarfBuzz and Uniscribe gave mixed results and warned to take them "with a large grain of salt" — [list post, 2013-10-24](https://lists.freedesktop.org/archives/harfbuzz/2013-October/003767.html)

**Apple**

- For `morx` version 3 and later the font can carry one glyph bitfield per subtable. The run's bitfield is ANDed with it; zero means skip. Apple advises listing only the glyphs needed to trigger, such as just "f" for ff/fi/fl, "so as to maximize the probability of CoreText's skipping the subtable" — [Apple `morx`](https://developer.apple.com/fonts/TrueType-Reference-Manual/RM06/Chap6morx.html)
- HarfBuzz's author has not seen a font that uses this field, so HarfBuzz computes its own sets — [AAT layout caches study, 2025](https://docs.google.com/document/d/1a3K6fHjsiWW36vSzwJwCwEBOgznunKs80PSpBbpfHiA/preview)
- In a browser profile WebKit spent far less time shaping than Firefox (54x fewer samples), but a standalone test on Helvetica Neue found HarfBuzz and CoreText at roughly the same speed. The tester concluded WebKit simply shapes less **[measured, informal]** — [Mozilla bug 2005283](https://bugzilla.mozilla.org/show_bug.cgi?id=2005283)

**Others**

- Adobe moved Photoshop, Illustrator and InDesign to HarfBuzz between 2019 and 2023; Monotype keeps its own engine for devices — [State of Text Rendering 2024](https://behdad.org/text2024)

### Inferences

- WPF's index and HarfBuzz's digests answer opposite questions: "which lookups does this glyph need?" and "does this lookup need any glyph here?". A baked font could store the first as a bitset per glyph _class_. ORing those across the buffer yields a set of live lookups in one pass, which is a natural SIMD OR-reduction. Graphite's pass bitmap (Charis 2x) is the same idea at small scale.
- That set goes stale when a lookup creates new glyphs. It can be repaired by ORing in the bits of each output glyph, which is what WPF's pointer renewal and HarfBuzz's running buffer digest already do.
- Caching at word level sits above the shaper and can outweigh shaper speed, as the WebKit case suggests.

### Gaps

- WPF is not DirectWrite. Whether DirectWrite uses the same index is unknown.
- No public talk or document describing CoreText's OpenType path, any bytecode or JIT in it, or its lookup caches was found.
- Patent coverage here is three documents, not a clearance search. Newer patents were not examined.
