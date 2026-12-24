---
type: Plan
title: 'Shaper VM brief'
description: 'What the owner asked for, the design, and the measurements so far, for the font bytecode VM aimed at 0.3.0.'
status: draft
---

# Shaper VM brief

## What the owner asked for

In Justin's words:

- "building a shaper bytecode VM and trying out baker into a compiler from HarfRust, then we only ship the VM and the
  baker still stays optional in a worker"
- "fast and small shaping and editing with the full quality and feature set of HarfRust but baked to bytecode"
- "I asked for full compatibility"
- "we want it to build the fast as hell thing not just a copy of what we have now"
- On the first attempt, a HarfRust port over baked tables: "total failure then, we want a VM [...] we need the VM,
  nothing else will do"
- On a VM that re-encodes OpenType: "I don't just want HarfRust translated into a shity VM, I want the revolutionary SIMD
  accelerated 2026 edition of harfrust that ships none of it's code wile still providing all the features of a shaper.
  Maybe we need to think about parallel op codes, or other VM tricks that let us bring the cost down further, while
  adding capability that is missing."
- On what a font program is: "What would be really legit is if our font programs could just express features they needed
  when they baked without needing a VM that is mapping the features of arabic into arabi shaped functions and opcodes
  [...] fonts that turn into programs of shaping not just a lazy function caller."
- On old state: "we just won't rollback anymore we will throw an error done and done"

It ships in 0.3.0 if it works out. Not wanted: CRDT, multiplayer, edit history.

## What counts as the VM

1. The compiler does everything that depends only on the font. The runtime links no font parser, plan builder, feature
   collector or lookup sorter.
2. The font is a program: an ordered list of a few operation kinds over dense glyph classes. The machine is a loop
   over that program.
3. Script logic (joining, syllables, reordering, normalization) is data run by a generic interpreter, not one Rust file
   per script.
4. No runtime code is copied or translated from HarfRust or HarfBuzz. HarfBuzz 15.2.0 is the oracle.

5. A baked font is a complete shaping program. The compiler links the font's rules and the script's behaviour into one
   instruction stream. The runtime is a general machine over sequences of symbols: it knows no script, no OpenType
   lookup type and no named feature, and an automated check over its source says so.
6. Once the machine is frozen, adding a script changes no runtime bytes, and a font pays only for the scripts it
   covers.
7. Programs are untrusted. They are checked when loaded, so that none reads out of bounds or runs forever, and one of
   another format version is refused with an error.
8. No big tables. A font ships the smallest description of its behaviour, as instructions. Data that only makes matching
   faster (bit rows, dense class matrices, trigger lanes) is never shipped: it is derived when the program loads, or
   built for the classes and rules a text uses, and its memory and build time are reported. A single 8-unit edit on a
   freshly loaded font must not get slower for it.
9. Only irreducible data stays data: the font's own numbers (glyph map, advances, kerning values, anchors) and Unicode
   facts that cannot be computed. The compiler keeps looking for structure there: runs and constant offsets, class rules
   for glyph lists, kerning as class pairs with exceptions and shared rows, shared anchors, and one parameterised
   instruction for a family of rules that differ in one class.
10. A baked font does not grow for speed without Justin's agreement. Bytes of instructions, of numbers and of the rest
    are reported for Inter, Amiri and a Devanagari font, raw and compressed.

A faster or smaller port does not count, even if it beats every number below.

## Design

- **Compiler:** resolves cmap, classes, feature and lookup order, kerning matrices or sparse rows, ligature tries,
  contextual rules, anchors, variation regions and deltas, and AAT state machines. It chooses the encoding per table by
  measured size and speed.
- **Plans:** baked operation lists with feature bits per script and language. User features and ranges only set masks.
- **Triggers:** each glyph class says which operations can start there, so most positions cost one load and a test.
- **Fusion:** OpenType lookups run in order over the whole buffer. Merge passes only where the compiler proves they
  cannot affect each other.
- **Flags:** `unsafe_to_break`, `unsafe_to_concat` and the beyond-pairs flag are part of the output. Rules that examine
  text without matching still set them, so they are baked too.
