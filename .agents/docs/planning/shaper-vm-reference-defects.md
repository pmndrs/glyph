---
type: Record
title: 'Shaper VM: where it differs from HarfBuzz and HarfRust'
description: 'Every known place where the shaping VM, HarfBuzz 15.2.0 and the vendored HarfRust fork give different output, and why.'
status: draft
---

# Where the shaping VM differs

HarfBuzz 15.2.0 is what the VM must equal, by the owner's decision of 2026-12. The vendored HarfRust 0.12 fork is no
reference any more; it stays as a baseline for size and speed.

## Where the VM differs from HarfBuzz on purpose

| Case                                                                 | HarfBuzz 15.2.0                                                                      | The VM                                                                                         |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| Dotted circles in long texts                                         | Its syllable numbers repeat after 15, so a circle can depend on text far before it   | Compares neighbors only. No unflagged place joins wrongly                                      |
| A glyph deleted inside a cluster                                     | Loses the flags of that glyph                                                        | Keeps them                                                                                     |
| Places where tatweel can go                                          | Allows some that a break of the VM's own rules out                                   | Allows fewer                                                                                   |
| Pairs within one cluster                                             | Sets unsafe-to-concat, which says nothing there                                      | The same or less. Required only where builds with and without its accelerators both set it     |
| Characters no font has, in a program with only the font's scripts    | Shapes them by their own script                                                      | Shapes them as common characters. Only clusters with a missing glyph differ                    |
| State machines that never end (`TestMORXTwentyfour.ttf`)             | Stops after a number of steps that depends on the text's length, wherever it is then | `Error::Endless`                                                                               |
| Layout tables with glyph numbers of 24 bits                          | Reads them                                                                           | Counts the table as broken, and leaves it out. Only a font made as a test is known to have one |
| Text that becomes very long                                          | Stops growing at 512 glyphs for each unit, or 65,536, and returns what there is      | `Error::TooLong` at 256 for each unit, at least 98,304 and at most 1,048,576                   |
| Text shaped against its script's direction                           | Flags only what its rules looked at, and some of these places cut or join wrongly    | Unsafe to break and to concatenate everywhere                                                  |
| Tracking, where text starts with a sign that moved before its letter | Sets no flag, though the sign has the tracking when the text is cut there            | Unsafe to break                                                                                |

## Where it differs and should not

| Case                                                            | Difference                                                                                                                                   |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| LavaDevanagari, `ss04` asked for                                | HarfBuzz sorts equal lookups with a sort that is not stable, so which feature a lookup belongs to is an accident                             |
| `TestMORXFourteen.ttf`, "ABBDAEE"                               | HarfBuzz ends its loop in the state it began in; the VM fails with `Error::Endless`                                                          |
| `cff1-truncated-charstrings.otf`, `cff1_cid_seac.otf`, vertical | Boxes of CFF glyphs that are cut short or made of two others                                                                                 |
| Fonts without `head` or `hhea`                                  | The compiler refuses them; HarfBuzz takes 1,000 units to the em                                                                              |
| Fonts that map a character to glyph 65535                       | The compiler refuses them                                                                                                                    |
| Advances and offsets past 32 bits in GPOS                       | HarfBuzz stops at the limit; the VM wraps. [overflow.py](shaper-vm-research/apple-repros/overflow.py) writes a font. Apple's tables stop too |
| Kerning of deleted glyphs by pairs, in Apple's tables           | The compiler refuses the font. Only made fonts are known to have it                                                                          |
| A language of `ltag` without an OpenType tag                    | Nothing can ask for its forms. Known only from `morx-long-language-tag`                                                                      |
| NotoSansMongolian, `1826 1822 182E 182A 183D`                   | A break of the VM's own takes away one place for tatweel                                                                                     |

## Where the HarfRust fork differs from HarfBuzz

The VM is as HarfBuzz in all of these. None has been reported upstream from here.

1. **Sara am after two upper marks**, as in U+0E01 U+0E48 U+0E49 U+0E33. A loop in `ot_shaper_thai.rs` copies records
   upwards over each other, so the first mark is there twice and the second is lost. HarfRust 0.16.2 is right.
2. **Advance of a glyph past the font's count.** The fork takes the last of `hmtx`, HarfBuzz zero.
3. **`SequenceContextFormat3::would_apply`** looks one glyph off.
4. **Copies that overlap** in `buffer.rs`.
5. **Legacy `kern` in runs that got shorter.** The search for a pair goes on into records left behind the run, which
   adds unsafe-to-concat flags.
6. **Tatweel flags of a run of one cluster.**
7. **A feature for a range and then for the whole text.** The range should be taken back.
8. **Hebrew U+FB1F** is looked up with the wrong key, U+05D9.
9. **Feature variations that hold at the default position** are not applied.
10. **Advances of marks in fonts with `morx`** depend on the address of a constant in some builds (upstream #736, fixed
    by #737).
11. **`morx` substitution under features for part of the text** goes by the cluster of another glyph; right in 0.16.2.
12. **Whether a feature would apply, in Indic scripts** (`zero_context` in `ot_shaper_indic.rs`, harfrust#606). In
    HarfBuzz, rules with context count for fonts of the old specification and not for those of the new one. The fork
    has it the other way round.
