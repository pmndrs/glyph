---
type: Record
title: 'Shaper VM: copied reference defects'
description: 'Where the shaping VM copies a defect of HarfRust so that its output is the same.'
status: draft
---

# Where the shaping VM copies a defect of HarfRust

The vendored HarfRust 0.12 is what the VM must equal, defects included, until the user decides otherwise for a case.
Each is one constant or one rule to change.

| Case                                                                                              | HarfRust 0.12                                                        | HarfBuzz                                    | In the VM                                |
| ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------- | ---------------------------------------- |
| Thai, Lao: sara am after two or more marks above the consonant, as in U+0E1C U+0E34 U+0E31 U+0E33 | Copies the first mark over the others, so marks of the text are lost | Keeps the marks (`hb-shape` 15.2 on Tahoma) | `COPIES_FIRST_MARK` in `steps/thai.step` |

# Where it does not

HarfBuzz 15.2.0 decides these, by `hb-shape` on the same text.

| Case                                                                               | HarfRust 0.12                                                                                                                                                                                         | HarfBuzz                                | In the VM                    |
| ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | ---------------------------- |
| Fonts with `morx`, scripts of the default shaper: advances of marks                | In some builds keeps them, as it compares the address of a `const` (`ot_shape.rs`, `DEFAULT_SHAPER`); upstream #736, fixed by #737 and in the fork                                                    | Sets them to zero                       | As HarfBuzz                  |
| `morx` non-contextual substitution under features for part of the text             | Decides for every glyph by the cluster of the one the subtable before stopped at (`layout_morx_table.rs`, `cur(0)` in the loop over `i`); right in 0.16.2 and fixed in the fork                       | By the glyph's own cluster              | As HarfBuzz                  |
| `kern` machines and pairs in runs that substitution made shorter: unsafe-to-concat | Tests the records past the run's end too (`aat/layout_common.rs`, `buffer_intersects_machine`), so a subtable can run, and flag, for glyphs that are gone. Left in the fork, whose shipped path it is | Flags every run it kerns through `kern` | Only glyphs of the run count |

Local faces the last one shows in, in windows of one to eight characters of real text (stock 0.12
against one that stops at the run's end, 799 faces, 3,214,080 windows; only that flag differs): Avenir
face 4, Avenir Black Oblique, Aviano Sans Bold, DearJoe face 1, Phosphate faces 0 and 1, Proxima Nova
Bold, Shabash Pro Regular, Verdana, VIP.
