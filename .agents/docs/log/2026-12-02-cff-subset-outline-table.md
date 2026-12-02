---
type: Log Entry
title: 'CFF and CFF2 Unicode subsets package only their glyphs'
generated:
  by: process:docs-new
  at: '2026-12-02T00:55:25Z'
---

A `glyph bake --unicodes` subset of a CFF or CFF2 font kept the whole source outline table and every source glyph ID
([issue 19](../planning/issues-0.2.0/19-cff-subset-packages-whole-font.md)): one kana of Noto Sans CJK JP prepared
15,981,356 of 16,467,736 bytes with 65,159 glyphs, baked a 22,561,792-byte Bitmap 16 artifact and a 194,911,736-byte
Slug artifact, and overflowed the MSDF artifact. The font baker now subsets the table itself
(`rust/font-baker/src/postscript_outlines.rs`) and renumbers the glyphs
([decision](../planning/decisions/cff-subset-outline-table.md), proposed): the same bake prepares 3,864 bytes with 3
glyphs and bakes 3,992, 38,500 and 58,664 bytes. Full bakes and TrueType subsets are byte-identical to before.

Preparation fails with `SUBSETTING_FAILED` when the outline table cannot be subset; there is no whole-face fallback
and no new public name, which supersedes the approach of PR #312. The [package concept](../packages/glyph.md),
[changelog](../../../packages/glyph/CHANGELOG.md), [migration guide](../../../packages/glyph/MIGRATION-0.2.md),
[benchmarks concept](../packages/benchmarks.md) and [issue 03](../planning/issues-0.2.0/03-cff-unicode-subset.md) are
updated. `font-baker.wasm` grows from 1,189,046 to 1,247,707 bytes (gzip -9: 437,027 to 459,530).

Found while comparing rasters and not changed here: the Slug packer leaves the last texel of a 4,096-texel curve row
empty when the next curve would start there (`rust/slug-core/src/packer.rs`, `write_curves`), and the runtime reads a
curve's end point from the texel after it (`raster/internal/slug-residency.ts`), so the curve before such a gap reads
(0, 0) as its end point. The baked texels show it in glyphs 173 and 312 of Dancing Script's full Slug bake; it was not
checked in a render.
