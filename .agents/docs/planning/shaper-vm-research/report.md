---
type: Research Note
title: 'Font shaping VM techniques'
description: 'Ranked techniques for the shaping VM, with evidence, risks and the experiment that would prove or end each one.'
status: draft
---

# Skip rules first, vectorise glyphs last

The VM should next gain the ability to skip instructions that the current text cannot trigger. After that, move decisions into the baker, so that the runtime executes a few specialised instructions that each own a loop. In shaping engines, nearly every lasting speedup came from not running work, while each published attempt to vectorise HarfBuzz's scanning or searching ran slower or was dropped. The parallelism that fits shaping best is testing many rules with one bitwise operation, not testing many glyphs at once. SIMD still has a place in a few dense, whole-run steps, but it ranks seventh of eight here. For download size, the largest measured lever is how tables are laid out before Brotli, not the compiler setting. One conflict needs your decision early: HarfBuzz's best recent skip is switched off when unsafe-to-concat flags are requested, and you require those flags. No source measured this combination of techniques in WebAssembly on short text runs, so every recommendation below comes with an experiment that can kill it.

## How to read the evidence

Three kinds of evidence appear here, and they do not carry equal weight.

| Label               | Meaning                                                                                                                                    | Main limit                                                                                                                       |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| **Shaping, native** | Published by HarfBuzz, HarfRust or Graphite authors about their own changes                                                                | Native code, not WebAssembly. The notes do not record the hardware                                                               |
| **Other field**     | Emulators, network filters, databases, language tools                                                                                      | None of it comes from text shaping                                                                                               |
| **Local**           | Small tests run for the research notes on an Apple M4, in V8 14.6 (Node 26.9) and the system JavaScriptCore shell, with inputs in L1 cache | No x86, Firefox, or shipping Chrome or Safari window was tested. There is no public link; see `wasm_simd_tables.md` in the notes |

Speedups from different sources must not be multiplied. They have different baselines and often count the same saved work twice. Statements marked "inference" are reasoning, not measurement. The kill thresholds are my suggestions.

**Run one census before building anything.** Take your target fonts and real text, then record per run:

- its length, and how many instructions could fire
- how many positions start a rule
- how many glyph classes each font needs
- how many neighbouring instructions are independent

This one offline tool settles or narrows the experiments for techniques 1, 4, 7 and 8.

## Eight techniques, ranked by expected value

| Rank | Technique                                    | Best evidence   | 8–32 glyphs              | Long runs                              | Wasm size                  | Font size               | Exactness risk         |
| ---- | -------------------------------------------- | --------------- | ------------------------ | -------------------------------------- | -------------------------- | ----------------------- | ---------------------- |
| 1    | Skip instructions the run cannot trigger     | Shaping, native | Likely gain              | Gain shrinks as more rules become live | Small                      | None if derived at load | Glyphs low, flags high |
| 2    | Specialise and fuse in the baker             | Shaping, native | Likely gain              | Likely gain                            | Controlled by opcode count | Neutral to small growth | Low to medium          |
| 3    | One automaton instruction that writes labels | Shaping, native | Mainly capability        | Mainly capability                      | One-time cost              | Small per script        | Medium                 |
| 4    | Match contextual rules as bitsets            | Partly shaping  | Gain on rule-heavy fonts | Same                                   | Small                      | None if derived at load | Medium                 |
| 5    | Column layouts for numbers                   | Local           | None                     | None                                   | Small decoder              | Clear reduction         | Very low               |
| 6    | Exact, bounded result cache                  | Other field     | Large on a hit           | Large on repeated text                 | Small                      | None                    | Medium                 |
| 7    | SIMD for dense whole-run steps               | Local           | Mixed                    | Best case                              | Small                      | None                    | Low to medium          |
| 8    | Merge neighbouring rules offline             | Other field     | Unknown                  | Unknown                                | Near zero                  | Can grow                | High                   |

The size and speed columns are inferences unless a number is given below. No source measured bytes per added opcode, so record the Brotli change with every experiment. Your prototype leaves about 81 kB under the 200 kB limit.

### 1. Skip instructions the run cannot trigger