- **Buffer:** compact records, caller-owned output lanes, no allocation once warm.
- **SIMD:** where a measurement supports it. Candidates are cmap and trigger lookup for a block of text, skipping blocks
  with no triggers, and applying variation deltas.
- **Loading:** a small core first, with script data and rarer operations loaded when a font or text needs them.
- **Unbaked fonts:** the compiler runs in an optional worker and produces the same format.

## Instruction set and extension points

As of the commit that added this section. Constants are in `src/program/wire.rs`, which wins where this disagrees.

### What ships

- **The machine**, `src/program`, in wasm. It knows no script and no feature.
- **The font program**, a whole program for one font: `Program::new(bytes)`. The compiler links in the character
  categories, automata, lookup tables, steps and styles that HarfRust would use with this font, for any script of the
  text and not only for those the font covers. Their sources are `compiler/program/library.rs` and
  `compiler/program/steps/*.step`. A program depends on the version of the instruction set and on nothing else. All
  loading and shaping errors are `program::Error`; nothing falls back.

By default a program carries behaviour and character data only for the scripts the font has letters for, and for common
and inherited characters. A font of all scripts is an option of the compiler. Text of a script a font does not carry is
shaped as common characters, and what no font in the stack can show is drawn with one missing glyph for the whole
engine.

It is a stream of LEB128 numbers. `Out` writes them (`num`, `signed`, `all`, `ascending`, `deltas`) and `Reader`
reads them back in the same order (`num`, `count`, `all`, `ascending`, `deltas`, `runs`). `count` refuses a length
longer than what is left, so no length can ask for more memory than the file has bytes.

### Font sections, in order

Version; glyph count, glyph classes and how often they repeat; class of each glyph; facts (em, line
metrics, carets); advances; vertical advances and origins; glyph boxes; character map; variation sequences; glyph
sets; kerning; operations; rules by class; triggers; the legacy `kern` table; features; systems; setups; scripts; categories;
automata; lookup tables; steps; styles.

**To add a section**, write it in `compiler/program/mod.rs::lower` and read it in `load.rs::Program::font` at the same
place, before `features`, starting with a count so that a font without it costs one byte. Raise `VERSION`. There is no
support for older versions.

### Operations

One pass over the run each, with the set of glyphs it passes over and _triggers_: which classes can start it and which
can follow. A position no trigger allows is never visited.

| Operation                                            | Operands after the set passed over                                                                      |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `SINGLE`                                             | glyphs, what each becomes                                                                               |
| `ALTERNATE`, `MULTIPLE`                              | glyphs, lengths, lists; one of the list by feature value, or all of it                                  |
| `MATCH`                                              | rule sets: input, lookahead and backtrack as glyph sets, then a ligature or operations to run at places |
| `REVERSE`                                            | rules of backtrack, lookahead, glyphs and what each becomes, from the end                               |
| `POSITION`                                           | glyphs, value of each                                                                                   |
| `PAIR`, `PAIR_BOTH`, `KERN`                          | first glyphs and their row of values by second class, with exceptions                                   |
| `CURSIVE`, `MARK_BASE`, `MARK_LIGATURE`, `MARK_MARK` | glyphs, attachment classes, points                                                                      |
| `KERN_STATES`                                        | glyph classes, entries of an automaton with values; to be replaced, below                               |

These names still follow the font tables they came from. They are to be renamed or merged by what they do before the
gate; do not add more of their kind.

### Steps

Small programs that run between operations, over any records of the run. `SHAPES` in `wire.rs` gives the operands of all
43 instructions and `script.rs` runs them.

