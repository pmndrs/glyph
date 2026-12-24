# Migrate from Glyph 0.2 to 0.3

## Bake every font again

A font file now holds the shaping program that the runtime runs, made when the font is baked. Files baked by an earlier
version are refused with `FONT_VERSION_INCOMPATIBLE` and the advice to bake the source font again. Glyph cannot convert
them, because they lack outlines that some programs need. The atlases of a font baked again are the same.

A few fonts lose optional features when you bake them again. The 0.2 baker kept every feature of a font whose layout tables
it could not reduce. Now every font follows the same rule: a feature that nothing applies by default, such as a stylistic set, is kept only if you ask
for it with `--layout-features`, or `layoutFeatures` in code.

## Line heights of some fonts change

Fonts can ask for their typographic line metrics with the `USE_TYPO_METRICS` bit of `OS/2.fsSelection`. The layout engine
ignored it and used the ascender, descender and line gap of `hhea`. It now does what the font asks, as HarfBuzz does and as
the metrics in the font file already said. Only fonts that set the bit and have other numbers in the two tables lay out
differently: their baselines and natural line heights move. A `lineHeight` you set stays as it is.

## Moving by word passes over emoji

`move()` with `unit: 'word'` stops at words that hold a letter or a digit, as the text fields of macOS do. It used to stop at
most emoji too, as Chrome and Firefox do: in "a 😀 b" the caret now goes from "a" straight to "b".
