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

## Where HarfBuzz 15.2.0 itself is wrong

Each of these commands of `hb-shape` ends with "unsafe-to-break test failed". Glyphs are written as number=cluster+advance.

**A cluster loses its break flag when some of its glyphs go to another.** A flag belongs to a cluster but is kept on single
glyphs. When the marked one moves to another cluster, `hb_buffer_t::set_cluster` clears its flags, and `delete_glyph` drops
them when the next glyph is of the same cluster. The glyphs that are left keep the cluster's number and have no flag. The VM
passes the flags on to them.

- Reordering: `hb-shape NotoSansDevanagari.ttf --script=Deva --unicodes=0901,200C,0901 --verify`, the font of
  `benches/fixtures/fonts`. The whole is `134=0+510|3=0+0|5=0+0|134=1+510|5=1+0`, and nothing says that a break before 1 is
  unsafe. Cut there, with the other part as context, the parts are `134=0+510|5=0+0` and `134=0+510|3=0+0|5=0+0`.
- Ligatures: `hb-shape 1c2fb74c1b2aa173262734c1f616148f1648cfd6.ttf --script=Beng --unicodes=0995,09CD,09B0,FE0E --verify`, a font of
  HarfBuzz's own tests (`test/shape/data/in-house/fonts`). The whole is `7=0+643|1=2+0`. Cut before 2 the parts are `14=0+538`
  and `3=0+423|1=0+0`.

**A state machine is left out although a glyph of the text starts it.** `collect_initial_glyphs` leaves out glyphs that are not
in the class table. They have the class "out of bounds", and that can lead out of the first state. The VM does the same, so as
to give the same glyphs, by the coordinator's decision.

- `hb-shape Ayuthaya.ttf --script=Thai --unicodes=0E4E,0E49,0E0D --verify`, a font of macOS. The whole is `964=0+0|11=0+0|41=2+1248`,
  but U+0E4E U+0E49 alone is `964=0+0|99=0+0`. Krungthep, Sathu and Silom are the same.
  Common words show it too, as ไม่ and ก้น. Reported as https://github.com/harfbuzz/harfbuzz/issues/7031.

**Named limit: cluster levels 2 and 3.** Clusters are not in order there, and a flag reaches only the glyphs between the ends of
what was looked at, not every cluster between their numbers. Breaks can be wrong in both, as NotoSansTamil shows with
U+0BA8 U+0BA4 U+0BC6 at level 2, before 1. The text engine uses level 1.

**Named limit: five characters of context.** HarfBuzz looks at no more than five characters on each side of a text to join
letters, and so does the VM. When more marks than that stand between two letters, the second part of a cut text does not see
the first letter. NotoSansHanifiRohingya, right to left, U+10D1F U+10D24 U+10D25 U+0301 U+10D26 U+10D25 U+10D13, of which UTF-16
units 4 to 13 are shaped: the last letter joins in the whole, and stands alone when cut before 11.

**Named limit: a list of kerning distances that ends too early.** An old kerning state machine whose list is shorter than the
glyphs it has collected does nothing at all. How many it has collected depends on glyphs far before, and no flag says so. Only a
damaged font of HarfBuzz's tests has such a list: a5baedaf2c0f467d6a08701309a177dbd7e6156d.ttf, "acaa", before 1.

**Deliberate difference: a state machine that any glyph can start.** HarfBuzz 15.2.0 leaves a state machine of Apple's tables out
for text without a glyph that can start it, but does not count the glyphs outside its class table, which can start it too
(https://github.com/harfbuzz/harfbuzz/issues/7031). So the four Thai fonts above lose a rule for ไม่ and ก้น when they stand alone.
The VM does not leave such a machine out, by the owner's decision. Core Text does not either: it gives the VM's glyphs for all
26,845 texts that change in the four fonts, 22,902 in the same order and 3,943 in another. In TestMORXNine it does for all 423
that it draws with the font alone. Of 476 faces of macOS and of tests, the programs of 34 change; in the other 29, no glyph did in
300,000 random texts for each. The checks compare such texts with HarfBuzz with only this corrected, by
`checks/scripts/harfbuzz-7031.sh`, and their kept cases fail once HarfBuzz itself has the correction.