| Group     | Instructions                                                                                                   |
| --------- | -------------------------------------------------------------------------------------------------------------- |
| Control   | `END`, `JUMP`, `IF_EQUAL`, `IF_OTHER`, `IF_LESS`, `IF_AT_MOST`, `IF_IN`, `IF_OUT`                              |
| Values    | `LOAD`, `MOVE`, `ADD` to `WITHOUT` (arithmetic, bits, minimum, maximum)                                        |
| Records   | `GET`, `PUT` of a field; `FIRST`, `LAST` place in a range whose field passes a test                            |
| Changes   | `ROTATE`, `TURN`, `INSERT`, `REMOVE`, `MERGE`, `MERGE_GRAPHEME`, `UNSAFE_TO_BREAK`                             |
| Labels    | `CLASSIFY` by a category table, `SCAN` with an automaton, `SELECT` features by label, `FORGET`                 |
| Questions | `MASK`, `WOULD` a feature apply, `LOOKUP` in a table, `GLYPH_OF`, `ADVANCE_OF`, `AROUND` the run, `PROPERTIES` |

They are written in the language of `compiler/program/steps.rs`. Loading checks every operand and jump. A step that
runs for too long is `Error::Endless`.

### Automata

One table layout for every state machine:

- a class for each symbol (character category or glyph), `PAST` for one that is looked past;
- a cell for each state and class, which is the number of an edge; equal edges are stored once;
- edges of three words: next state (0 is dead, 1 the start), flags, and one operand.

Flags common to all: `STAY` reads the same symbol again, `CUTS` makes the place before it unsafe to break. `SCAN` adds
`ACCEPTS`, `LINKS`, `WAITS` and `REACHES`, and its operand is two labels. A font's machine takes the operand as the place
of an action list.

Where the VM, HarfBuzz and HarfRust differ is in [a record of its own](shaper-vm-reference-defects.md).

### Work and memory

A run has two limits, and each has an error of its own.

- **Work:** 4,096 records looked at for each UTF-16 unit, at least 65,536. Steps, passes and rules draw on it.
  `Error::Endless`. What a real text costs grows with its length alone: `Run` is one array with a gap, and steps insert
  and remove records at the gap.
- **Glyphs:** 256 for each unit, at least 98,304 and at most 1,048,576. `Error::TooLong`. HarfBuzz allows 512 for each
  unit or 65,536, but looks only when its buffer grows, and so shapes 65,538. `kerx-attachment-overflow.ttf` needs that:
  it makes 32,768 glyphs of every soft hyphen. A record takes 44 bytes and arrays can have twice the room they need, so
  a run takes at most 92 MB, 8.7 MB where the text has up to 384 units, and 23 MB up to 1,024. Noto Sans Duployan
  makes 132 glyphs of a repeated U+1BC18. The most measured is 54 MB, in
  `TestGSUBThree.ttf`.
- **A state machine that stays:** one that reads the same glyph 65,536 times ends in `Error::Endless` at once.

### Decisions on requests so far

1. **`KERN_STATES` becomes a general `MACHINE` operation**, with a stack of places, an accumulator and action lists. Built
   on the `aat` branch, as a new file `src/program/automaton.rs`. Actions are named for what they do to records.
2. **`SCAN` stays separate** and shares the layout, the loader and the check.
3. **One work budget for a run**, drawn on by operations, steps and machines, in the core. Running out is
   `Error::Endless`. Texts that reach HarfRust's own limit are listed, not imitated.
4. **A deleted record** is one with glyph `0xFFFF` and a class of its own that is in no set, so no trigger or rule sees it
   and normal text pays nothing. Only fonts whose operations delete late have the class. It is dropped after positioning.
5. **A gate by cluster range** is a list of ranges on a plan's step, looked at once a pass and not per record.

### Numbers that depend on the axis position

The rules for the `variable` branch, which builds this. Nothing here exists yet.

- A number in a program is its value at the default position. A _variation section_ lists the lanes that vary (advances,
  origins, pair values, points, metrics) and for each of their numbers a delta set, or none.
- `Program::set_position(&mut self, coordinates)` evaluates the regions once and rewrites those lanes in place from the
  defaults and deltas, rounding each number as HarfRust does. The machine never sees coordinates, so shaping at any
  position costs what the default does. No earlier position is kept. Two positions at once are two programs.
- Rules that depend on position are conditions on a system: systems are listed per condition, and `Plan::new` picks by the
  program's position. A plan made at a position that picks otherwise is an error when used, not a wrong result.

