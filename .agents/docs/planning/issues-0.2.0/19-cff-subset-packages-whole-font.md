---
type: Issue Record
title: 'Issue 19: a Unicode subset of a CFF font packages the whole font'
description: 'glyph bake --unicodes on a CFF or CFF2 font kept every source charstring and glyph ID, so the prepared source, the shaping payload and every raster covered the whole font; the baker now subsets the outline table and renumbers the glyphs.'
status: draft
sources:
  - id: postscript-outlines
    resource: ../../../../packages/glyph/rust/font-baker/src/postscript_outlines.rs
    title: CFF and CFF2 outline table subsetting
  - id: source-font
    resource: ../../../../packages/glyph/rust/font-baker/src/source_font.rs
    title: Source font preparation
generated:
  by: anthropic/claude-fable-5-2
  at: '2026-12-02T01:30:00Z'
---

# Issue 19: a Unicode subset of a CFF font packages the whole font

- **Severity:** ship-blocker (Justin, 2026-12-01: "if we ask for an ASCII range we should package that range")
- **Status:** fixed on `experiments/sil-cff`; [decision](../decisions/cff-subset-outline-table.md)

## What happened

```sh
glyph bake --input NotoSansCJKjp-Regular.otf --unicodes U+3042 --bitmap 16 --json
# preparation: 15,981,356 of 16,467,736 bytes, 65,159 glyphs; artifact 22,561,792 bytes in 14 atlas pages
```

[Issue 03](03-cff-unicode-subset.md) kept the source `CFF ` table and source glyph IDs so that a CFF subset would bake
at all, on the reasoning that "rasters only contain the selected glyphs". That did not hold. `maxp` counted up to the
highest kept glyph, every glyph ID below it still had its source charstring, and each raster baker draws every glyph
that has an outline. For Noto Sans CJK JP the `vert` and `locl` features reach glyphs near the end of the font, so one
kana kept 65,159 IDs; for Dancing Script, ASCII reaches glyph 991 of 1,017.

In 0.1.0 and on `main` the same request fails for every raster (`BitmapBakeError: font has no glyf, CFF, or CFF2
outline table to rasterize`, and the MSDF and Slug equivalents; observed on `main` at `4e25a96a5`, whose
`source_font.rs`, `Cargo.lock` and bitmap rasterizer are identical to `v0.1.0`). Open PR #312 keeps the failure unless
the caller passes `allowWholeFaceFallback`.

## Where the bytes went

`font-bake-pipeline.ts` prepares once and hands the prepared bytes to the core bake and to each raster baker.

| consumer                                | reads the outline table for                                              | lands in the artifact as                                               |
| --------------------------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| core bake, `sfnt.rs` `collect_extents`  | the ink bounds of every glyph ID                                         | 8 bytes and 1 bit per glyph ID                                         |
| core bake, shaping payload              | nothing; it copies `head maxp cmap hhea hmtx OS/2` and the layout tables | `hmtx` and `vmtx`, 4 bytes per glyph ID each                           |
| core bake, `--outlines` (`outline.rs`)  | nothing; it copies the table whole                                       | the whole `CFF ` table                                                 |
| Bitmap, MSDF and Slug bakers            | every glyph ID with an outline                                           | records per glyph ID, pixels or curves per drawn glyph                 |
| runtime bake (`loadFont` with a source) | the same pipeline in a Worker                                            | the same artifact; only a full bake keeps its source for later rasters |
| `glyph glyphs` / `inspectFont`          | glyph names, from the source, not the prepared font                      | nothing                                                                |

The shaper never sees `CFF `/`CFF2`: the shaping payload is the tables above, and glyph extents come from the
baked `extents` buffer. So the outline table itself reached the artifact only with `--outlines`; what bloated every
other artifact was the glyph IDs and the outlines still behind them.

## Fix

`postscript_outlines.rs` writes an outline table for the glyphs the subset keeps, and preparation renumbers them.
The [decision](../decisions/cff-subset-outline-table.md) has the rule, the alternatives and the fallback.

## Sizes

Fixture fonts, `glyph bake --json`, bytes. "Before" is `sil-green-83`. Prepared bytes and glyph count are the same for
every format of a row group.

| font, code points                     | prepared before | glyph IDs | prepared after | glyphs |
| ------------------------------------- | --------------: | --------: | -------------: | -----: |
| Noto Sans CJK JP (CID-keyed), U+3042  |      15,981,356 |    65,159 |          3,864 |      3 |
| Noto Sans CJK JP, U+0020-007E         |      15,969,864 |    63,163 |         17,808 |    129 |
| Noto Sans CJK JP, the showcase corpus |      15,986,844 |    65,513 |         37,440 |    155 |
| Dancing Script (name-keyed), U+0041   |          75,736 |         5 |          2,608 |      2 |
| Dancing Script, U+0020-007E           |          94,236 |       992 |         32,304 |    112 |

