---
type: Research Note
title: 'Shaper VM experiments: Apple tables'
description: 'What was tried to shape fonts with morx, kerx, ankr, trak, feat and kern, with commands, results, mistakes and gaps.'
status: draft
---

# Shaper VM experiments: Apple tables

The reference is HarfBuzz 15.2.0, linked by the `oracle` crate. Glyphs, clusters, advances, offsets and all flags are
compared. A flag of ours that HarfBuzz lacks is counted apart, as "more unsafe to break" or "more unsafe to concat". One
that HarfBuzz has and ours lacks is a difference.

System fonts are read where they are. None is in the repository. Commands run in `packages/glyph/rust/shaper-vm`, each
with `--features oracle-aat` and `-- --nocapture`:

| Test                           | What it compares                                                 | Settings                                                                 |
| ------------------------------ | ---------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `--test aat fonts_match`       | Listed fonts with made texts in the scripts they cover, features | `AAT_FONTS` (a list), `GLYPH_VM_CASES`, `GLYPH_VM_SEED`, `GLYPH_VM_SHOW` |
| `--test aat made_tables_match` | Inter with made `morx`, `feat`, `kerx`, `ankr` and `kern`        | `GLYPH_VM_CASES` (fonts), `GLYPH_VM_SEED` (the first)                    |
| `--test vertical`              | Text running down                                                | `GLYPH_VM_FACES`, `GLYPH_VM_CASES`, `GLYPH_VM_SEED`                      |

Joins, splices and broken input were run with the checks tool of `spike/shaper-vm-checks`, built against this branch.

## How it works

- **Machines.** The compiler turns each state machine into a transducer over glyph classes: a table of cells, a pool of
  edges, and lists of small actions such as mark a place, move glyphs of a range to its other end, add up what maps say of
  remembered places, or hang a glyph on the marked one. The runtime has no name of a table or subtable format.
- **Passes.** A pass is one operation over the whole run, with the glyphs it can start at, the directions it is for, and
  flags. Features switch the flags. This is the order `morx` chains and `kerx` subtables ask for.
- **Merging.** States and then columns that nothing tells apart are joined. Over 357 fonts and 3,414 machines the cells
  fell from 5,493,058 to 5,368,173.

## Sweeps before the first merge

| State       | Seed, cases | Compared                                               | Result                                                 |
| ----------- | ----------- | ------------------------------------------------------ | ------------------------------------------------------ |
| First       |             |                                                        | 202 fonts differ, 26 panics; then 142, 92 and 54 fonts |
| v2, v3, v4  |             |                                                        | 224, 62 and 11 faces differ                            |
| v5          | 2, 300      | 183,176 cases                                          | 8 cases differ                                         |
| v6          | 2, 300      | 183,176 cases                                          | 0 differ                                               |
| v7          | 1, 1000     | 486,976 cases                                          | Only SFIndia faces 1 and 3 differ                      |
| v8          | 4, 600      | 313,376 cases                                          | 2 texts differ, in SFIndia faces 0 and 4               |
| v9          | 2, 200      | 434 fonts, 139,776 cases                               | 0 differ, but for PingFangUI faces 5 to 9              |
| `f56f6d02d` | 5, 600      | HarfBuzz's 37 test fonts, 25,816 cases, 520,449 glyphs | 0 differ; 1,748 texts without an end in both           |

## Findings

- **A wrong join and four wrong splices** (`e71bbcfb6`). HarfBuzz leaves a subtable out when no glyph of the text can
  complete what the machine starts. The flags then do not say that other text next to it could. Mishafi Gold, down, was
  wrong that way in HarfBuzz as well. The first version of the VM copied the rule; now machines run for their flags.
  Second, a glyph that a pass deletes can be the only one of its cluster with the unsafe-to-break flag. GujaratiMT, down,
  lost it. The neighbour that takes the cluster now takes the flag too.
- **Texts without an end** (`6fedb983e`, `203f255de`). HarfBuzz gives a text an allowance, and four of its own test fonts
  (TestMORXFourteen, Twentyfour, Thirtyfour, Thirtysix) use it up. What it returns then depends on what it was doing: at a
  glyph that stays it only goes on, elsewhere the buffer fails. `hb_shape_full` still says it worked. The VM counts the
  same costs. The first attempt, a fixed error, was wrong for all four.