### What may be called

- **Compiler:** `Out`, `Pool`, `partition`, `Lowering::add` and `ignored` for glyph sets, `Trigger`, `Set`. A new operation
  returns its triggers from `lower` as the others do.
- **Runtime:** in `record.rs`, `Run::{seek, open, delete, finish_pass, merge, unsafe_to_break, unsafe_to_concat}` while
  substituting, `Run::positions` after. Do not write flags directly.
- **Changes to `src/program`** come to the core as a described need or a small commit. They must name no format, script
  or feature, and cost text that does not use them nothing measurable.

## Compatibility target

All GSUB and GPOS lookups, GDEF, every form of legacy `kern`, vertical text, feature ranges, every HarfRust script
shaper, variable fonts (including FeatureVariations, HVAR and gvar-only advances) and AAT (`morx`, `kerx`, `ankr`,
`trak`). Until a piece is exact, refuse the font or script; never approximate or silently ignore a table.

## Measurements so far

Sizes are Brotli unless noted.

| Fact                                        | Value                                                       |
| ------------------------------------------- | ----------------------------------------------------------- |
| Shipped shaper today                        | 424.6 kB                                                    |
| Same, with all HarfRust shaping stubbed out | 314.6 kB, so 110 kB is the most shaping can save            |
| Script-specific shapers inside that 110 kB  | 31.4 kB, of which Indic, USE, Khmer and Myanmar are 24.3 kB |
| Port (rejected): engine, all scripts        | 396.4 kB                                                    |
| Port: core alone / syllabic part            | about 60 kB / about 20 kB                                   |
| Port: speed against HarfRust                | about 1.2x on Inter, level on Amiri                         |
| Port: Inter shaping data                    | 46.5 kB to 35.0 kB                                          |

- **Animated text is where shaping speed shows.** On 2026-11-22 shaping was 59% of CPU time in the ASCII frame (2,880
  glyphs, Inter), mostly Inter's chained-context lookups. In edits it was 3-6%.
- **Edits shape tiny windows.** The flat layout engine on `spike/flat-engine` reshapes 6-23 units per keystroke at 22k
  glyphs and about 210 for a 200-character paste, and a whole edit takes 0.01-0.4 ms. Call overhead at 8-32 units
  therefore matters as much as throughput. That engine is the VM's intended host.
- **Inter rarely has inert text.** Its kerning and contextual rules cover all its letters, and zero-value pairs still set
  flags. A "simple text" shortcut accepted 0% of Inter prose, so triggers must be precise per operation.
- **Splicing** needs `unsafe_to_concat`. `unsafe_to_break` alone is not enough.
- **HarfRust state no flag reports:** its 4-bit syllable serial makes some dotted circles depend on earlier text, and
  another whole-buffer state also breaks some syllabic splices. A window can then differ from a whole-run shape in
  HarfRust itself. Keep exactness for whole runs, and record these cases separately.
- **HarfRust reads past the end of a run in one place.** To decide whether a legacy `kern` subtable matters it searches
  its whole glyph array, with what ligatures and deletions left behind. That only adds unsafe-to-concat flags, in about
  3 of a million cases. `tests/program.rs` counts them apart and fails if they become common.
- **AAT is ignored, not refused, by today's shaper and the port.** 116 of 411 local fonts have `morx`, `mort`, `kerx` or
  `trak`. `program::compile` refuses them; the differential calls `lower` directly, since its oracle is built without
  AAT.
- **Research and experiments:** [shaper VM research](shaper-vm-research/index.md), with a log of every idea tried.
- **Earlier research:** [shaping compilation research](shaping-compilation-research.md) (semantic operations against
  low-level ones) and [shaping experiments](experiments-shaping-2026-11-22.md). They predate this brief; where they
  disagree, this brief wins.

## Targets

**The size bar is the whole startup wasm, shaping, layout and editing together, working and under 200 kB Brotli** (424.6 kB
today). Justin: "If we have something working and it is under 200 Kb I would be happy 30Kb might be an impossible target
so don't throw away the code if it is the only solution and we can never hit 30 kB."

