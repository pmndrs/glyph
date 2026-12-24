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

| Case                                                                                                                                                           | HarfBuzz 15.2.0                                                                                                                                                                                      | The VM                                                                                                                                                                                                   |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dotted circles in long texts                                                                                                                                   | Its syllable numbers repeat after 15, so a circle can depend on text far before it                                                                                                                   | Compares neighbors only. No unflagged place joins wrongly                                                                                                                                                |
| A glyph deleted inside a cluster                                                                                                                               | Loses the flags of that glyph                                                                                                                                                                        | Keeps them                                                                                                                                                                                               |
| Places where tatweel can go                                                                                                                                    | Allows some that a break of the VM's own rules out                                                                                                                                                   | Allows fewer                                                                                                                                                                                             |
| Pairs within one cluster                                                                                                                                       | Sets unsafe-to-concat, which says nothing there                                                                                                                                                      | The same or less. Required only where builds with and without its accelerators both set it                                                                                                               |
| Characters no font has, in a program with only the font's scripts                                                                                              | Shapes them by their own script                                                                                                                                                                      | Shapes them as common characters, in the direction of their script. Only clusters with a missing glyph differ                                                                                            |
| State machines that never end (`TestMORXTwentyfour.ttf`)                                                                                                       | Stops after a number of steps that depends on the text's length, wherever it is then                                                                                                                 | `Error::Endless`                                                                                                                                                                                         |
| Subtables of layout with glyph numbers of 24 bits, or a coverage, a class table or a set in them that has                                                      | Reads them                                                                                                                                                                                           | Leaves out that subtable alone, and says nothing of it. No font is refused for it. Only fonts made as tests are known to have one. A warning is open                                                     |
| A layout table that is damaged                                                                                                                                 | Takes a damaged part as empty, and drops the table where nothing can be taken as empty                                                                                                               | The same tables are dropped (`tests/sound.rs`). In one that is kept, a subtable with a part that cannot be read is left out                                                                              |
| Text that becomes very long                                                                                                                                    | Stops growing at 512 glyphs for each unit, or 65,536, and returns what there is                                                                                                                      | `Error::TooLong` at 256 for each unit, at least 98,304 and at most 1,048,576                                                                                                                             |
| Text shaped against its script's direction. Fixed in HarfBuzz after 15.2.0, https://github.com/harfbuzz/harfbuzz/pull/7022; this goes when the target moves up | Turns the text around, but not what is before and after it, so its last letter joins what is before the first, and a joiner behind a letter joins what is on its other side. See "Turned text" below | Turns both around, and reads a letter with what is behind it first                                                                                                                                       |
| A letter with an emoji modifier in such text                                                                                                                   | With 7022 too, joins letters over the modifier, unless the text has an ignorable character anywhere: in Amiri, left to right, U+06BF U+1F3FB U+06BC                                                  | Never joins them over it. Modifiers are symbols (Sk), which Unicode's joining types leave at Non_Joining; only marks and format characters are looked past                                               |
| Tracking, where text starts with a sign that moved before its letter                                                                                           | Sets no flag, though the sign has the tracking when the text is cut there                                                                                                                            | Unsafe to break                                                                                                                                                                                          |
| A state machine that any glyph can start                                                                                                                       | Leaves it out for text of glyphs outside its class table                                                                                                                                             | Runs it, as Core Text does: see below                                                                                                                                                                    |
| Break flags of state machines that remember a place                                                                                                            | Flags the glyph an action is at, or nothing, when the action goes by a mark or a place remembered of an earlier glyph; and nothing where a feature's range ends                                      | Unsafe to break from the remembered place to the glyph, also when only the mark differs from that of a text that starts there, and at the end of a range if the machine would act at the end of the text |
| A machine that stays at a glyph for ever and changes nothing                                                                                                   | Goes on once it has done all it may, and from then on no machine stays anywhere in the text. No flag says so                                                                                         | The same, with all of that text unsafe to break                                                                                                                                                          |
| Tracking of a sign that begins text turned to its script's direction                                                                                           | Gives it none: right to left in Beng, U+0981 U+09F7 in SFIndia #0. Fixed by 7022                                                                                                                     | Gives it the tracking. In text that is not turned the VM is as 15.2.0, where 7022 gives it too                                                                                                           |