| artifact                                  |                        before |                   after |
| ----------------------------------------- | ----------------------------: | ----------------------: |
| Noto U+3042, shaping only                 |                     1,052,860 |                   2,192 |
| Noto U+3042, Bitmap 16                    |                    22,561,792 |                   3,992 |
| Noto U+3042, MSDF                         | fails (`ARITHMETIC_OVERFLOW`) |                  58,664 |
| Noto U+3042, Slug                         |                   194,911,736 |                  38,500 |
| Noto U+3042, Bitmap 16 with `--outlines`  |                    38,020,596 |                   6,540 |
| Noto ASCII, shaping only                  |                     1,025,148 |                   8,236 |
| Noto ASCII, Bitmap 16                     |                    22,104,016 |                  53,472 |
| Noto ASCII, MSDF                          | fails (`ARITHMETIC_OVERFLOW`) |               1,549,980 |
| Noto ASCII, Slug                          |                   193,935,832 |                 129,168 |
| Noto ASCII, Bitmap 16 with `--outlines`   |                    37,562,820 |                  64,952 |
| Noto showcase corpus, Bitmap 16           |                    22,670,420 |                  65,948 |
| Noto showcase corpus, `--outlines`        |                    38,129,224 |                  98,932 |
| Dancing Script A, Bitmap 16 / MSDF / Slug |       3,032 / 24,692 / 36,760 | 2,936 / 24,596 / 36,604 |
| Dancing Script A, `--outlines`            |                        77,684 |                   4,468 |
| Dancing Script ASCII, shaping only        |                        28,284 |                  16,788 |
| Dancing Script ASCII, Bitmap 16           |                       271,172 |                  56,580 |
| Dancing Script ASCII, MSDF                |                    12,733,444 |               1,456,240 |
| Dancing Script ASCII, Slug                |                     2,862,660 |                 225,104 |
| Dancing Script ASCII, `--outlines`        |                       345,820 |                  73,644 |

Glyph IDs before are `maxp`'s (one glyph extent each); the bake report's `glyphCount` gave the `CFF ` table's 1,017 for
both Dancing Script rows. With one letter `maxp` already stopped at glyph 4, which is why that row's rasters barely
move.

Unchanged byte for byte (artifact fingerprints equal before and after): every full bake measured (Dancing Script,
the showcase font, Inter and all of Noto Sans CJK JP as Bitmap 16) and Inter's ASCII subset, in every format.

The showcase corpus through the baker is 37,440 prepared bytes; the frozen `hb-subset` 13.0.0 fixture for the same
corpus is 38,092, and HarfBuzz 14.4.0's `hb-subset` on the five subsets above gives 2,692, 16,760, 36,420, 1,808 and
31,500 bytes. The remaining 800 to 1,200 bytes are strings and Font DICTs that keep their numbers.

## Tests

- Rust, `postscript_outlines.rs`: every glyph of a subset with retained IDs draws like the source or draws nothing,
  for Dancing Script, Noto Sans CJK JP and a synthetic static CFF2 table, over three selections; unused subroutines
  and strings are dropped; a renumbered call reads back as its subroutine at each bias boundary; a charstring outside
  the renumbering grammar keeps every byte; 6,000 corrupted tables subset or fail without a panic.
- Rust, `source_font.rs`: glyph counts equal `hb-subset`'s and prepared bytes stay under ceilings; glyphs reached only
  through `vert`/`locl` keep outlines; a synthetic CFF2 font subsets; a `seac` composite keeps its two components.
- Node, `tests/integration/cff-subset-bake.test.mjs`: CLI ceilings on prepared bytes, artifact bytes and the embedded
  outline table; text in a Dancing Script ASCII subset is placed and rasterized like a bake of the whole font, and a
  Noto Sans CJK JP subset like HarfBuzz's own subset of the same code points, glyph for glyph.

No repository or adversarial font is CFF2 (the baker rejects variable fonts, and static CFF2 fonts are rare), so CFF2
is covered only by the synthetic table.

## Risk

- Behaviour: glyph IDs of a CFF subset are no longer source IDs (TrueType subsets never were). A subset whose outline
  table cannot be read now fails with `SUBSETTING_FAILED` where it kept the whole table.
- API: none.
- Size: `font-baker.wasm` 1,189,046 to 1,247,707 bytes (gzip -9: 437,027 to 459,530); the shaper is unchanged.