The rows below are guesses to aim at. Missing one is not a reason to stop, delete working code, or drop a feature.

|                         | Target                                                    |
| ----------------------- | --------------------------------------------------------- |
| Core VM, standalone     | 30 kB as a stretch                                        |
| Inter ASCII frame, wasm | at least 2x HarfRust, then 3x                             |
| Amiri prose, wasm       | faster than HarfRust                                      |
| Baked font data         | no larger than the shaping tables it replaces, compressed |

If a target is impossible, show which bytes or cycles are irreducible.

## Order of work

Set by the owner on 2026-12-22: "Before we over optimize we for sure need completeness and correctness locked in." The
instruction set is made general first, and every remaining feature is built on it in the plainest correct form. No
SIMD, caches, fusion or superinstructions until the gate below passes; those ideas wait in the
[experiment log](shaper-vm-research/experiments.md).

1. Integration gaps: scripts a font lacks, fonts without layout tables, feature ranges, line metrics. Each has a test.
2. Hebrew, Thai and Lao, Hangul, marks placed without GPOS.
3. Indic, Khmer, Myanmar, USE. Report.
4. Remaining lookups: alternates across subtables, `rand`, variation alternates.
5. Variable fonts at coordinates chosen at run time; vertical text both ways.
6. AAT: `morx`, `mort`, `kerx`, state machines in `kern`, `ankr`, `trak`. Report.

Remove the port only once the VM is exact on everything the port covers. Until then it stays, as baseline and fallback.

### The gate

All of these on one commit:

- Every script HarfRust shapes, every form of GSUB, GPOS, GDEF and `kern`, variations, vertical text and AAT, with
  nothing refused that HarfBuzz shapes, or a short list the owner accepted.
- No unexplained difference in glyphs, clusters, advances, offsets and flags against HarfBuzz 15.2.0 over the committed
  fixtures, at least a million generated cases on the fixture fonts, all 5,690 faces on this machine, and real text for
  each script. A missing unsafe-to-concat flag counts when builds of HarfBuzz with and without its accelerators both
  set it, or when text then joins wrongly.
- In a program with only the font's scripts, clusters with a missing glyph may differ, and nothing else.
- No join is wrong: two pieces cut where no flag forbids it give what the whole text gives.
- Each difference is classed as our bug, theirs, or a decision, in the record of differences.
- The public shaping suites run through the VM where licences allow, with results by category.
- Splicing: an edited run equals a whole reshape in every script.
- Hostile fonts are refused or handled, hostile programs are rejected with clear errors, and fuzzing finds no panic,
  read out of bounds or endless loop.
- A bug planted in each instruction is caught.
- Every harness compares flags directly, varies the text on both sides of a segment, tests lengths around 8, 16, 32 and
  64, uses cold, warm and reused buffers, and places glyphs at ids near powers of two.
- Class maps, class kerning and syllable machines are checked completely for each compiled font.
- Joining and every syllable grammar run on one automaton instruction.
- Each of these with real text and fonts:
  - **CJK:** large glyph sets, `vert`, `vrt2`, variation sequences, `halt`, `vhal`, `palt`, `chws` and their like, Hangul in
    every form of jamo, `locl` for Japanese, Korean, Simplified and Traditional Chinese. One Japanese and one Korean
    font's compiled size is reported early.
  - **Vertical text** both ways: `vhea`, `vmtx`, `VORG`, `VVAR`, upright and rotated runs as the caller splits them, and
    made-up values where a font has none.
  - **Emoji:** joined sequences, skin tones, keycaps, flags by indicator and by tag, both presentation selectors,
    sequences a font supports in part, and metrics of colour fonts without outlines.
  - **Ligatures:** standard, discretionary, contextual, required, across marks, with carets, and the long chains of
    code fonts.
  - **Variable fonts:** any position without baking again, `avar` 1 and 2 as far as HarfRust has them, `HVAR`, `VVAR`,
    `MVAR`, and variations in GSUB and GPOS.