**What it does.** Each glyph class carries a row of bits, one per instruction or rule group that the class can start. The VM ORs the rows for the whole run, and the result is the set of live instructions. A second row records which classes can fill the _next_ required position. An instruction runs only if both conditions can be met. When a rule creates a new glyph, the VM ORs in that glyph's bits, so the set may be too large but never too small.

**Evidence.**

- HarfBuzz's test on the second required glyph cut overall time by **9.23%** (geometric mean). The best cases gained 20–30%, and a few Arabic cases lost up to 2.6% ([HarfBuzz PR #6232](https://github.com/harfbuzz/harfbuzz/pull/6232)).
- Graphite reports that a per-glyph bitmap of passes made one font twice as fast, but gives no method ([Graphite ChangeLog](https://github.com/silnrsi/graphite/blob/master/ChangeLog)).
- Microsoft's WPF shaper uses the same inverted index: each glyph lists the lookups it can start, in a cache capped at 64 KB ([WPF source](https://github.com/dotnet/wpf/blob/main/src/Microsoft.DotNet.Wpf/src/PresentationCore/MS/internal/Shaping/OpenTypeLayoutCache.cs)).
- Outside text, shortening a rendering program to what each region needs cut the interpreter's penalty against compiled code from about 31× to 1.3× ([Fidget](https://www.mattkeeter.com/projects/fidget/)).

**Likely effect.** Short runs contain few classes, so few instructions stay live. Long mixed text keeps more of them live, so process it in words or segments where that is safe. This is also the one table lookup that suits WebAssembly SIMD, because a single load returns 128 useful bits (inference).

**Size.** Rows can be derived at load. One 128-bit row costs 16 bytes per class for each block of 128 instructions.

**Exactness.** This is the main risk. HarfBuzz disables the second-glyph test when unsafe-to-concat flags are requested, because skipping suppresses them ([PR #6232](https://github.com/harfbuzz/harfbuzz/pull/6232)). In HarfRust's compiled-lookup experiment, a more exact filter changed those flags in 7 of 3,169 cases while glyphs and positions stayed identical ([HarfRust PR #463](https://github.com/harfbuzz/harfrust/pull/463)). The first-glyph test looks flag-safe, since an instruction with no possible start never examines anything (inference; verify it). The second-glyph test needs either a cheap way to emit the missing flags or a separate mode.

**Smallest experiment.** Add first-glyph rows only and compare every field, including both flags. Then add the second row and count flag differences. Kill the second row if flags cannot be restored for less than the time it saves.

### 2. Let the baker specialise and fuse instructions

**What it does.** The baker already knows each rule's table shape, skip behaviour and value format. It should emit an instruction with those facts fixed, instead of making the runtime test them for every glyph. The best instructions own a whole loop, such as "advance to the next glyph in this set".

**Evidence.**

- HarfRust's experiment compiled lookups into typed structures and took **0.656 of the interpreter's time** on average over seven cases (range 0.537–0.800). Compiling took about 0.2 ms to just under 1 ms per font face ([PR #463](https://github.com/harfbuzz/harfrust/pull/463)). It was closed unmerged after its ideas were ported.
- A later merged change parsed lookups once and chose functions at build time. Amiri gained 16.8% and Roboto 10–11%, and the library _shrank_ from 853.1 to 813.2 KiB ([HarfRust PR #541](https://github.com/harfbuzz/harfrust/pull/541)).
- V8's regular-expression interpreter averaged about 1.45× faster after fusion. In one pattern a single loop-owning instruction replaced 17 dispatches ([V8](https://v8.dev/blog/regexp-tier-up)).
- Expanding instructions before running them gave +74% to +146% in Chromium 145 on a cloud Xeon 8370C ([emu-core-bench](https://github.com/pappadf/emu-core-bench)). That test decoded raw PowerPC instructions, so a VM whose operands are already separate has captured part of that gain.

**Likely effect.** Fewer dispatches matter most when each one handles few glyphs. Loop-owning instructions gain more as runs grow.

**Size.** Ship compact instructions and expand them to fixed 8-byte entries at load. In the emulator test, 8-byte entries did about as well as 16-byte ones. Every fused opcode adds a handler, so admit one only when corpus counts justify it. Sharing one contextual matcher saved HarfRust about 52 KiB of native code and cost Nastaliq 6–8% ([PR #502](https://github.com/harfbuzz/harfrust/pull/502)). Under your size limit, share it.

**Exactness.** Low, provided the unfused program stays available as the reference. Fusion must preserve skipped glyphs, cursor movement and flags.

**Smallest experiment.** Count instruction pairs over the corpus, build the top three loop-owning instructions, and test on fonts held out from the count. Kill any opcode that saves under 3% on its target script or costs more than you would pay in Brotli bytes.

### 3. Add one automaton instruction that writes labels

**What it does.** A small state machine, stored in the font, walks the run and writes a label for each character, such as a joining form, a syllable boundary or a position within a syllable. General instructions then apply masks, reorder or insert by label. The runtime never learns that a label means "Arabic medial" or "Indic reph".

**Evidence.**

- HarfBuzz already compiles its Indic, Khmer, Myanmar and Universal Shaping Engine syllable grammars into tables walked by a small loop ([generator](https://github.com/harfbuzz/harfbuzz/blob/main/src/gen-ragel-artifacts.py)).
- Graphite is the closest structural precedent: an automaton finds candidate rules, and bytecode runs only on a match ([Pass.cpp](https://github.com/silnrsi/graphite/blob/master/src/Pass.cpp)).
- Apple's layout tables are state machines too. HarfBuzz's work on running them cut Lucida Grande from 14.6 to 5.9 ms ([NEWS](https://github.com/harfbuzz/harfbuzz/blob/main/NEWS)).

**Likely effect.** This ranks high for capability, not speed. It is how a new script can add no runtime bytes. Start with a plain table walk. A 16-state shuffle version ran at 3.93 against 0.60 bytes/ns on a 4 GHz Skylake, but reading the state at every step roughly halved that ([branchfree.org](https://branchfree.org/2018/05/25/say-hello-to-my-little-friend-sheng-a-small-but-fast-deterministic-finite-automaton/)), and shaping needs the state at every step.

**Size.** The handler is paid for once. Script facts move into the fonts, so every font for that script carries them. HarfBuzz's raw tables suggest the scale: 749 bytes for Arabic joining ([table](https://raw.githubusercontent.com/harfbuzz/harfbuzz/main/src/hb-ot-shaper-arabic-table.hh)) and 5,281 for the Universal Shaping Engine categories ([table](https://raw.githubusercontent.com/harfbuzz/harfbuzz/main/src/hb-ot-shaper-use-table.hh)). A baked font needs only the characters it covers.

**Exactness.** The machine itself can be proved equal to the reference grammar. Reordering, dotted-circle insertion and the stops between feature stages remain the hard parts.

**Smallest experiment.** Express Arabic joining and one Indic syllable grammar as font data using the same instruction. Kill or redesign it if either one needs an opcode that only that script uses.

### 4. Match contextual rules as bitsets

**What it does.** Each position relative to the cursor has a table from glyph class to a bitmap of the rules that accept that class there. ANDing the bitmaps leaves the matching rules, and the lowest set bit is the first in font order. This tests up to 128 rules at once and preserves "first match wins".

**Evidence.**

- One Gulzar lookup holds about 3,800 alternatives ([HarfBuzz study](https://docs.google.com/document/d/1hRd5oYQJLrt0JuwWhEJWi7wh_9rbaIJkX6IR9DW7rZQ/preview)).
- The nearest shaping result is a 64-bit summary per rule set, which cut two Nastaliq cases by **12.6% and 8.5%** and left other cases within about 2% ([HarfBuzz PR #6234](https://github.com/harfbuzz/harfbuzz/pull/6234)).
- Storing a glyph's class in the buffer gave up to 20% on Gulzar and Nastaliq ([NEWS](https://github.com/harfbuzz/harfbuzz/blob/main/NEWS)).
- The full bitset method comes from packet filtering, where it ran at about twice iptables' speed at 50 rules on a Xeon Gold 5120 ([Miano et al.](https://mbertrone.github.io/documents/21-Securing_Linux_with_a_Faster_and_Scalable_Iptables.pdf)). It has not been measured in shaping.

**Likely effect.** It should help Nastaliq-style fonts at any run length and do little for Latin.

**Size.** Derive the bitmaps lazily. A flat table for 3,800 rules would need about 480 bytes per class per position, so select a rule group by the current glyph first. For memory scale, HarfRust's fully compiled lookups used 35–254 KiB per font ([PR #463](https://github.com/harfbuzz/harfrust/pull/463)).

**Exactness.** Rule order is safe. Skipped marks and nested edits are not covered by the bitmap and need the ordinary path.

**Smallest experiment.** Convert Gulzar's largest lookup and compare it with a 64-bit summary alone. Keep the simpler summary unless full bitsets beat it by 5% or more.

### 5. Store numbers in columns that Brotli can compress

**What it does.** Instead of whole records, the font stores all first values, then all second values, and so on. Sorted columns store differences, and repeated values store run lengths. The runtime rebuilds fast lookup tables at load.

**Evidence (local, Brotli 11).**

| Data                         | Direct form                      | Column form                                 |
| ---------------------------- | -------------------------------- | ------------------------------------------- |
| 2,081 Unicode decompositions | 6,666 bytes as records           | **3,459 bytes** as difference-coded columns |
| Unicode general category     | 3,282 bytes as a two-stage table | **2,905 bytes** as run lengths plus values  |

Rebuilding the 4,144 category runs took 2.4 µs in V8 and 1.8 µs in JavaScriptCore. The published parallel is WOFF2's column transform for outlines, with a median saving of about 14% on Google Fonts files ([W3C list](https://lists.w3.org/Archives/Public/public-webfonts-wg/2024Apr/0006.html)).

**Likely effect.** No change to shaping speed after load. The local data was Unicode tables, not kerning or anchors, so the ratio may not carry over.

**Size.** One shared decoder serves every table. In a local module built from three Unicode crates, tables were 72–75% of the file, and moving from speed to smallest-size optimisation cut the compressed total by only 1.8%.

**Exactness.** Very low risk, because the round trip can be checked completely in the baker.

**Smallest experiment.** Re-encode advances, kerning and anchors for five fonts, then compress each _whole_ font file. Kill any transform whose saving across a typical page's fonts does not exceed its decoder size.

### 6. Cache results with the exact range they depended on

**What it does.** The cache stores a finished segment together with a record of how far outside it the program looked. It reuses the result only when the text, font, settings and that surrounding context all match.

**Evidence.** Open vSwitch remembers which input bits each decision examined, so one entry covers many inputs. Together with its other optimisations, throughput rose from 37,000 to 117,000 transactions/s ([NSDI'15](https://www.usenix.org/system/files/conference/nsdi15/nsdi15-paper-pfaff.pdf)). An informal test found HarfBuzz and CoreText about equally fast on one font, although WebKit showed 54× fewer shaping samples than Firefox. The tester concluded that WebKit simply shapes less ([Mozilla bug 2005283](https://bugzilla.mozilla.org/show_bug.cgi?id=2005283)).

**Likely effect.** A hit avoids shaping entirely, which suits repeated words, undo and unchanged animated text. A miss adds hashing and lookup, which could hurt edits of 6–23 characters. No hit rate has been measured.

**Size.** Little code. Memory is a fixed budget you choose.

**Exactness.** Do not cut segments at spaces and assume independence. In one HarfBuzz bug a leading space changed a later advance from 1135 to 1235 with no flag set ([issue 3824](https://github.com/harfbuzz/harfbuzz/issues/3824)). Record what the VM actually read instead of trusting output flags alone.

**Smallest experiment.** Log real editing, paste and animation sessions, then simulate the cache without building it. Kill it if hits do not save more than misses cost at your chosen memory limit.

### 7. Use SIMD only for dense, whole-run steps

**What it does.** One instruction classifies, tests or compacts the entire run in 16-byte blocks. Rule matching then runs as scalar code at the surviving positions.

**Evidence (local, V8, ns per run on the M4).**

| Step                               | Method               | 8 items  | 16 items | 32 items |
| ---------------------------------- | -------------------- | -------- | -------- | -------- |
| Is any glyph in these four ranges? | scalar               | 7.32     | 14.31    | 27.41    |
|                                    | SIMD                 | **1.40** | **2.67** | **5.21** |
| Remove deleted glyphs              | scalar               | 2.58     | 5.10     | 10.15    |
|                                    | SIMD                 | **1.12** | **1.80** | **3.26** |
| Two-stage table lookup             | scalar               | 3.45     | 6.48     | 12.63    |
|                                    | SIMD                 | 3.22     | 5.92     | 11.22    |
| Running sum of positions           | scalar, best layout  | **1.65** | **2.95** | **5.62** |
|                                    | SIMD, better version | 2.26     | 4.12     | 7.83     |

JavaScriptCore agreed on the first three steps but ran the running sum faster with SIMD, so that result depends on the engine.

**HarfBuzz's published SIMD attempts lost.** An eight-glyph AVX2 scan slowed shaping by up to 35% on Amiri ([PR #3657](https://github.com/harfbuzz/harfbuzz/pull/3657)). Vector search was twice as slow on Nastaliq ([PR #2065](https://github.com/harfbuzz/harfbuzz/pull/2065)). The local range test does not contradict this, because it timed one isolated step, not a shaper. Technique 1 also removes many of the scans that SIMD would speed up (inference).

**Likely effect.** Good for compaction and simple range tests, even at 8 items. Long runs benefit most. Avoid moving results between vector and scalar registers repeatedly, since each round trip costs roughly 4–5 ns on the M4.

**Size.** The entire local benchmark module, with scalar and SIMD versions, was 2,899 bytes after Brotli. The 4 KB compaction table can be generated at startup.

**Exactness.** Masks go stale after a rewrite. Scalar and SIMD paths must agree at every length and alignment.

**Smallest experiment.** Add SIMD compaction and one range scan behind a build switch, then time complete shaping calls. Kill each one unless it improves whole-call time in both V8 and JavaScriptCore.

### 8. Merge neighbouring rules only with proof

**What it does.** The baker combines rules that would run one after another into a single pass.

**Evidence.** Ordered rewrite rules with bounded context can be composed into one deterministic pass ([Roche & Schabes](https://aclanthology.org/J95-2004.pdf)). Their 1995 word tagger became about 22× faster and 2.2× larger on an HP720. Size can explode: 25 pronunciation rules produced 1,927 states and 213,408 transitions ([Mohri & Sproat](https://aclanthology.org/P96-1031.pdf)). No tool or prevalence figure for OpenType was found.

**Likely effect.** Unknown until the census shows how often it applies. Runtime size barely changes, but fonts can grow.

**Exactness.** OpenType requires each lookup to see the previous one's complete output ([OpenType specification](https://learn.microsoft.com/en-us/typography/opentype/spec/chapter2)). A merge is safe only if neither rule can feed, block or shift the other, and if skip rules, stages and flags also agree.

**Smallest experiment.** Count safe pairs first. Start with runs of single substitutions on disjoint glyphs, and with single substitutions nested in a parent rule. Stop if fewer than about 10% of executed instructions disappear.

## Techniques to avoid

| Avoid                                                            | Reason                                                                                                                                                                                                                                                         |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Tail-call dispatch**                                           | It ships in all three browsers, but availability is not speed. See the note below                                                                                                                                                                              |
| **SIMD binary search, or vectorising the existing glyph filter** | Both lost in HarfBuzz ([#2065](https://github.com/harfbuzz/harfbuzz/pull/2065), [#3657](https://github.com/harfbuzz/harfbuzz/pull/3657))                                                                                                                       |
| **Generating WebAssembly in the browser**                        | Compiling cost roughly 0.1–1 ms per small module in two projects ([v86 fork](https://github.com/portlandhodl/v86_64/pull/4), [ppc-rs](https://github.com/benletchford/ppc-rs/pull/133)). Short edits cannot repay that, and the generator uses download budget |
| **Compiling each font's program to WebAssembly offline**         | One such tool averaged 2.17× on JavaScript, but its module grew from 8 to 52 MiB ([weval](https://arxiv.org/pdf/2411.10559)). It would also put code in fonts                                                                                                  |
| **One fully merged state machine per font**                      | State explosion. A compiled state cache for Apple tables used 88–152 KiB and was reverted ([HarfRust PR #475](https://github.com/harfbuzz/harfrust/pull/475))                                                                                                  |
| **Following all automaton states in parallel**                   | It gained up to 3× on one core, but on long inputs ([Mytkowicz et al.](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/asplos302-mytkowicz.pdf)). Runs of 8–32 glyphs are too short (inference)                                            |
| **Decision trees over glyph ranges**                             | Overlapping rules are copied, by 2,000–10,000× in one packet-filter study ([EffiCuts](https://www.cs.uic.edu/~balajee//papers/efficuts.pdf))                                                                                                                   |
| **An index from every glyph to every rule table**                | It paid only with at least four tables and rows at most half full ([PR #463 commits](https://github.com/harfbuzz/harfrust/pull/463/commits))                                                                                                                   |
| **Minimal perfect hashing**                                      | Published gains concern hundreds of millions of keys ([PtrHash](https://arxiv.org/html/2502.15539v2)). Small tables still need the key check                                                                                                                   |
| **Relaxed SIMD as the baseline**                                 | It reached Safari only on 14 December 2026 ([Safari 27.3](https://developer.apple.com/documentation/safari-release-notes/safari-27_3-release-notes.md)). One such opcode makes the whole module fail on older engines                                          |

**The tail-call conflict.** One note observes that a threaded loop is now possible without a fallback; another recommends a switch. Both are right, because they answer different questions. On an M1 Max, a switch-style VM beat tail calls in Firefox (264 against 311 ms), Chrome (244 against 905) and Wasmtime (128 against 595), while tail calls won in native code ([Keeter](https://www.mattkeeter.com/blog/2026-04-05-tailcall/)). A separate V8 test found tail calls 16–59% slower than a switch ([emu-core-bench](https://github.com/pappadf/emu-core-bench)). An older 2023 toy test favoured tail calls by about 12% ([Python forum](https://discuss.python.org/t/interpreter-dispatch-and-performance-on-webassembly/27246)). **Use one function with a dense switch.** Safari has not been measured, so a clear win there would reopen the question.

## Checking exactness and learning hidden behaviour

**Name one target.** "Exact" needs a pinned revision. When equivalent revisions were compared, HarfRust and HarfBuzz matched on all 1,938 Wikipedia text/font pairs and all 6,780 test-suite calls. Against the HarfBuzz 15.2.0 release, 55 calls differed, three of them only in flags ([HarfRust issue 288](https://github.com/harfbuzz/harfrust/issues/288)). Pin a HarfRust version and its matching HarfBuzz commit, and use the second to check the first.

**Prove the parts that can be proved.** These methods are the notes' inference, supported by general results on automata and compiler checking.

| Part                                      | Check                                                        | Strength               |
| ----------------------------------------- | ------------------------------------------------------------ | ---------------------- |
| Class maps and coverage                   | Try all 65,536 glyph ids                                     | Complete               |
| Class kerning                             | Try every class pair, plus the class map                     | Complete               |
| Syllable and joining machines             | Compare the two automata directly                            | Complete               |
| Fused or SIMD instructions                | Compare with the unfused program on bounded symbolic buffers | Up to the stated bound |
| Nested rules, reordering, mark attachment | Compare with the reference on generated and real text        | Evidence only          |

Run the baker's output against the unfused program for each font. Checking each result is easier than proving the baker correct. It follows the approach of Alive2, whose authors warn that a bounded check misses failures needing more loop iterations ([Alive2](https://www-old.cs.utah.edu/~regehr/alive2-pldi21.pdf)).

**Test for hidden state.** HarfBuzz's own verifier has gaps: it reports success without testing when clusters are not in order, and it ignores flag mismatches ([source](https://raw.githubusercontent.com/harfbuzz/harfbuzz/main/src/hb-buffer-verify.cc)). Your harness should therefore:

- compare flags directly
- vary the text on both sides of a segment
- test lengths around 8, 16, 32 and 64
- run cold, warm and reused buffers
- place glyphs at ids near powers of two

The last check matters because a real HarfBuzz cache bug affected only glyph ids 32512–32767 in one table format ([issue 6418](https://github.com/harfbuzz/harfbuzz/issues/6418)). A debug build that records every glyph read can also check the break and concat flags against what the program actually examined.

**Observe closed engines with tiny fonts.** Build a font that asks one question and gives each possible hidden decision a different visible glyph or advance. This method has recent proof: small test fonts showed that CoreText's kerning stack behaves as an eight-slot circular history, contrary to Apple's written rules, and the result was checked on 35 cases ([HarfBuzz PR #6540](https://github.com/harfbuzz/harfbuzz/pull/6540)). To find fallbacks, remove one font capability at a time and compare the output. For broad coverage, large word lists worked well: HarfBuzz cut Devanagari differences from Windows 7's shaper from 35% to 0.08% in three days ([2012 report](https://lists.freedesktop.org/archives/harfbuzz/2012-May/001972.html)).

**Learn only small, isolated machines.** Automaton learning needed roughly _k·n_ to _4·k·n_ queries for machines of up to 66 states, where _k_ is the number of inputs and _n_ the number of states ([L#](https://arxiv.org/pdf/2107.05419)). Testing the result dominates the cost. The guarantee is conditional: the learned machine is right, or the real one has more states than the test allowed for ([CacheQuery](https://arxiv.org/pdf/1912.09770)). Use character classes, not raw characters, and ask narrow questions such as "is there a syllable boundary here?". No published use on a text shaper was found. Learning rules from ordinary text alone is a poor substitute: a three-state rule came out with 19–257 states ([Gildea & Jurafsky](https://aclanthology.org/J96-4003.pdf)).

**Licence caveats, not legal advice.** Both the [macOS 27 licence](https://www.apple.com/legal/sla/docs/macOS27.pdf) and the [Windows 11 OEM terms](<https://www.microsoft.com/content/dam/microsoft/usetm/documents/windows/11/oem-(pre-installed)/Useterms_OEM_Windows_11_EnglishGreatBritain.pdf>) restrict reverse engineering, with exceptions where law permits. The notes could not settle whether input/output testing counts. They considered public APIs on a licensed machine, with your own fonts and strings, to be lower-risk practice. Running Microsoft's libraries outside Windows raises further terms, so have a lawyer review that before doing it. Only one regional Windows text was read, and publishing speed comparisons may be treated differently from publishing correctness results.

## Open questions

1. **What does "exact" mean for unsafe-to-concat?** The reference's flags can change with its own filters. Decide whether to match the pinned revision bit for bit or to define a stricter rule, and whether every call needs the flag. This decides how much of technique 1 you can use.
2. **What about the reference's limits and bugs?** HarfBuzz stops after an operation budget and caps nesting at 64 ([hb-limits.hh](https://github.com/harfbuzz/harfbuzz/blob/main/src/hb-limits.hh)). A program that does less work will reach such limits at different points.
3. **How many rules are really live at 8–32 glyphs?** No source gives this by script, and it determines the value of techniques 1, 4 and 7.
4. **Do most fonts fit in 256 glyph classes?** One-byte classes keep every later table small. Fonts that exceed this need a second map for some rule groups.
5. **How often can neighbouring rules be merged?** No published measurement exists.
6. **Do the engine results hold in Safari, Firefox and on x86?** The notes have no Safari dispatch figure, and every local timing comes from one Apple chip.
7. **What does load-time expansion cost in WebAssembly?** HarfRust's 0.2–1 ms per face is native. If yours is higher, expand each instruction on first use.

## Conclusion

The font as a program and the fast VM are the same idea. Every technique near the top moves a decision from the runtime to the baker, or lets the runtime prove that a decision is unnecessary. The scarce resource is therefore the general instruction set, not the speed of the interpreter loop. The strongest test of that set is whether Arabic joining and an Indic syllable grammar can share the same instructions.

Build in this order: the census and a comparison harness that checks flags, then first-glyph skipping, then the label-writing automaton. The column encoder can proceed separately, since it touches neither speed nor shaping logic. Settle the unsafe-to-concat question before adding the second-glyph test, because retrofitting exact flags onto a faster program could erase its gain.
