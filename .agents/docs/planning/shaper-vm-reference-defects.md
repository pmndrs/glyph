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

## Sara am after several upper marks

Glyph ids; HarfRust 0.16.2 and HarfBuzz 13.0.0 and 15.2.0 agree with each other:

| Text                             | Font               | HarfRust 0.12 and the VM | The others             |
| -------------------------------- | ------------------ | ------------------------ | ---------------------- |
| Thai U+0E01 U+0E48 U+0E49 U+0E33 | Sarabun            | 432, 761, **735**, 488   | 432, 761, **738**, 488 |
| Lao U+0E81 U+0EC8 U+0EC9 U+0EB3  | Noto Sans Lao Bold | 4, 73, **67**, 34        | 4, 73, **68**, 34      |

The cause is the loop in `preprocess_text` of `vendor/harfrust/src/hb/ot_shaper_thai.rs` that moves the marks one place on
to make room for nikhahit: `for i in 0..(end - start - 2) { out[i + start + 1] = out[i + start]; }`. It runs upwards, so
each record it copies has just been overwritten by the one before.

None of 276 sara am in the real text that was checked follows two upper marks.

If the user decides for the corrected output: set `COPIES_FIRST_MARK` to 0. The tests then take what they expect of texts
with two or more upper marks right before sara am from HarfRust 0.16.2, which `bench` already builds, for glyph ids,
clusters and positions, and count those cases beside the stale kern ones; all other texts keep the vendored fork.