- Places where HarfBuzz's limits on work and nesting change its output are matched or listed. Every real font shapes any
  text of 65,536 units within the VM's own limits.
- **Size:** the runtime alone is at most 60 kB in Brotli, all features in; 78 kB is the ceiling, not room to spend. A font's
  program is no larger than the tables it replaces, both in Brotli. A new script adds no runtime code.
- Operations are named by what they do, not after font tables.
- The check for names passes, and scripts added after the freeze add no runtime bytes.
- A table here of features by test, case count and commit.

The existing differential harness and font corpus judge every step and are not weakened.

## How a core is judged

Run from `packages/glyph/rust/shaper-vm` through `mise exec --`. Both cores go through the same generator, judge and
timing loop; a core joins by producing `support::Shaped` in the tests and by one arm (`open`, `run`, `checksum`) in
`bench/src/lib.rs`.

**Accuracy.** Glyph IDs, clusters, advances, offsets and all three flags against the vendored HarfRust, over generated
texts, feature ranges, contexts, cluster levels and buffer flags. A font or script a core refuses is listed, not
counted as passing.

```bash
GLYPH_VM_CASES=1500000 GLYPH_VM_SEED=1 cargo test --release --features oracle --test program inter -- --nocapture
GLYPH_VM_CASES=1500000 GLYPH_VM_SEED=1 cargo test --release --features oracle --test program amiri -- --nocapture
GLYPH_VM_FONTS=<paths joined by :> GLYPH_VM_CASES=40000 cargo test --release --features oracle --test program other_fonts -- --nocapture
cargo test --release --features oracle --test splice --test allocation -- --nocapture
```

The shipped-shaper differential for the port is `--test differential`, with the same variables. `other_fonts` was last
run over the 411 macOS and repository fonts found by:

```bash
find /System/Library/Fonts ../../../../benches/fixtures/fonts ../../../../vendor/harfrust-parity/fonts \( -name '*.ttf' -o -name '*.ttc' -o -name '*.otf' \)
```

plus the local adversarial fonts, which are never committed.

**Size.** Builds each core alone with the shipped shaper's flags and prints raw, gzip and Brotli bytes. Character data
is `rust/unicode/src/unicode.bin`, which layout reads too. Compare raw bytes first, with
Brotli beside them: one changed digit can move Brotli by 176 B, so claim nothing from a difference below about 200 B.

```bash
node bench/build.mjs program harfrust vm
```

**Speed.** `compile-font` writes the port's font and then the program; compress the last with Brotli for the font size.
The loop interleaves the arms, times CPU of its own thread, and stops if their outputs differ. The 8, 16 and 32 unit
windows against 512 give the cost of a call.

```bash
cargo run --release --features compiler --example compile-font ../../../../benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf /tmp/inter.bin /tmp/inter.program
cargo run --release --features compiler --example compile-font ../../../../benches/fixtures/fonts/amiri-1.002/Amiri-Regular.ttf /tmp/amiri.bin /tmp/amiri.program
WINDOWS=8,16,32,512 ROUNDS=40 ARMS=harfrust,vm,program node bench/time.mjs /tmp/inter.bin /tmp/amiri.bin /tmp/inter.program /tmp/amiri.program
```

**Instructions in Wasm.** Two harnesses count them, and their numbers must never stand in one table. Quote the first.
Name the Node version with every count.

| Harness                                                              | What one unit's count includes                                                                                                | Use it for                                                                  |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| The labs harness, `benches/labs-engine/harness` in the labs checkout | Shaping with a plan made once, and copying the result into lanes. Start-up is taken out by the difference of two run lengths. | Any figure about speed that is quoted                                       |
| The checks' module, `checks` in the checks checkout                  | The above, and for each run: reading the request number by number, making the plan, and writing the answer as numbers         | Comparing two commits with each other, over fonts the first has no text for |

Neither includes loading a program or unpacking the shared Unicode table. On commit eabc6ebc5 with Node 26.5, in runs
of 512, Inter takes about 930 instructions a unit in the first and 1,760 in the second. Take the median of five long runs of each commit, in turn: one short run can be 4 % off.
