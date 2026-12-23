---
type: Report
title: Flat engine size by area
description: Where the bytes of the flat paragraph engine go once the retained engine is gone, what each Unicode table would cost as run lengths, and the cuts that are postponed until every feature works.
status: draft
sources:
  - id: flat-engine
    resource: ../../../packages/glyph/rust/shaper/src/engine/state/flat.rs
    title: The flat paragraph engine
generated:
  by: process:flat-engine-lane
  at: '2026-12-23T00:00:00Z'
---

# Flat engine size by area

A measurement at `ee47f8a7b`, which lacks most features. No cut is made here; completeness comes
first. Sizes are Brotli 11 of the whole module unless said otherwise.

| Build                   | Both engines | Flat alone |
| ----------------------- | ------------ | ---------- |
| HarfRust                | 450,573      | 198,848    |
| Shaper VM (`621f0e3c8`) | 375,848      | 123,061    |

Later builds. The VM is the same version throughout. The tables below are from the first build.

| After          | HarfRust, both | HarfRust, flat alone | VM, both | VM, flat alone |
| -------------- | -------------- | -------------------- | -------- | -------------- |
| Styles         | 455,551        | 208,708              | 381,104  | 129,002        |
| Fallback fonts | 458,834        | 212,191              | 384,177  | 132,483        |

Flat alone is linked without the retained engine's exports, so its tables and code are really gone.
Deleting that engine removes about 252 kB from either build.

## By area, flat alone with the VM

Each area is compressed by itself, so the parts add up to 3 kB more than the module.

| Area                                                               | Raw          | Brotli      |
| ------------------------------------------------------------------ | ------------ | ----------- |
| Flat layout                                                        | 75,907       | 29,003      |
| VM code                                                            | 79,602       | 28,486      |
| Segmentation, scripts and line breaks, code                        | 23,753       | 9,643       |
| Bidi, code (18 kB of it from `unicode-bidi`)                       | 23,130       | 9,396       |
| Codec, which writes records                                        | 24,730       | 8,132       |
| Registration and the shaping adapter                               | 17,846       | 6,875       |
| Retained engine still reachable, with the allocator's entry points | 17,556       | 5,268       |
| Other code                                                         | 5,351        | 2,542       |
| Our Unicode tries                                                  | 130,272      | 13,993      |
| The VM's `unicode.bin`                                             | 13,082       | 5,212       |
| Other constants                                                    | about 14,800 | about 7,400 |

What is still reachable from the retained engine is mostly the code that drops its state, plus the
shaping window search and glyph arena, which flat uses.

## Unicode tables as run lengths

One column of LEB128 run lengths and one of values, expanded at load into a two-stage table.

| Property                    | Trie, raw | Trie   | Runs                    | Expanded |
| --------------------------- | --------- | ------ | ----------------------- | -------- |
| Script                      | 29,408    | 2,672  | 1,802                   | 50,048   |
| Script extensions           | 4,880     | 498    | 443                     | 23,936   |
| Line break class            | 31,008    | 3,795  | 2,862                   | 62,976   |
| Bidi class                  | 19,296    | 1,768  | 1,137                   | 43,008   |
| Joint line break and script | 9,632     | 2,660  | follows from the others | 16,512   |
| Grapheme, word and sentence | 36,048    | 3,420  | 2,768                   | 61,568   |
| Together                    | 130,272   | 13,993 | 7,793                   | 258,048  |

Expansion took 0.3 ms in all in a JavaScript prototype, and needs 128 kB more memory than the tries.
The saving is about 6 kB, 5% of the module, before the decoder's own bytes. The tables are raw-heavy
but compress well, so they are not where most of the download is: code is.

- The clean room includes these same generated files, so it has no smaller form to copy.
- The VM ships marks, digits, pictographs, mirrors and compositions. Only pictographs (in our
  segmentation classes) and brackets (a subset of its mirrors) are in both; compressing the two sets
  together saves nothing.

## Cuts, postponed

| Cut                                                                | Saves                               |
| ------------------------------------------------------------------ | ----------------------------------- |
| Delete the retained engine                                         | about 252 kB                        |
| Retained code that flat still reaches, and duplicate code paths    | up to 5.3 kB, and more not measured |
| Replace `unicode-bidi` with a resolver over our own lanes          | part of 9.4 kB; not measured        |
| Drop word and sentence classes if editing queries do not need them | not measured                        |
| Ship the tables as runs, with the joint table derived at load      | about 6 kB before the decoder       |

The tables are last on purpose: 6 kB does not pay for 128 kB of memory and 0.3 ms at load.
