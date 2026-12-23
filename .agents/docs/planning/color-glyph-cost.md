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

## Results

`benchmark:color-cost` on an Apple M4 with Chromium 149. Milliseconds per pass, each the median of nine differences
between many passes and few, until the GPU had finished. "Cached" is the same quads showing a 256 px texture with
mipmaps. Other work was running on the machine's CPU.

| 500 glyphs      | WebGPU direct | WebGPU cached | WebGL2 direct | WebGL2 cached |
| --------------- | ------------- | ------------- | ------------- | ------------- |
| 8 layers, 16 px | 0.38          | 0.07          | 0.51          | 0.02          |
| 8, 64 px        | 2.02          | 0.09          | 2.79          | 0.07          |
| 8, 256 px       | 21.0          | 0.45          | 23.5          | 0.68          |
| 30, 16 px       | 1.16          | 0.07          | 1.13          | 0.02          |
| 30, 64 px       | 4.86          | 0.08          | 5.65          | 0.07          |
| 30, 256 px      | 42.6          | 0.45          | 49.5          | 0.68          |
| nested, 16 px   | 1.69          | 0.07          | 2.18          | 0.02          |
| nested, 64 px   | 8.78          | 0.08          | 11.1          | 0.07          |
| nested, 256 px  | 92.9          | 0.45          | 115.8         | 0.68          |

One glyph alone costs at most 0.27 ms on WebGPU and 0.42 ms on WebGL2, at 256 px with nested groups. A first draw,
shader compilation included, took 263 to 321 ms on WebGPU and 295 to 311 ms on WebGL2.

**The plan changed.** Direct drawing broke both limits, 1.6 ms at 64 px and 0.5 ms at 16 px, even for plain layers. So a
glyph is drawn into a tile once, and text samples the tile. Compilation passed 300 ms, so the shader comes in two: with
groups and without. The second then took 216 ms on WebGPU and 222 ms on WebGL2, once each.

The first version kept its layer stack in arrays. On WebGL2 that made 500 glyphs of 8 layers at 64 px take 71 ms
instead of 3, though those glyphs use no stack: indexing an array by a variable is what costs. Separate variables chosen
by branches draw the same picture.

No phone was measured.

## Inside text

`benchmark:color-cost -- --page=code` and `--page=layers`, on the same machine, whose CPU other work kept busy.
Milliseconds of a pass until the GPU had finished it, medians of nine and seven.

A glyph of one outline in one color, beside the same font drawn in one color by Slug, on a page of 960 by 960 px:

| Glyphs and size  | WebGPU Slug | WebGPU color | WebGL2 Slug | WebGL2 color |
| ---------------- | ----------- | ------------ | ----------- | ------------ |
| 2000 at 25 px    | 0.24        | 0.31         | 0.28–0.31   | 0.37         |
| 8000 at 12.6 px  | 0.47        | 0.64         | 0.60        | 0.80         |
| 8000, all change | 1.9         | 1.9          | 2.3         | 2.5          |

The rest is some 0.02 ms per thousand glyphs, more texels being read at each corner. The first version ran such glyphs
through the shader for every glyph and took 1.19 ms where this takes 0.64.

Layers of single colors, drawn from their outlines and from a tile. 2000 glyphs at 16 px and 625 at 64 px:

| Layers | WebGPU 16 px | tile | WebGPU 64 px | tile | WebGL2 16 px | tile | WebGL2 64 px | tile |
| ------ | ------------ | ---- | ------------ | ---- | ------------ | ---- | ------------ | ---- |
| 1      | 0.51         | 0.60 | 2.60         | 1.06 | 0.57         | 0.30 | 3.62         | 0.45 |
| 2      | 1.54         | 0.61 | 2.68         | 1.06 | 1.56         | 0.25 | 3.86         | 0.45 |
| 4      | 2.27         | 0.61 | 3.39         | 1.06 | 2.29         | 0.25 | 4.59         | 0.45 |
| 8      | 3.60         | 0.61 | 4.82         | 1.07 | 3.43         | 0.25 | 6.36         | 0.45 |

A tile wins from two layers on. Two stacked quads of ordinary text would cost twice the first row, which is also more
than a tile. So only a single color is drawn from its outline: it stays sharp, and needs no tile when a theme changes.

## An axis that moves

`benchmark:color-cost -- --page=axis` moves one axis through 60 steps under 100 different glyphs of one or two layers, all
of whose outlines change by four pixels or more, in Three.js on WebGPU and WebGL2, and the move in place in TypeGPU. It
checks the height of every glyph at every step.

| What is measured                       | A font for each step  | One font moved in place |
| -------------------------------------- | --------------------- | ----------------------- |
| Glyphs wrong, blank or a step behind   | 0, after compilation  | 0, in the next frame    |
| Textures held at step 4 and at step 59 | 8 (WebGL2: 15), equal | 8 (WebGL2: 15), equal   |
| Atlas bytes in use, for each glyph     | not measured          | 337                     |
| Atlas bytes allocated, for each glyph  | not measured          | 532                     |

An atlas is cleared at each step, so it holds only the glyphs of the current one. These glyphs are simple; a glyph's bytes
grow with its curves and layers. Before, each step as another font left six textures and some 90 kB behind. The time
of a step is not measured.

## Package size

Brotli bytes, from a clean build of the branch and of the commit it was cut from:

| Bundle                    | Before  | After   |
| ------------------------- | ------- | ------- |
| Three.js, no color        | 138,162 | 138,087 |
| Three.js, TypeGPU shaders | 146,960 | 147,105 |
| React                     | 139,140 | 139,261 |
| Vue                       | 138,744 | 138,955 |
| TypeGPU                   | 53,263  | 53,266  |
| PixiJS 3D                 | 116,897 | 117,027 |
| Font baker WebAssembly    | 355,644 | 356,594 |

`three/color` adds 59,406 bytes minified, 20,235 with gzip and 15,816 with Brotli to an app that imports it. An app that
does not loads none of it.
