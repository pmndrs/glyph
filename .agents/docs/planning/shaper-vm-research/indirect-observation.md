---
type: Research Note
title: 'Learning and checking behaviour from outside'
description: 'Automata learning, differential testing, probe fonts, hidden state and proofs of compiled rules.'
status: draft
---

# Observing engines indirectly: recovering, modelling and verifying closed text shapers

Compiled 22 December 2026. Labels used below: **[measured]** = numbers from an experiment in the source; **[claim]** = asserted by the source without a measurement I could see; **[snippet]** = seen only in a search extract, full text not read. Code comments and issue text are quoted from open-source or public project pages.

## 1. Active automata learning: cost, size of learned machines, guarantees

### Takeaway

Learning is cheap once the alphabet is small: about k·n to 4·k·n queries for machines up to 66 states. Testing the hypothesis dominates the cost, and the only guarantee is "equal, or the real machine has more than n + k states". The successful case studies learn one isolated component through a hand-built mapper, not a whole engine.

### Cited Findings

**Algorithms and query counts**

- L# needs O(kn² + n log m) output queries (k inputs, n states, m longest counterexample). In experiments on models with n ≤ 66 it needed only between kn and 4kn output queries. [measured] — [Vaandrager et al., L#](https://arxiv.org/pdf/2107.05419)
- The L# benchmark set was SSH, TCP, TLS and bank-card models; the largest had 66 states and 13 inputs. L#, TTT and ADT were very close once testing was included, "which may be explained by the testing phase dominating the process". RS was worst in the learning phase. [measured] — [L#](https://arxiv.org/pdf/2107.05419)
- Example totals: an OpenSSL 1.0.2 client model (n=6, k=7) took about 57 resets to learn and about 172 resets to test with L#-ADS. [measured] — [L#, Table 1](https://arxiv.org/pdf/2107.05419)
- Those equivalence queries used Hybrid-ADS in random mode with 10 extra states and 10 infix symbols, and the authors state they are "not exact in general but approximated via random testing". — [L#](https://arxiv.org/pdf/2107.05419)

**Sizes in real case studies**

| Target                                     | States  | Inputs | Queries / time                                     | Source                                                                                                      |
| ------------------------------------------ | ------- | ------ | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| OpenSSH 6.9p1 server                       | 31      | –      | 19,836 learning + 76,418 test                      | [SSH](https://www.cs.ru.nl/E.Poll/papers/learning_ssh.pdf)                                                  |
| BitVise 7.23 (closed, Windows)             | 65      | –      | 24,996 + 58,423; 15 hypotheses                     | [SSH](https://www.cs.ru.nl/E.Poll/papers/learning_ssh.pdf)                                                  |
| DropBear 2014.65                           | 17      | –      | 19,863 + 76,418                                    | [SSH](https://www.cs.ru.nl/E.Poll/papers/learning_ssh.pdf)                                                  |
| FreeBSD 10.2 TCP server                    | 55      | 13     | – [snippet]                                        | [QUIC inference paper](https://arxiv.org/pdf/1903.04384) (search extract; not re-verified in the TCP paper) |
| Océ printer controller (ESM)               | 3,410   | 77     | about 60 million queries                           | [Benchmarks paper](https://sws.cs.ru.nl/publications/papers/fvaan/Benchmarks/main.pdf)                      |
| X-ray power control                        | up to 9 | 12     | up to 9 hours (about 10 s per test, 5 s per reset) | [Benchmarks paper](https://sws.cs.ru.nl/publications/papers/fvaan/Benchmarks/main.pdf)                      |
| Intel L1 cache policy (PLRU, 8-way)        | 128     | –      | more than 50,000 cache queries                     | [CacheQuery](https://arxiv.org/pdf/1912.09770)                                                              |
| Skylake/Kaby Lake L2 "New1" (undocumented) | 160     | –      | –                                                  | [CacheQuery, Table 4](https://arxiv.org/pdf/1912.09770)                                                     |
| Skylake/Kaby Lake L3 "New2" (undocumented) | 175     | –      | associativity virtually cut to 4                   | [CacheQuery, Table 4](https://arxiv.org/pdf/1912.09770)                                                     |

(SSH test counts cover only the last hypothesis.)

- Most Mealy benchmarks in the public repository have fewer than 100 states, 20 inputs and 50 outputs. Conformance testing "often [has] difficulties to find subtle bugs" beyond roughly a hundred states and a dozen inputs. — [Benchmarks paper](https://sws.cs.ru.nl/publications/papers/fvaan/Benchmarks/main.pdf)

**CacheQuery is the closest published analogue to a table-driven black box**

- Two layers: one hides hardware detail; the second (Polca) tracks cache contents itself, so the learner sees only the policy's small alphabet, not memory blocks. — [CacheQuery](https://arxiv.org/pdf/1912.09770)
- State count explodes with the size of hidden data. LRU: 24 states at associativity 4, 720 at 6. MRU: 4,094 states at 12 (about 4 h). PLRU: 32,768 states at 16 (about 34 h). [measured, simulated] — [CacheQuery, Table 2](https://arxiv.org/pdf/1912.09770)
- Correct reset is a precondition and partly circular: you need the policy to know the reset sequence. Wrong resets show up as nondeterminism (equal prefixes, different outputs), which the learner reports as an error. — [CacheQuery](https://arxiv.org/pdf/1912.09770)
- After learning, program synthesis (Sketch) turned the 160- and 175-state tables into short readable rules, taking 9 h 36 m and 26 h. [measured] — [CacheQuery, Table 5](https://arxiv.org/pdf/1912.09770)

**Practical obstacles reported for SSH**

- Learning does not terminate on nondeterministic targets, so the mapper caches every observation and detects contradictions. Multiple outputs per input are concatenated into one. Counting behaviour ("n channels open") would give an infinite machine, so channels were capped at one. — [SSH](https://www.cs.ru.nl/E.Poll/papers/learning_ssh.pdf)

**Large alphabets and data values**

- Symbolic automata: about 15× fewer queries on average than DFA learning over 15 real regex filters. [measured] The authors warn that equality of two learned models is not proof that the targets are equal, "a fundamental limitation" of black-box testing, while differences can be replayed and confirmed. — [Back in Black](https://www.cs.columbia.edu/~angelos/Papers/2016/bba.pdf)
- The same paper extends learning to transducers with bounded lookahead, and found that most of seven HTML encoders differed from each other. — [Back in Black](https://www.cs.columbia.edu/~angelos/Papers/2016/bba.pdf)
- SFADiff learns symbolic models of two programs, then enumerates their differences; evaluated on TCP stacks, web firewalls and browser parsers. [snippet] — [SFADiff](https://www.cs.columbia.edu/%7Eangelos/Papers/2016/ccs-sfadiff.pdf)
- A 2025 algorithm, Λ\*M, learns symbolic Mealy automata with general predicates and multi-symbol outputs. [claim, snippet] — [Active Learning of Symbolic Mealy Automata](https://arxiv.org/pdf/2509.14694)
- Register automata (data comparisons) are supported by RALib; a 2024 tree-based algorithm targets its poor scaling. [claim, snippet] — [Scalable Tree-based Register Automata Learning](https://arxiv.org/abs/2401.14324)

**Guarantees**

- With a k-deep Wp suite, a returned policy P′ either equals the true policy or the true policy has more than |P′| + k states. CacheQuery used k = 1. — [CacheQuery, Cor. 3.4](https://arxiv.org/pdf/1912.09770)
- m-complete suites grow exponentially in m − n. CONCUR 2025 work shows Wp and HSI suites also cover a much larger class: every machine whose states are reachable by a known access set A followed by k arbitrary inputs. H, SPY and SPYH do not always have this property. — [New Fault Domains](https://arxiv.org/abs/2410.19405)
- For SSH, the exhaustive variant was run at k = 2, and a random variant (k = 4, 20,000–40,000 tests) was considered more effective at finding counterexamples although it gives no formal confidence. — [SSH](https://www.cs.ru.nl/E.Poll/papers/learning_ssh.pdf)
- A contrary data point: experiments cited in the CONCUR paper found W/Wp suites had significantly greater test strength than conventional random testing. [snippet] — [New Fault Domains](https://arxiv.org/pdf/2410.19405)

**Tools**

- LearnLib (Java) was used for SSH and CacheQuery — [SSH](https://www.cs.ru.nl/E.Poll/papers/learning_ssh.pdf), [CacheQuery](https://arxiv.org/pdf/1912.09770)
- AALpy (Python) covers deterministic, nondeterministic and stochastic systems; release 1.3.3 lists L\*, KV, RPNI and 13 equivalence oracles. [claim; newer versions not checked] — [AALpy on PyPI](https://pypi.org/project/aalpy/1.3.3/)

### Inferences

- For a shaper, do not learn over Unicode or glyph ids. Learn over **classes** (consonant, halant, nukta, pre-base matra, ZWJ, ZWNJ, other) with one representative each, then test separately that members of a class are interchangeable.
- Rough budget from the kn–4kn measurement: 15 classes and 30 states is about 450–1,800 learning queries plus a far larger test phase. In-process shaping calls are microseconds to milliseconds, so 10⁶–10⁸ test queries are realistic. The bottleneck is alphabet and mapper design, not query speed.
- Shaping a string from a new buffer is a natural reset, which removes CacheQuery's hardest problem, provided plan, font and system caches do not leak between calls (section 5).
- Shaper outputs are not letter-to-letter: reordering and lookahead mean output for a character can depend on later ones. Learn an **acceptor or labeller** instead of a raw Mealy machine: for example "cluster boundary before position i?", "dotted circle inserted?", "which class does this position take?".
- Small state machines extracted this way (syllable grammar, joining, broken-cluster detection) are good candidates for compact tables. Whole-lookup behaviour is not, because its state lives in the font.

### Gaps

- No published use of active automata learning on a text shaper was found (searches were limited, so absence is weak evidence).
- No USB learning case study found. TLS state counts beyond the small OpenSSL/miTLS entries were not extracted.
- Linux and Windows TCP state counts were not confirmed.

## 2. Learning transducers and rewrite rules from input/output pairs

### Takeaway

Passive learning from a corpus (OSTIA) is guaranteed only in the limit and does badly on natural data unless given domain bias. Choosing your own probes, and fitting a restricted template, is the better method for shaping rules.

### Cited Findings

- OSTIA can learn any subsequential relation in the limit. On a simple English flapping rule whose minimal machine has 3 states, it produced 19 to 257 states and 2.32–16.40% error from 6,250–50,000 samples; more data did not reliably help. [measured] — [Gildea & Jurafsky 1996](https://aclanthology.org/J96-4003.pdf)
- Adding input/output alignment gave the minimal 3 states from 6,250 samples, with error falling from 0.34% to 0.01% at 50,000. An r-deletion rule still did not reach its minimal machine. [measured] — [Gildea & Jurafsky 1996](https://aclanthology.org/J96-4003.pdf)
- The cause given: natural corpora lack certain phone sequences, so transitions are missing. — [Gildea & Jurafsky 1996](https://aclanthology.org/J96-4003.pdf)
- Black-box transducer learning with bounded lookahead is demonstrated for string sanitizers, using a grammar to generate equivalence tests. — [Back in Black](https://www.cs.columbia.edu/~angelos/Papers/2016/bba.pdf)
- Template-based synthesis from a learned automaton lifts the correctness result to the readable program, but only for behaviours the template can express (their template could not express PLRU). — [CacheQuery](https://arxiv.org/pdf/1912.09770)

### Inferences

- Shapers provide the missing alignment for free: **cluster values** tie output glyphs to input characters. Use them.
- Fix a template (match context, reorder position, insert, zero advance), enumerate candidates, and choose the next probe to split the surviving candidates. This is synthesis from examples with a distinguishing-input loop.
- Corpus pairs should be used for _weighting and regression_, not as the only source for rule inference.

### Gaps

- I did not verify published sample bounds for OSTIA's characteristic sample.
- I found no source applying program synthesis to shaping rules.

## 3. Differential and metamorphic testing, fuzzing, reduction, coverage

### Takeaway

Differential testing against a reference is the proven method for shapers and compilers. Metamorphic relations cover the places where references legitimately disagree. Pin the reference's exact revision and compare every field, including flags.

### Cited Findings

**Evidence from compilers and regex engines**

- Csmith: more than 325 previously unknown bugs over three years; every compiler tested both crashed and silently miscompiled valid input. [measured, snippet] — [Csmith, PLDI 2011](https://www-old.cs.utah.edu/~regehr/papers/pldi11-preprint.pdf)
- Equivalence-modulo-inputs (change code the input does not execute; output must not change): the authors report 1,000+ GCC/LLVM bugs in three years. [self-reported, snippet] — [EMI project](https://web.cs.ucdavis.edu/%7Esu/emi-project/emi-testing.pdf)
- Regex engines: a survey of 22 engines classified 1,007 real bugs, of which 355 (35.3%) were semantic, i.e. wrong answers without a crash. The authors argue dialect differences make cross-engine comparison noisy, and use 16 metamorphic relations instead. Their prototype reached 40.12% edge coverage of PCRE 8.45 versus 12.66% for grammar-aware fuzzing alone, and found three memory bugs. [measured; early-stage preprint] — [ReTest, 2026](https://arxiv.org/html/2603.00311v1)

**Evidence from shapers**

- HarfBuzz's Indic shaper was driven by differential testing against Windows 7 Uniscribe on Wikipedia word lists. Devanagari failures went from 35% to 0.08% in three days and 86 commits (560 of about 700,000 words). First-run failures: Gujarati 0.015%, Bengali 20% (just under 3% after two changes), Malayalam 14%. [measured] — [Hackfest report, May 2012](https://lists.freedesktop.org/archives/harfbuzz/2012-May/001972.html)
- The stated method: use the failure count and the failing cases to steer the work, one script at a time, to below 0.1%. Residual failures were mostly invalid or obscure sequences. Frequency weighting was proposed as a second metric. — [Hackfest report](https://lists.freedesktop.org/archives/harfbuzz/2012-May/001972.html)
- They added a separate **bug-compatibility mode** so that intended deviations did not pollute the comparison; the numbers above are in that mode. — [Hackfest report](https://lists.freedesktop.org/archives/harfbuzz/2012-May/001972.html)
- HarfRust versus HarfBuzz, December 2026: 1,938 of 1,938 Wikipedia text/font pairs and 6,780 of 6,780 suite calls were identical when equivalent revisions were compared. Against the HarfBuzz 15.2.0 _release_, 55 calls differed, all explained by later commits. Three of the 55 differed only in glyph flags. Command line on Windows x86_64 only; Noto fonts only; hinted metrics not exercised; the scripts were not yet published and the write-up discloses AI assistance. [measured by one contributor] — [HarfRust issue 288](https://github.com/harfbuzz/harfrust/issues/288)
- That tester also validated the harness itself: it reproduced the official binary byte for byte on 8,733 calls before being used as the reference. — [HarfRust issue 288](https://github.com/harfbuzz/harfrust/issues/288)
- A public Wikipedia-derived corpus exists for this purpose. — [harfbuzz-testing-wikipedia, linked from issue 288](https://github.com/harfbuzz/harfrust/issues/288)
- A corpus would easily miss this bug: since 12.3.x, HarfBuzz failed to match glyph ids 32512–32767 in format 2 context lookups, because an "empty" cache byte looked like a stored answer. Found with generated fonts that placed a glyph at a chosen id; ids 32511 and 32768 worked. — [HarfBuzz issue 6418](https://github.com/harfbuzz/harfbuzz/issues/6418)

**Reduction and coverage**

- ddmin yields a 1-minimal result: removing any single unit loses the failure. Hierarchical delta debugging applies it level by level to tree-structured input. [snippet] — [Hierarchical DD paper](https://arxiv.org/pdf/2104.03637)
- NIST: observed failures involved at most six interacting factors, and pairwise coverage alone misses many. [measured, snippet] — [NIST background papers](https://csrc.nist.gov/projects/automated-combinatorial-testing-for-software/fundamental-background-papers), [NIST FAQ](https://csrc.nist.gov/projects/automated-combinatorial-testing-for-software/faqs)

### Inferences

**Suggested comparison stack for a new shaper**

1. Field-exact comparison (glyph id, cluster, advances, offsets, flags) with a pinned HarfBuzz commit.
2. All class strings up to length 4–6 per script, one representative per class, on a synthetic font. With 15 classes, length 5 is 759,375 strings.
3. Covering arrays (3-way or higher) over configuration: script, language, direction, cluster level, feature on/off/range, BOT/EOT, variation, size, presence of GDEF/GSUB/GPOS/kern/morx.
4. Boundary values for every internal width: glyph ids at powers of two ±1, class counts, run lengths across vector widths, nesting and context limits.
5. Corpus runs with real fonts, reported both per word and frequency-weighted.
6. Reduce failures on three axes: text, features, then font (drop lookups, subtables, rules).

**Metamorphic relations usable without a trusted reference** (my proposals, not taken from a source)

- Renumbering glyph ids and rewriting the font consistently must permute the output only.
- Adding an unreachable lookup, unused glyph, or feature that is off must change nothing (the EMI idea applied to fonts).
- Splitting at safe positions and rejoining must give the same result.
- Re-encoding a table in an equivalent format (coverage 1/2, class 1/2, context 1/2/3, extension lookups, subtable split) must change nothing. Issue 6418 would have failed this one.
- Scaling units-per-em and all values by an integer must scale positions, up to rounding.
- Scalar and SIMD paths, and every opcode-fusion setting, must agree.

### Gaps

- No published fuzzing study specific to shapers with bug counts was found.
- No source was found for ddmin's worst-case cost in these searches.

## 4. Known undocumented or differing behaviour among HarfBuzz, CoreText, DirectWrite/Uniscribe and AAT

### Takeaway

HarfBuzz developers inferred closed-engine behaviour in three ways: large-corpus diffing, tiny purpose-built fonts whose output encodes the hidden decision, and recording each finding as a comment or test beside the code. The most recent examples (November 2026) show that written specifications and shipped behaviour still diverge.

### Cited Findings

**How the closed engines are run**

- HarfBuzz ships back ends that call Uniscribe, DirectWrite and CoreText through the same `hb-shape` command, so outputs share one text format. Its build notes describe running native Windows DLLs under Wine, warn that Wine's own DirectWrite is incomplete, and advise a pre-Windows-8 `usp10.dll` because later ones forward to `TextShaping.dll`. — [README.mingw.md](https://raw.githubusercontent.com/harfbuzz/harfbuzz/main/README.mingw.md)
- Those notes do not discuss licence terms for the DLLs. — [README.mingw.md](https://raw.githubusercontent.com/harfbuzz/harfbuzz/main/README.mingw.md)

**Indic: facts recorded in the open source** — all from [hb-ot-shaper-indic.cc](https://raw.githubusercontent.com/harfbuzz/harfbuzz/main/src/hb-ot-shaper-indic.cc)

- Whether "would this feature apply?" checks allow context: the spec says new-spec scripts use zero context, but testing showed Malayalam allows context and new-spec Bengali does not. The comment says to change it only "as we discover more cases of what Windows does".
- Uniscribe honours old-order (consonant, virama) lookups in new-spec fonts, so HarfBuzz tries both orders.
- Pre-base matra placement: the written ZWJ/ZWNJ sentence "looks like" it is wrong. Windows 7 tests showed the matra moves after a halant followed by ZWNJ but not ZWJ. The probe is a **minimal pair** differing in one character: `U+091F,U+094D,U+200C,U+092F,U+093F` against the same with `U+200D`.
- Moving the first post-base halant in old-spec fonts is conditional in Kannada and unconditional in other scripts, with a named font and string for each script.

**Feature staging inferred from outcomes**

- Uniscribe appears to pause between `rlig` and `calt` for Arabic (otherwise one font's Allah ligature fails) but applies them together for Mongolian, so HarfBuzz pauses only for Arabic. — [hb-ot-shaper-arabic.cc](https://raw.githubusercontent.com/harfbuzz/harfbuzz/main/src/hb-ot-shaper-arabic.cc)

**Dotted circle**

- Microsoft's USE document (updated October 2026) says a dotted circle is inserted for clusters starting with a mark and that each baseless mark forms its own cluster. Its stage list does not say _when_ insertion happens relative to GSUB. It sets a practical cluster maximum of 31 characters, after which a break "may be forced". — [Microsoft USE](https://learn.microsoft.com/en-us/typography/script-development/use)
- Timing was found with a probe font: rules in `ccmp`, `blwf` and `abvs` each turn (dotted circle + a specific mark) into a different visible glyph, so the output reveals which features saw the circle. Result reported: CoreText and DirectWrite insert before any GSUB, HarfBuzz after the first feature group. The issue is still open. — [HarfBuzz issue 1924](https://github.com/harfbuzz/harfbuzz/issues/1924)
- HarfBuzz inserts the circle after a possible reph, and does nothing if the font lacks U+25CC or the caller disables insertion. — [hb-ot-shaper-syllabic.cc](https://raw.githubusercontent.com/harfbuzz/harfbuzz/main/src/hb-ot-shaper-syllabic.cc)
- HarfBuzz caps syllable length at 64, versus the 31 in Microsoft's text. — [hb-limits.hh](https://raw.githubusercontent.com/harfbuzz/harfbuzz/main/src/hb-limits.hh)
- Engine disagreement was also used to spot errors: HarfBuzz added circles before standalone subscripts ₂ and ₃ but not ₁; CoreText and DirectWrite added none. — [HarfBuzz issue 4982](https://github.com/harfbuzz/harfbuzz/issues/4982)

**Mark positioning**

- HarfBuzz resolves mark attachment at the end, so marks follow later base movement. DirectWrite and CoreText were described as "set and forget". Maintainers' position: "The _real_ spec is whatever Uniscribe/DWrite does." — [HarfBuzz issue 4596](https://github.com/harfbuzz/harfbuzz/issues/4596)
- The three-way relation is not uniform: for Noto Nastaliq Urdu, HarfBuzz and CoreText agreed and DirectWrite differed. — [HarfBuzz issue 4596](https://github.com/harfbuzz/harfbuzz/issues/4596)
- When no GPOS marks apply, HarfBuzz has its own fallback: it places marks from glyph extents, the base's _advance_ width, ligature component and a recategorised combining class (with per-character work for Thai and Lao). If extents are unavailable it only zeroes mark advances. — [hb-ot-shape-fallback.cc](https://raw.githubusercontent.com/harfbuzz/harfbuzz/main/src/hb-ot-shape-fallback.cc)
- Normalization is also font-dependent: composing and decomposing happen only if the font supports the result, and some cases are skipped for speed. — [hb-ot-shape-normalize.cc](https://raw.githubusercontent.com/harfbuzz/harfbuzz/main/src/hb-ot-shape-normalize.cc)

**AAT and CoreText**

- Best recent example of recovering a hidden mechanism (November 2026). A reporter saw kerning differ, and built small `stack-*.ttf` controls testing one hypothesis each: does a zero value consume an entry, can a later list reach glyphs already kerned, what happens past the bottom of the stack. Conclusion: CoreText does not pop. — [Comment on PR 6538](https://github.com/harfbuzz/harfbuzz/pull/6538#issuecomment-6561986849)
- The final model: an **eight-slot circular history**, unused slots initialised to the run's first glyph, reset flag ignored, contrary to Apple's written rules. Verified on 35 cases on native macOS 15.8.2 and 26.6.2 in CI, covering wraparound, pre-push slots, zeros, duplicates and resets. Merged. [measured] — [HarfBuzz PR 6540](https://github.com/harfbuzz/harfbuzz/pull/6540)
- An unset mark in morx insertion/contextual tables is treated by CoreText as position 0. — [HarfBuzz issue 1430](https://github.com/harfbuzz/harfbuzz/issues/1430)
- `kern` state tables can hide an initial state in a header offset mismatch; HarfBuzz implements Apple's documented peculiarity. — [hb-aat-layout-common.hh](https://raw.githubusercontent.com/harfbuzz/harfbuzz/main/src/hb-aat-layout-common.hh)
- Not every difference is adopted. A report that HarfBuzz applies a lone non-zero `trak` track where CoreText applies none was closed as not planned. — [HarfBuzz issue 6671](https://github.com/harfbuzz/harfbuzz/issues/6671)

**Unicode text-rendering tests: probe design**

- Each test is an HTML snippet with font, string, parameters and expected SVG. A script runs each engine and allows at most 1 font unit difference per path point. Engines include CoreText, a FreeType/HarfBuzz stack, fontkit, OpenType.js, Allsorts, Swash and others. — [README](https://raw.githubusercontent.com/unicode-org/text-rendering-tests/main/README.md)
- The suite is weighted to AAT: about 41 MORX cases, against five GPOS and three GSUB, plus script groups for Kannada, Balinese, Tai Tham and Arabic Nastaliq. — [testcases directory](https://github.com/unicode-org/text-rendering-tests/tree/main/testcases)
- Fonts are single-purpose. MORX-41 has one machine state and strings `ac`, `bc`, `cc`, `abcc` to force stack under- and overflow. — [MORX-41](https://raw.githubusercontent.com/unicode-org/text-rendering-tests/main/testcases/MORX-41.html)
- MORX-32 deliberately expects "the buggy behavior of Apple's CoreText", because existing fonts were developed for it. — [MORX-32](https://raw.githubusercontent.com/unicode-org/text-rendering-tests/main/testcases/MORX-32.html)
- MORX-24 has `*` (nothing asserted) as its expected output in HarfBuzz's copy, so a "pass" there is empty. — [HarfRust issue 288](https://github.com/harfbuzz/harfrust/issues/288)

### Inferences

**Recipe for a probe font**

1. One question per font; one hidden decision per glyph outcome.
2. Make internal events visible: give each feature or lookup stage a distinct output glyph, or a distinct advance.
3. For numbers, use values whose subset sums are unique (powers of two or well-spaced primes), so one output reveals exactly which rules fired and how often.
4. Test mechanisms with minimal pairs, then stress limits: empty, one past the end, wraparound, longer than any plausible buffer.
5. Include a control font that isolates the harness from the hypothesis.
6. Record engine and OS build with every expected value, and rerun on each OS release.
7. State whether each expectation is "specification", "reference engine" or "bug compatibility".

- Ground truth has to be per engine. "Exact" needs a named target, and HarfBuzz at a pinned commit is the only one of the four whose explanation can be read.

### Gaps

- I could not open the external dotted-circle test page (404); the design is taken from issue 1924.
- Microsoft does not appear to publish DirectWrite's fallback logic in the pages reviewed; I did not survey all of its script documents.
- Reported CoreText and DirectWrite behaviour is version-specific. I ran no tests.

## 5. Hidden state inside open engines and how to detect it

### Takeaway

Even an open engine can give an output that depends on something no result flag reports. Splitting the input at every "safe" point and comparing is the standard detector, and it has known blind spots.

### Cited Findings

- HarfBuzz defines two flags for this. `UNSAFE_TO_BREAK`: splitting here requires reshaping both sides. `UNSAFE_TO_CONCAT`: changing text on one side may alter the other; it is produced only on request because it costs time. — [HarfBuzz buffer docs](https://harfbuzz.github.io/harfbuzz-hb-buffer.html)
- `HB_BUFFER_FLAG_VERIFY` checks the claims: cluster order; reshape fragments cut at every safe-to-break point and compare; and, if requested, reshape two interleaved sets of safe-to-concat segments and recombine. — [hb-buffer-verify.cc](https://raw.githubusercontent.com/harfbuzz/harfbuzz/main/src/hb-buffer-verify.cc)
- **Blind spots in that checker:** it returns success without testing when clusters are not monotone or when a fragment fails to shape, and its comparison ignores glyph-flag mismatches. — [hb-buffer-verify.cc](https://raw.githubusercontent.com/harfbuzz/harfbuzz/main/src/hb-buffer-verify.cc)
- **Real case 1, skipped position not reported.** With a pair-kerning table whose second value format is non-zero, the second glyph is consumed, so whether glyphs 2–3 are kerned depends on whether glyphs 1–2 were a pair, even with zero values. A leading space changed a later advance from 1135 to 1235 with no flag set. Fixed by marking the following boundary unsafe. — [HarfBuzz issue 3824](https://github.com/harfbuzz/harfbuzz/issues/3824)
- **Real case 2, internal capacity.** An AAT ligature stack filled up in a long string and all later processing stopped. The proposed proper fix was a ring buffer. Short tests cannot reveal it. — [HarfBuzz issue 1531](https://github.com/harfbuzz/harfbuzz/issues/1531)
- **Real case 3, cache contents.** The glyph id bug in issue 6418 gave a wrong answer only while a cache slot was unfilled, so earlier glyphs in the run could mask it. — [HarfBuzz issue 6418](https://github.com/harfbuzz/harfbuzz/issues/6418)
- **Limits are state too.** HarfBuzz has an operation budget (minimum 524,288; 65,536 per input character), and caps of 64 on lookup nesting, 64 on context length and 64 on syllable length. — [hb-limits.hh](https://raw.githubusercontent.com/harfbuzz/harfbuzz/main/src/hb-limits.hh)
- Conservative flags have a cost: on English prose in IBM Plex Sans, 87% of positions were clear for break and 7% for concat; in Lilex, 99.9% and 82.9%. [measured by the reporter] — [HarfBuzz issue 6062](https://github.com/harfbuzz/harfbuzz/issues/6062)
- That issue also describes DirectWrite's equivalent bit as having different semantics, so flags from different engines are not directly comparable. — [HarfBuzz issue 6062](https://github.com/harfbuzz/harfbuzz/issues/6062)

### Inferences

**Non-interference tests for a VM-based shaper** (state the inputs an output may depend on, vary everything else, demand no change)

| Hidden state                   | Test                                                                          |
| ------------------------------ | ----------------------------------------------------------------------------- |
| Left/right context             | Vary prefix and suffix beyond the declared context; compare the middle        |
| Skipped or consumed position   | Prepend 0, 1, 2… copies of a glyph; look for period-2 changes                 |
| Stacks, rings, serial counters | Lengths of 7, 8, 9, 15, 16, 17, 63, 64, 65… and very long runs                |
| Plan or font caches            | Same call cold, warm, after unrelated text, in shuffled order, across threads |
| Reused buffers                 | New buffer against a dirty reused one; poison scratch memory                  |
| Budgets                        | Run with budgets 1×, 2× and ∞; report hitting the budget as a distinct result |
| SIMD lanes                     | Same text at every alignment and lane offset                                  |

- A new engine can do better than HarfBuzz here: have a debug build record the exact range of input read for each output glyph, and derive the break and concat flags from that. Then a flag bug becomes a checkable mismatch, not a surprise.
- Compare flags as well as glyphs. Otherwise an engine with a missing flag passes every glyph comparison and fails later in incremental layout.
- Any probe that gives different outputs for equal prefixes is evidence of hidden state (the CacheQuery and SSH learners rely on this). Deterministic replay plus an observation cache detects it automatically.

### Gaps

- No academic non-interference work on shapers was found; the table is my adaptation.
- I did not check whether the ring-buffer fix in issue 1531 matches current code in every AAT table type.

## 6. Proving that compiled or fused rules equal the original

### Takeaway

Validate each compilation instead of proving the compiler. For single-output deterministic pieces, equivalence is decidable and gives a full proof. For whole programs, use bounded checking with SMT and state the bound.

### Cited Findings

- Equivalence of general finite transducers is undecidable. It is decidable for finite-valued transducers (best known algorithm exponential for fixed k) and for deterministic ones, in polynomial time. — [Filiot et al.](https://arxiv.org/pdf/1602.08565)
- Symbolic transducers (predicates over large alphabets, as in glyph classes): composition and equivalence are effective for the single-valued case given a decision procedure for the predicates. BEK used this to compare HTML encoders, with near-linear scaling in practice. [claim, snippet] — [BEK, USENIX Security 2011](https://www.doc.ic.ac.uk/~livshits/papers/pdf/usenixsec11a.pdf)
- Alive2 is the model for validating an optimiser. It compares IR before and after each pass with SMT, unrolling loops to a bound; it "will miss refinement failures that require more loop iterations". On LLVM's own unit tests it detected 121 refinement violations and led to 47 reported bugs, 28 fixed at publication. [measured] — [Alive2, PLDI 2021](https://www-old.cs.utah.edu/~regehr/alive2-pldi21.pdf)
- Bound choice matters for vectorisation: validating a transformation that packs 32 iterations into one needs at least 64 unrolls to cover two vector iterations. — [Alive2](https://www-old.cs.utah.edu/~regehr/alive2-pldi21.pdf)
- 15 of the 121 reports were failures of the checker itself or tests designed to fail under it, so a validator needs its own testing. [measured] — [Alive2](https://www-old.cs.utah.edu/~regehr/alive2-pldi21.pdf)
- An executable formal semantics can serve as the reference: a Coq model of JavaScript regexes runs and passes the relevant Test262 tests, and showed that some textbook identities used by derivative-based matchers do not hold there. [snippet] — [Coq regex mechanization](https://arxiv.org/abs/2403.11919)

### Inferences

**Which proof fits which part of a shaping VM**

| Part                                         | Method                                                                                     | Strength                  |
| -------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------- |
| Glyph class and coverage tables              | Enumerate all 65,536 glyph ids                                                             | Complete                  |
| Pair kerning by class                        | Enumerate class pairs plus the class map                                                   | Complete                  |
| Syllable or joining machine                  | Product-automaton equivalence after minimisation                                           | Complete                  |
| Fused adjacent substitutions                 | Symbolic transducer composition and equivalence, if deterministic and lookahead is bounded | Complete within the model |
| Opcode fusion, SIMD path                     | SMT on the opcode pair with symbolic buffer; loop bound at least 2 vectors                 | Bounded                   |
| Context lookups with nested edits, recursion | Bounded model checking on short buffers plus differential testing                          | Bounded                   |
| Reordering, mark attachment                  | Differential testing; not finite-state in general because position is unbounded            | Evidence only             |

- Fusion side conditions to check explicitly: lookup flags and mark filtering, skipped glyphs, position advance after a match, whether a later rule can see an earlier rule's output, cluster merging, ligature ids, and unsafe flags. These come from the behaviours in sections 4–5.
- A small-scope argument is reasonable but must be argued per rule: if a fused rule reads at most c glyphs, buffers of about 2c + 1 (or two vector widths, if larger) cover match, no-match and overlap.
- Keep the unfused interpreter as the executable specification. Every compiled program can then be checked at build time per font, which is cheaper than proving the compiler.

### Gaps

- I found no published equivalence proof or translation validator for OpenType lookups.
- BEK's exact timings and the symbolic-transducer decision procedure paper were not read in full.

## 7. Licence terms relevant to black-box testing (information, not legal advice)

### Takeaway

Both the macOS and Windows agreements restrict reverse engineering, with exceptions where law allows. The two texts I searched contain no clause using the word "benchmark". Whether input/output testing falls under "reverse engineer" or "attempt to derive the source code" is a legal question this research cannot settle.

### Cited Findings

- macOS 27 licence, section 2N: users may not "decompile, reverse engineer, disassemble, attempt to derive the source code…" of the software, except where law or open-source terms permit. A text search of the English section found no "benchmark" clause. System fonts may be used to display and print content while running the software. — [Apple macOS 27 SLA](https://www.apple.com/legal/sla/docs/macOS27.pdf)
- Windows 11 OEM terms: no reverse engineering, decompiling or disassembling except as law or open-source terms permit; also no working around technical restrictions, no using or virtualising features separately, and no copying beyond a permitted backup. No "benchmark" text found in this document. — [Windows 11 OEM terms (UK English)](<https://www.microsoft.com/content/dam/microsoft/usetm/documents/windows/11/oem-(pre-installed)/Useterms_OEM_Windows_11_EnglishGreatBritain.pdf>)
- Some other Microsoft products do restrict publishing benchmark results without approval, e.g. the Windows App terms. [snippet] — [Windows App terms](https://learn.microsoft.com/en-us/legal/windows-app/windows-app-license-terms)

### Inferences

- Lower-risk practice: call only public APIs on a licensed machine with the OS as shipped; use self-made fonts and self-written strings; store outputs, not vendor binaries or fonts. Running Microsoft DLLs outside Windows (the Wine route above) raises the "separately" and copying terms and should be reviewed by a lawyer first.
- Publishing correctness comparisons and publishing speed benchmarks may be treated differently. Check each product's own terms.

### Gaps

- Jurisdiction-specific exceptions for interoperability or observation were not researched.
- Only one regional Windows 11 text was read; retail and volume terms may differ. Developer-tool licences (Xcode, Windows SDK) were not checked.

## 8. Putting it together: a practical order of work

### Takeaway

Use the open reference for exactness, closed engines for discovery, and learning only for small isolated machines.

### Cited Findings

- The supporting evidence is in sections 1–6. The three strongest precedents are the [Uniscribe corpus loop](https://lists.freedesktop.org/archives/harfbuzz/2012-May/001972.html), the [CoreText kerx recovery](https://github.com/harfbuzz/harfbuzz/pull/6540) and [CacheQuery](https://arxiv.org/pdf/1912.09770).

### Inferences

- **(a) Check exactness.** Pin a HarfBuzz commit. Validate the harness. Compare all fields and flags on class-exhaustive strings, corpus and generated fonts. Add split/rejoin and reused-buffer checks. Claim only "no differences found on this set, at this revision".
- **(b) Find fallbacks.** Remove one capability from a synthetic font at a time (no GDEF, no GPOS mark, no U+25CC, no precomposed glyph, no `init`/`medi`/`fina`, wrong script tag) and diff against the full font across engines. Every change is a fallback. Follow each with a minimal-pair probe.
- **(c) Derive a machine.**
  1. Pick one yes/no or small-label question.
  2. Build a font that exposes it.
  3. Partition characters into classes, and verify the partition by swapping members in fixed contexts.
  4. Learn with L# or KV.
  5. Test with random walks first, then a Wp suite with k = 1–2.
  6. Minimise, compare against the public grammar, then replay all differences.
  7. Report the k used.
- Stop condition: treat a machine as provisional until it also survives real-corpus replay and a deeper random test. No finite black-box test proves equality without an assumption on state count.

### Gaps

- The costs in this section are estimates; none was measured on a shaper.
