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
- On old state: "we just won't rollback anymore we will throw an error done and done"

It ships in 0.3.0 if it works out. Not wanted: CRDT, multiplayer, edit history.

## What counts as the VM

1. The compiler does everything that depends only on the font. The runtime links no font parser, plan builder, feature
   collector or lookup sorter.
2. The font is a program: an ordered list of a few operation kinds over dense glyph classes. The machine is a loop
   over that program.
3. Script logic (joining, syllables, reordering, normalization) is data run by a generic interpreter, not one Rust file
   per script.
4. No runtime code is copied or translated from HarfRust. HarfRust is the oracle, and part of the baker.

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

1. Inter Latin, exact, with size and speed. Report.
2. Remaining general operations: multiple, reverse, cursive, mark-to-ligature, `kern`.
3. Arabic with Amiri, right to left. Report.
4. The generic script interpreter: Hebrew, Thai, Hangul, then Indic, Khmer, Myanmar, USE.
5. Variable fonts, vertical text, AAT.
6. Remove the port only once the VM is exact on everything the port covers. Until then it stays, as baseline and
   fallback.

The existing differential harness and font corpus judge every step and are not weakened.
