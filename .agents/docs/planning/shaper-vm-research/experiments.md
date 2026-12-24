---
type: Research Note
title: 'Shaper VM experiment log'
description: 'Every idea tried on the shaper VM, with its hypothesis, setup, result and decision, kept or dropped.'
status: draft
---

# Shaper VM experiment log

The goal is a shaper small and fast enough that web apps need not ship HarfBuzz or Skia for text, with results others can
check. Failures stay here: they are findings too.

An entry is complete when someone else could rerun it. Give the commit before and after, the exact command, machine and
engine, fonts and text, and p10, median and p90. Compare against the VM before the change, vendored HarfRust and current
upstream HarfRust. Never multiply gains from separate entries.

## Entry form

- **Idea and source:** what is tried, and the research note it comes from.
- **Prediction:** the number expected, written before measuring, and the result that would end the experiment.
- **Exactness:** cases, seeds and fonts, with differences.
- **Speed:** 8, 16, 32 and 512 units, and a whole run.
- **Bytes:** VM core, baked Inter, Amiri and one Devanagari font, compressed; memory built at load.
- **Decision:** kept, dropped or postponed, and why.

## Ideas to resolve

| Idea                                                         | Note                                            | State     |
| ------------------------------------------------------------ | ----------------------------------------------- | --------- |
| Instruction set with no script, feature or lookup-type names | [VM design](vm-design.md)                       | in work   |
| Fused first load: glyph, class, triggers, advance            | [VM design](vm-design.md)                       | postponed |
| Instructions that own a whole loop                           | [VM design](vm-design.md)                       | postponed |
| Shrinking the program to what a run can trigger              | [VM design](vm-design.md)                       | postponed |
| Pre-decoded fixed-width instructions                         | [VM design](vm-design.md)                       | postponed |
| Bit-vector rule matching, 128 rules per register             | [Parallel matching](parallel-matching.md)       | postponed |
| Shuffle-stepped automata of up to 16 states                  | [Parallel matching](parallel-matching.md)       | postponed |
| Merging contextual rules inside one lookup                   | [Font engines](font-engines.md)                 | postponed |
| Merging across lookups, with proof                           | [Parallel matching](parallel-matching.md)       | postponed |
| Skipping by possible second glyph                            | [Font engines](font-engines.md)                 | postponed |
| Narrow class lanes with SIMD block tests                     | [Wasm SIMD](wasm-simd-tables.md)                | postponed |
| SIMD left-packing after deletions                            | [Wasm SIMD](wasm-simd-tables.md)                | postponed |
| Matching in parallel, committing in order                    | [Parallel matching](parallel-matching.md)       | postponed |
| Separate segments solved side by side                        | [Parallel matching](parallel-matching.md)       | postponed |
| Pair results remembered                                      | [Font engines](font-engines.md)                 | postponed |
| Automaton states built as text needs them                    | [Parallel matching](parallel-matching.md)       | postponed |
| Finished spans reused                                        | [Font engines](font-engines.md)                 | postponed |
| Unicode data as run lengths and values                       | [Wasm SIMD](wasm-simd-tables.md)                | postponed |
| Subprograms shared between fonts                             | [VM design](vm-design.md)                       | postponed |
| Compiled programs proved equal to their rules                | [Indirect observation](indirect-observation.md) | postponed |
| Skipping a step whose feature no glyph of the run has        | entry 1                                         | postponed |
| Triggers derived at load instead of shipped                  | entry 1                                         | postponed |

### What ends each one

From the [report](report.md), set before any measurement:

- **Skipping instructions.** The row of possible second glyphs goes if the flags it loses cost more to restore than it
  saves.
- **Fusion and superinstructions.** An opcode goes when it saves under 3% on the script it is for, on fonts held out from
  the count that chose it, or costs more Brotli bytes than that is worth.
- **One automaton that writes labels.** Part of completeness, not speed. It is redesigned if joining or one syllable
  grammar needs an instruction only it uses.
- **Rules as bit sets.** Kept only if it beats a 64-bit summary of the rules by 5% on Gulzar's largest lookup.
- **Columns for Brotli.** A transform goes when its saving over a page's fonts does not exceed its decoder. Whole files are
  compared, not sections.
- **Caches.** Simulated first on logged sessions, and dropped unless hits save more than misses cost at the memory limit.
- **SIMD.** Each use goes unless it improves whole calls in both V8 and JavaScriptCore.
- **Merging across lookups.** Stops when fewer than about 10% of the instructions run disappear.

Postponed on 2026-12-22: completeness and correctness come first. See the gate in the [brief](../shaper-vm-brief.md).

## Entry 1: where the time goes (Phase A)