- **The class of deleted glyphs** (`0542e99b7`). Made tables with seed 1024 showed that ligatures did not note what they
  delete, so that a later pass that starts only at deleted glyphs did not run.
- **Whole insertions.** A list that passes the end of its table inserts nothing in HarfBuzz, not a part.
- **Outline points.** `kerx` format 4 can name outline points. HarfBuzz 15.2.0 has the function that finds them switched
  off (`if (false)` in `hb-ot-font.cc`), so nothing is attached, but it takes 512 from the allowance. The VM does the same.

- **Garbage after a list.** A lookup of format 0 has a value for each glyph of the font. The compiler read it for all 65,536
  numbers, so what followed the list looked like glyphs. No text could reach them, but programs grew several times.
- **Sums nobody can reach.** A ligature list adds numbers of the glyphs it takes back. The compiler listed every number a
  glyph could have in every place, and every sum up to the largest. It now follows remembered glyphs through the states.

## Size

The runtime with the harness of the size gate, Brotli, for `simd128` at quality 11. "Apple part" is what goes when the
functions only Apple's tables use return at once.

| Commit      | What changed                                                                                            | Bytes  | Apple part |
| ----------- | ------------------------------------------------------------------------------------------------------- | ------ | ---------- |
| `74a33600d` | Before                                                                                                  | 63,278 |            |
| `55bc08332` | Ranged features without a sort                                                                          | 60,790 | 7,770      |
| `033b23d51` | The core's own cuts, merged                                                                             | 55,330 | 6,810      |
| `cea4b24cc` | 11 kinds of actions for 18, and HarfBuzz's allowance no longer counted                                  | 53,573 | 5,540      |
| `7c0e35de8` | One shape for all actions, single glyphs as a machine, the glyphs that keep a machine from idling a set | 52,044 | 4,190      |

At `349db1723`, with core `89e51a3b8` merged, the runtime has 52,279 bytes; that core has 52,955 with the same script.

At `a4c4877d9`, with core `80c9f8291` merged, it has 52,172 bytes, and the Apple part is 5,104. With one part at a time
made to return at once, the runtime is smaller by:

| Part                                         | Bytes |
| -------------------------------------------- | ----- |
| `act`, which runs machines, with its actions | 2,692 |
| Loading machines                             | 757   |
| Whether a standing machine changes anything  | 537   |
| Going through the passes that change glyphs  | 515   |
| Loading passes                               | 430   |
| Which passes the features switch on          | 402   |
| Going through the passes that place glyphs   | 210   |

The third is part of the first.

Tried and left out: flags of ranged features worked out at each glyph (26 bytes more), one function for the fields along
and across the line (87 more), a class for each glyph and each kind (217 more than a remainder).

HarfBuzz's allowance is no longer copied. A machine that never goes on is an error here; HarfBuzz ends it once it has done
enough. None of 366,352 texts over 434 local fonts (seeds 12 and 21, 300 cases) meets either limit. Of HarfBuzz's test
fonts, TestMORXFourteen and TestMORXTwentyfour do, in 78 of 15,112 texts.

## Texts that never end

HarfBuzz stops a state machine after 65,536 operations a character, at least 524,288. From then on each step moves on by
one glyph, so the glyphs can depend on that number. `hb_shape_full` still returns 1; for texts of two letters and more
`hb_buffer_allocation_successful` was 0.

A machine that is back where it was after a single step, with the same text and marks, gives the same glyphs whatever the
number is. The program finds that out one step before its own limit, and from then on each step moves on too. Any other
machine without an end fails with `Error::Endless`.

A separate simulation of the tables, outside the compiler and the VM, looked for a repeated state, place, marks and glyphs:

| Font               | Why it never ends                                                                                  | Repeats                                 | Ends      |
| ------------------ | -------------------------------------------------------------------------------------------------- | --------------------------------------- | --------- |
| TestMORXTwentyfour | One state; its only edge for A to E stays and swaps the glyph for the next of a ring of five       | A, AB, ABCDE after 5 steps              |           |
| TestMORXFourteen   | State 1 stays and turns the range until A reaches the place read; without A before E it never does | E after 1 step, BE after 2, BCE after 3 | AE, ABCDE |

