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