- **Commit:** 9b9e362a6. Machine: Apple M4, macOS 25.6, Node 24.18 (V8), thread CPU time.
- **Command:** in `packages/glyph/rust/shaper-vm`, apply `bench/profile/profile.patch` to that commit, build with
  `node bench/build.mjs program`, take the stage names from `cargo run --release --features compiler --example prof`,
  then run `bench/profile/stages.mjs`. The patch adds checkpoints: the same text is shaped again and again, each time
  stopping one stage later, and the differences are the stages. `sections.mjs` splits a baked font, `funcs.mjs` a module.
- **Texts:** 15,000 units each: the 7-character ASCII frame, Inter prose, Amiri prose, and Hindi in Noto Sans Devanagari
  under the default script, whose features that font does not use, so nothing but the character path runs.

Nanoseconds a unit in windows of 8 and 512 units, p15 of 25 rounds:

| Stage                                   | Frame       | Inter prose | Amiri prose | Devanagari  |
| --------------------------------------- | ----------- | ----------- | ----------- | ----------- |
| Load: decode, map, properties, clusters | 2.0 / 0.9   | 2.0 / 0.9   | 35.8 / 34.0 | 33.8 / 31.7 |
| Fill trigger lanes                      | 3.2 / 1.2   | 2.8 / 1.1   | 7.7 / 2.4   | none        |
| Single substitution                     | 4.1 / 2.7   | 2.9 / 1.6   | 2.6 / 1.9   | none        |
| Contextual rules and ligatures          | 168 / 150.5 | 52.3 / 40.0 | 127 / 95.6  | none        |
| One to many                             | none        | none        | 17.0 / 13.9 | none        |
| Pairs                                   | 11.1 / 8.7  | 12.1 / 9.9  | 2.7 / 2.5   | none        |
| Marks                                   | 0.7 / 0     | 0 / 0       | 15.8 / 12.9 | none        |
| Settle, flags, output                   | 4.0 / 2.5   | 3.3 / 2.1   | 7.4 / 8.0   | 4.1 / 3.1   |
| Total                                   | 195 / 167   | 76 / 55     | 218 / 172   | 39 / 35     |

A changing picture in characters (`inter animation` in `bench/time.mjs`) takes 319 / 298 ns, more than the frame that
repeats seven characters.

- **Lower bound.** Decoding, mapping, advances and output lanes alone, with no properties or flags: 2.3 / 0.9 ns.
- **Work.** Frame: 6.1 visits, 12 rules tried and 1.3 changes a unit. Prose: 2.1, 4.5 and 0.95. Amiri: 3.7, 6.0 and 1.0.
  83 to 91% of the steps run over a window change nothing in it.
- **One lookup dominates the frame.** `calt` operation 31 takes 124 of 167 ns: it tries 20 one-rule sets at each visit.
- **Visits that cannot match.** In the frame 11 steps of features that are off visit two glyphs in seven each, 16 ns.
- **Candidates are dense in the frame.** Steps by blocks of 16 glyphs with a candidate: frame 53%, prose 28%, Amiri 27%.
- **How parallel.** Shares of the time at 512 units that read each position alone / its neighbour / carry state: frame
  4% / 5% / 91%, prose 9% / 18% / 73%, Amiri 22% / 2% / 76%. So a block test alone cannot give much on any of them;
  the contextual rules have to get cheaper.
- **Independence over 411 fonts.** 164 have contextual or ligature lookups, 1,947 in all. In 549 no output can change what
  the lookup's own later matches see behind them. 1,032 of 3,362 neighbouring pairs of substitution lookups, in 125
  fonts, can be proved safe to run in one pass by the sets their rules test.
- **Function sizes** (raw wasm): the main loop with text loading 22.8 kB, other operations 12.9 kB, program loading 22 kB,
  marks 2.5 kB, kern machines 2.6 kB.

Bytes of baked fonts, Brotli by section on its own (sections do not add up to the whole):

| Section                | Inter  | Amiri   | Noto Sans Devanagari |
| ---------------------- | ------ | ------- | -------------------- |
| Rules and their starts | 2,701  | 2,134   | 0                    |
| Substitution maps      | 1,805  | 3,454   | 0                    |
| Anchors                | 3,669  | 11,844  | 0                    |
| Kerning                | 7,614  | 2,475   | 14                   |
| Glyph classes and sets | 1,902  | 2,674   | 126                  |
| Triggers               | 691    | 1,176   | 0                    |
| Glyph map              | 2,524  | 462     | 106                  |
| Advances and metrics   | 2,100  | 3,511   | 708                  |
| Features, scripts      | 869    | 968     | 497                  |
| **Whole, Brotli**      | 23,290 | 28,383  | 1,429                |
| **Whole, raw**         | 91,684 | 116,688 | 4,545                |