Machines that keep changing the text stay an error, and HarfBuzz can answer there: in 14 of 5,568 texts of TestMORXFourteen
(seeds 1 to 8, 600 cases, a build of `3c67a6be7` with the uncommitted box steps), such as "AEAB". HarfBuzz has
no real answer there. The checks agent built it with allowances of 524,289 and 524,291 in place of 524,288: for "AEAB",
"AEAD", "AE E" and "AE D" the buffer fails, and holds the two glyphs in the other order. "E" gives the same glyph with
each of seven allowances.

HarfBuzz's own suite takes any result (`*`) for ABCDE in the first font and for one long text in the second.

## What HarfBuzz does that is easy to miss

The compiler follows these. Each was found by a difference in a font or in made tables.

- A `mort` subtable has no set of glyphs that is kept up while the ones before it change the text. Before a machine marks a
  place, the first glyph is the marked one. More than 1,024 subtables void the table.
- An unsound `morx` or `mort` voids the whole table, not only the subtable.
- A lookup of format 0 ends at the font's number of glyphs, and one of format 10 has no value for substitution.
- Glyphs that a ligature takes away keep their GDEF class for the rest of that pass; those that a map deletes do not. A
  state machine reads both as the class of deleted glyphs.
- Once its allowance is used up, HarfBuzz inserts nothing more. A machine that it leaves out of a text does not end that.
- The sum of a ligature list goes on after a ligature was stored, and wraps at sixteen bits.
- `ltag` names languages by prefix, and a setting without a name counts for text without a language.

## Boxes of glyphs that Apple's tables make

Marks without anything that places them are placed by the boxes of glyphs. A program keeps those of glyphs that text can
come to. `Passes::becomes` says what Apple's tables make of glyphs, and `Machine::wholes` which glyphs' places a ligature
can take, and which ligature.

`MADE_BOXED=1` did not test this at first. The made tables gave only glyphs of the eight letters of the texts, and those
have characters, so their boxes are kept anyway. 1,200 fonts of the agent of `spike/shaper-vm-boxes` and the first runs
here say nothing for that reason. Four mistakes were planted in a copy, and none was noticed. The tables now also use six
glyphs without a character, and can start a ligature at a deleted glyph, so seeds make other tables than before.

Fonts that differ, of 300 from seed 8000 with `mort` off, 33 of them refused:

| Planted mistake                                        | Differ | Caught by                                         |
| ------------------------------------------------------ | ------ | ------------------------------------------------- |
| None                                                   | 0      |                                                   |
| Glyphs that are put in left out                        | 17     | made tables                                       |
| All ligatures left out                                 | 4      | made tables                                       |
| Ligatures at a place that can hold the accent left out | 4      | made tables                                       |
| Ligatures at the place of a deleted glyph left out     | 0      | `a_mark_is_placed_on_what_a_deleted_glyph_became` |

The last needs a text that starts with a deleted glyph: marks look past hidden glyphs, so elsewhere they go to the glyph
before it. Two forms of that test passed with the mistake in place, and were wrong: in one the font had no vertical
tables, which keeps all boxes, and in one the letter before was the base.

The same runs found one fault that has nothing to do with boxes (seed 8138): a machine that HarfBuzz leaves out was taken
to have acted, because it put in no glyphs at all. The machines after it then went on where they should have stayed.

## Dropped

- A flag at run time for kerning without the feature: it lost break flags. The compiler says it now.
- Taking what an edge does from its list of actions, to know when HarfBuzz leaves a machine out: an insertion of no glyphs
  has an action, but does not count.

## Gaps

- A request names its language by an OpenType tag. `ltag` can name one that has none, as HarfBuzz's test font
  morx-long-language-tag does with 63 letters. Nothing can then ask for its forms. No local font has such a name.
- Kerning of deleted glyphs by pairs: the compiler refuses the font.
- Where a machine never goes on, this one fails and HarfBuzz can end with a result.
- PingFangUI faces 5 to 9 need the variable branch.
