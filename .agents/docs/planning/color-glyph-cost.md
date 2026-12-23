---
type: Benchmark Plan
title: What a color glyph costs to draw
description: The test that decides whether color glyphs run their layers in one fragment shader or are drawn once into a cached texture, with the rule fixed before the first measurement, and its results.
status: draft
tags: [color, emoji, benchmark]
generated:
  by: process:color-glyph-lane
  at: '2026-12-23T00:00:00Z'
---

# What a color glyph costs to draw

## The question

`fill`, `clip` and `group` commands can run in one fragment shader, so that a color glyph is one quad. Every pixel then
pays for each layer it lies in. The alternative draws a glyph once into a texture and reuses it. The
[record](color-glyph-contract.md) is the same either way.

## The rule, written before measuring

Glyphs of about 30 layers at 16, 64 and 256 px, 1 and 500 of them, on an Apple M4, WebGPU and WebGL2. A phone GPU is
taken to be ten times slower, which is an assumption and not a measurement.

- **Direct drawing stays** if 500 glyphs of 64 px (2 megapixels, a full screen of emoji) take at most 1.6 ms of GPU time
  more than the same quads textured. That is 16 ms on the assumed phone.
- **Small sizes move to cached textures** if that is exceeded, or if 500 glyphs of 16 px exceed 0.5 ms.
- **Composite groups move to an offscreen pass, alone,** if the glyph with nested groups breaks a limit that the glyph
  of plain layers keeps.
- **The shader is split** if it takes more than 300 ms to compile on either backend: once for plain layers, and again
  with groups for fonts that have them.