## Where it differs and should not

| Case                                                                     | Difference                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| LavaDevanagari, `ss04` asked for                                         | HarfBuzz sorts equal lookups with a sort that is not stable, so which feature a lookup belongs to is an accident                                                                                                                                                                 |
| `TestMORXFourteen.ttf`, "ABBDAEE"                                        | Its machine turns the same glyphs round without end. HarfBuzz stops after a number of steps and leaves the order it then has; Core Text gives another order; the VM fails with `Error::Endless`                                                                                  |
| `cff1_cid_seac.otf`, vertical                                            | An empty glyph said to be made of two others, by names that fonts numbered by CID do not have. HarfBuzz gives it an empty box, Core Text no outline, the VM no box                                                                                                               |
| `cff1_subr_loop.otf`, glyph 2                                            | It has no box, though it is empty. read-fonts goes on after an `endchar` within a subroutine ([issue](https://github.com/googlefonts/fontations/issues/2492), [correction](https://github.com/googlefonts/fontations/pull/2579)). An update of read-fonts should remove the case |
| `cff1-truncated-charstrings.otf`, glyph 1                                | Its outline stops without `endchar`. HarfBuzz gives it no box and Core Text no outline; FreeType and read-fonts end it, and so does the VM. Only a second reading of the outline could tell                                                                                      |
| `cff2-rounding.otf`, glyph 13, away from the default                     | It uses `flex1`, whose last number moves a point across or up by which way the curve goes further, and the axes change which. Boxes of the VM are sums over the regions and cannot turn; no curve of a real font does                                                            |
| Fonts that map a character to glyph 65535                                | The compiler refuses them                                                                                                                                                                                                                                                        |
| Kerning of deleted glyphs by pairs, in Apple's tables                    | The compiler refuses the font. Only made fonts are known to have it                                                                                                                                                                                                              |
| A language of `ltag` without an OpenType tag                             | Nothing can ask for its forms. Known only from `morx-long-language-tag`                                                                                                                                                                                                          |
| NotoSansMongolian, `1826 1822 182E 182A 183D`                            | A break of the VM's own takes away one place for tatweel                                                                                                                                                                                                                         |
| A mark in Hebrew script, in a program without Hebrew                     | HarfBuzz places it by boxes. The program has none, which would cost Inter 2,178 bytes and Amiri 925, so the mark stays where the glyph puts it                                                                                                                                   |
| Characters mapped to glyph 0 (Chalkduster, U+115F)                       | HarfBuzz shapes them by their script. In a program with only the font's scripts they count as missing, and do not make their script one of the font's                                                                                                                            |
| U+10ED9 to U+10EEE, joining                                              | The compiler's joining types are older than HarfBuzz's, which are of Unicode 18: right to left in Arab, U+10EDE U+FC54 lacks both flags                                                                                                                                          |
| Khmer signs in fonts without Khmer, program with only the font's scripts | Left to right in Khmr: U+17C9 in ADTNumeric #11 has no advance where HarfBuzz gives 2,048; U+17D2 U+179A in NotoSansNewa has other clusters and another place for the circle                                                                                                     |
| U+200C U+061C in Soyo, 4 faces, the same kind of program                 | HarfBuzz gives U+200C alone a circle                                                                                                                                                                                                                                             |
| U+200E "?" in Hebr, font 7bce295893cbd793, the same kind of program      | A break flag is missing                                                                                                                                                                                                                                                          |
| Break flags of the VM's own in Apple's tables                            | Right to left U+05D9 U+05DE in ArialHB #3; left to right U+2026 U+0020 in Tamil MN #1 and "er" in TestMORXNine: a cut there would be right                                                                                                                                       |
| SFIndia #3, a flag                                                       | Right to left in Guru, U+0020 U+0A4B U+0020 U+0A6E U+0A68 U+0A32 U+0A39 U+0A74 U+0A09 U+0A5A U+0A5A U+0A10 U+0A1C U+0A5B U+0A2E U+0020 U+0A71: unsafe to concatenate is missing before 2                                                                                         |
| Program with only the font's scripts, 7 fonts                            | A break flag is missing in 71 texts of the checks, though HarfBuzz gives the same glyphs when they are cut there: right to left in Arab, U+0646 U+0635 in font 02377820648308a9                                                                                                  |
| The same kind of program, 2 fonts                                        | Unsafe to concatenate is missing in 17 texts: right to left in Arab, U+0628 in font 7673ccf0ba060d00                                                                                                                                                                             |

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
in the class table. They have the class "out of bounds", and that can lead out of the first state. The VM runs such a machine.

- `hb-shape Ayuthaya.ttf --script=Thai --unicodes=0E4E,0E49,0E0D --verify`, a font of macOS. The whole is `964=0+0|11=0+0|41=2+1248`,
  but U+0E4E U+0E49 alone is `964=0+0|99=0+0`. Krungthep, Sathu and Silom are the same.
  Common words show it too, as ไม่ and ก้น. Reported as https://github.com/harfbuzz/harfbuzz/issues/7031.

**Named limit: cluster levels 2 and 3.** Clusters are not in order there, and a flag reaches only the glyphs between the ends of
what was looked at, not every cluster between their numbers. Breaks can be wrong in both, as NotoSansTamil shows with
U+0BA8 U+0BA4 U+0BC6 at level 2, before 1. The text engine uses level 0.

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
The VM still leaves such a machine out where the text has no glyph that is listed to start it and none at which it changes or
moves anything, since nothing can happen then. It forbade breaks there for nothing before: at every letter of English text in
Diwan Thuluth, which has no Latin letters.

**Fixed: breaks around what older kerning machines remember.** The ninth place such a machine remembers makes it forget all of
them, and so does an action with fewer distances than places. A break before that changes what is forgotten, and is forbidden
now, as it is at a letter whose class is that of the end of the text. HarfBuzz forbids the second as well, but not the first. The test is
`older_kerning_says_where_its_places_reach`, "aaaaaaaaab" before 7 and "acbd".

## Turned text

Fixed in HarfBuzz after 15.2.0 by https://github.com/harfbuzz/harfbuzz/pull/7022. HarfBuzz 15.2.0 is asked with the text as the caller gives it, and these texts of the fast
comparison differ from it. What decides is HarfBuzz's own shape of the whole text: the program's part equals it at the
letter that differs, and HarfBuzz's part does not.

| Text                                                                            | The letter                   | HarfBuzz, the part     | HarfBuzz, the whole    |
| ------------------------------------------------------------------------------- | ---------------------------- | ---------------------- | ---------------------- |
| NotoSansHanifiRohingya-Regular.otf, Rohg, up, 2..21                             | the last, U+10D0B            | `uni10D0B.medi`        | `uni10D0B.init`        |
| NotoSansMongolian-Regular.ttf, Mong, up, 2..12                                  | the last, U+1885 with U+182B | `gid367`               | `gid366`               |
| 37033cc5cf37bb223d7355153016b6ccece93b28.ttf, Mong, up, 0..8                    | the first, U+1826            | `uni1826.E853_ue.medi` | `uni1826.E856_ue.fina` |
| Amiri-Regular.retain-gids.627,644,623,62D,644,627,645,2E.ttf, Arab, right, 1..8 | the last, U+06CC             | `gid421`               | `gid2346`              |

In the first, the part starts within a cluster of the whole, and in the last three a letter at an end joins its
neighbour, so no cut is safe there and only the form of that letter is evidence. A cut HarfBuzz calls safe is in
Amiri, left to right, U+0628 U+0020 U+0646: the noon alone in the whole, and joined to nothing in the part.

With 15.2.0 and only that pull request changed, all of 66,440 random texts of the repository's fonts are the
same, but for the emoji modifier above. Against 15.2.0 itself, 23 of them have a joiner in turned text, 4 differ in what
is around it and are proved by the whole, and 10 have no safe cut to prove it by. With the pull request they are all the same.
