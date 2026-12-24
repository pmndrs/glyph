# Migrate from Glyph 0.2 to 0.3

## Bake every font again

A font file now holds the shaping program that the runtime runs, made when the font is baked. Files baked by an earlier
version are refused with `FONT_VERSION_INCOMPATIBLE` and the advice to bake the source font again. Glyph cannot convert
them, because they lack outlines that some programs need. The atlases of a font baked again are the same.

## Line heights of some fonts change

Fonts can ask for their typographic line metrics with the `USE_TYPO_METRICS` bit of `OS/2.fsSelection`. The layout engine
ignored it and used the ascender, descender and line gap of `hhea`. It now does what the font asks, as HarfBuzz does and as
the metrics in the font file already said. Only fonts that set the bit and have other numbers in the two tables lay out
differently: their baselines and natural line heights move. A `lineHeight` you set stays as it is.