Devanagari's own rules are missing from its column because its shaper is not built yet. Triggers follow from the
rules, so they can go.

- **Ranked by what they can save at 512 units:** contextual rules tried together (up to 145 ns of the frame, 35 of prose,
  85 of Amiri); character properties fused into the first load for text off the plain path (up to 30 ns of Amiri and
  Devanagari); steps of absent features (16 ns of the frame); pairs (9 ns); one-to-many (12 ns of Amiri); marks (12 ns of
  Amiri); trigger fill, flags and output together (4 ns).
- **Against HarfRust** (p10, 8 / 16 / 32 / 512 units):

| Text        | Vendored 0.12.0       | Release 0.16.2        | Program               |
| ----------- | --------------------- | --------------------- | --------------------- |
| Frame       | 630 / 595 / 577 / 559 | 554 / 532 / 518 / 494 | 195 / 182 / 176 / 166 |
| Animation   | 955 / 930 / 929 / 899 | 845 / 854 / 839 / 837 | 319 / 312 / 309 / 298 |
| Inter prose | 276 / 259 / 246 / 231 | 242 / 226 / 215 / 201 | 79 / 71 / 67 / 57     |
| Amiri prose | 506 / 479 / 467 / 415 | 481 / 456 / 448 / 396 | 215 / 196 / 191 / 172 |

The release shapes all four texts slightly differently from the vendored fork, with Apple's tables and its own flags;
those differences are to be classed under the gate.

## Designs waiting for the gate

- **Rules tried together.** Flatten the rules a glyph class starts, 64 to a word in the order they are tried. For each
  distance around the glyph keep the distinct sets its rules test there, each with a word of the rules it lets through;
  AND the words, and the lowest bit left is the rule. Two more words a distance say which rules mark the text when they
  fail there, so the flags come from the same pass. Glyphs passed over are skipped while gathering the window, so
  distances stay fixed. Joiners, differing features and parts of ligatures fall back to the plain walk. Prediction, before
  measuring: operation 31 from 124 to under 30 ns, the frame under 75, Amiri under 130. It ends if the first shape on a
  freshly loaded font gets slower or Amiri gains less than 10%.

## Script behaviour linked into fonts, and the general machine's cost

- **Question.** Does a page pay less when each font carries the script behaviour it needs instead of sharing a library?
- **Prediction.** Linking wins for a few fonts and loses for many syllabic ones.
- **Sizes**, Brotli bytes, Unicode 17 data. _Bare_ is a font without behaviour, to go with a shared library of 11,246.
  _Covered_ links scripts the font has characters of; for measuring, scripts that are not finished were linked too.

| Font                     |   Bare | Covered |
| ------------------------ | -----: | ------: |
| Inter                    | 22,846 |  23,074 |
| Amiri                    | 28,193 |  28,819 |
| Noto Sans Devanagari     |  9,828 |  14,802 |
| Noto Sans Javanese       |  5,809 |   9,297 |
| Noto Serif Balinese      |  2,217 |   5,866 |
| Noto Sans CJK JP         | 97,570 |  98,227 |
| Apple SD Gothic Neo (KR) | 20,168 |  21,044 |

The first four and the Japanese one on a page: 174,219 linked, 175,492 shared. The core drops from 56,964 to 44,535.

- **Correction.** Covered is not exact. HarfRust picks the shaper by the script of the text, so text of a script the font
  lacks still gets joined, reordered and composed. 1,000 random texts a script: Inter differed for Arabic, Hebrew, Thai,
  Lao, Hangul and Khmer; fonts that list neither `DFLT` nor `latn` differed for all syllabic scripts too. Only missing
  glyphs were concerned, but the output must be the same.
- **Kept.** Each font links what HarfRust would use with it for any script. With all scripts on that is about 26.3 kB for
  Inter. Sharing identical parts between loaded fonts was dropped by the user: a part loads in 3 to 43 microseconds and
  takes 26 kB at most.
- **Speed of the general machine** (`705f61b51`) against `ad0c44b34`: Node 24, WebAssembly, p10 of 25 rounds, load average
  about 50, so rough. To be repeated on a quiet machine.

| Text        | Before, 8 / 16 / 32 / 512 | After                 |
| ----------- | ------------------------- | --------------------- |
| Frame       | 198 / 184 / 179 / 168     | 210 / 195 / 187 / 172 |
| Animation   | 328 / 326 / 315 / 306     | 338 / 333 / 324 / 310 |
| Inter prose | 80 / 72 / 69 / 59         | 86 / 77 / 73 / 65     |
| Amiri prose | 221 / 202 / 196 / 177     | 279 / 249 / 239 / 213 |

The Arabic loss of 17 to 21% comes with joining run by a general automaton. Accepted until the gate.
