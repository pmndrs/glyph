---
type: Data Contract
title: Color glyph contract
description: The record a font program returns for one color glyph, and what a renderer does with it, covering layers, paints, gradients, clips, composite modes and image glyphs, with their cache keys.
status: draft
tags: [data, color, emoji, colr, gradient]
sources:
  - id: colr
    resource: https://learn.microsoft.com/en-us/typography/opentype/spec/colr
    title: 'OpenType COLR table'
  - id: path
    resource: ../../../packages/glyph/src/shape/path.ts
    title: ShapePath and its segment layout
  - id: atlas
    resource: ../../../packages/glyph/src/shape/atlas.ts
    title: The outline atlas shapes and color glyphs share
generated:
  by: process:color-glyph-lane
  at: '2026-12-23T00:00:00Z'
---

# Color glyph contract

Status: draft for 0.3.0. The shaping VM writes these records; a renderer reads them. Layout sees neither.
What layout publishes is in `flat-record-contract.md` on `spike/flat-engine`.

## Who does what

- **Layout** publishes which font instance and glyph goes where, as for any glyph. A color glyph is one record in
  drawing order, so its order among neighbouring text needs nothing new.
- **The font program** answers three questions about a font instance. An instance is a font, its normalized axis
  coordinates and its palette.
- **The renderer** asks for a glyph when it is first drawn, encodes the answer into its atlas and draws it as one quad.

| Question       | Answer                                                                                             |
| -------------- | -------------------------------------------------------------------------------------------------- |
| `glyph(id)`    | A record as below, or nothing when the font gives the glyph no color. It is then drawn as text is. |
| `outline(key)` | The curves behind an outline key: `f32` numbers, six per segment.                                  |
| `image(key)`   | The encoded bytes of an image: PNG, JPEG or TIFF, as the font holds them.                          |

Curves and image bytes are separate so that a record stays small and neither is sent again when only a palette
changes. A renderer asks for them only on a cache miss.

## Units

Everything in a record is in font design units, **x right and y up, with the glyph's origin at 0, 0**, as the font
states it. The producer converts nothing. Colors are sRGB-encoded and not premultiplied. All words are little-endian
and 32 bits wide; a word is `u32` or `f32` as marked.

## The record

A header of 12 words, then the commands, the paints and the stops, each a dense array.

| Word | Type  | Header                                                                                                                                          |
| ---- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | `u32` | Kind: 1 paints, 2 image. Another value is refused.                                                                                              |
| 1    | `f32` | Units per em                                                                                                                                    |
| 2–5  | `f32` | Bounds `xMin, yMin, xMax, yMax`: nothing is drawn outside them                                                                                  |
| 6    | `u32` | Flags. Bit 0: the bounds are a clip box the font states, so their edges are antialiased. Bit 1: the image is mirrored left to right inside them |
| 7    | `u32` | Command count, or the image key                                                                                                                 |
| 8    | `u32` | Paint count. For an image: the outline drawn over it, or `0xffffffff` for none                                                                  |
| 9    | `u32` | Stop count                                                                                                                                      |
| 10   | `f32` | An image's pixels per em                                                                                                                        |
| 11   | `u32` | Zero                                                                                                                                            |

The bounds may be larger than the ink, never smaller. A producer that has no clip box unites the control boxes of the
outlines. A record of no commands draws nothing, as a space does.

### Commands: 10 words

| Word | Type  | Meaning                                                                     |
| ---- | ----- | --------------------------------------------------------------------------- |
| 0    | `u32` | Low byte: 1 `fill`, 2 `clip`, 3 `group`, 4 `pop`. Bit 8: even-odd fill rule |
| 1    | `u32` | Outline key, or `0xffffffff` for everything inside the bounds               |
| 2    | `u32` | `fill`: paint index. `group`: composite mode                                |
| 3    | `u32` | Zero                                                                        |
| 4–9  | `f32` | Outline transform `xx, yx, xy, yy, dx, dy`, from the outline to the glyph   |

Commands run in order, back to front, onto a transparent layer.

- **`fill`** paints one paint where the outline covers, over what the layer holds.
- **`clip` … `pop`** draws what lies between onto a layer of its own, multiplies it by the outline's coverage, and
  puts it over the layer below.
- **`group` … `pop`** draws what lies between onto a layer of its own and composites it, as the source, onto the layer
  below with the group's mode.

Clips and groups nest and are balanced. The point `(x, y)` of an outline lies at
`(xx * x + xy * y + dx, yx * x + yy * y + dy)`.

A `COLR` paint tree becomes commands like this:

| Paint                                     | Commands                                                                              |
| ----------------------------------------- | ------------------------------------------------------------------------------------- |
| Version 0 layers                          | One `fill` per layer                                                                  |
| `PaintGlyph` over a solid or gradient     | One `fill`                                                                            |
| `PaintGlyph` over anything else           | `clip`, the child, `pop`                                                              |
| `PaintColrLayers`                         | Each layer in turn                                                                    |
| `PaintColrGlyph`                          | The commands of that glyph; its clip box becomes a `clip` with a rectangle as outline |
| `PaintComposite`                          | `group` source-over, backdrop, `group` mode, source, `pop`, `pop`                     |
| A solid or gradient under no `PaintGlyph` | `fill` with the key `0xffffffff`                                                      |
| `PaintTransform` and its relatives        | No command: multiplied into the transforms of the outlines and paints below them      |

A transform above a `PaintGlyph` moves its outline and its paint. One below it moves the paint alone, so a command and
its paint each carry the whole transform to glyph space.

### Paints: 16 words

| Word  | Type  | Meaning                                                                                        |
| ----- | ----- | ---------------------------------------------------------------------------------------------- |
| 0     | `u32` | Low byte: 0 solid, 1 linear, 2 radial, 3 sweep. Second byte: extend 0 pad, 1 repeat, 2 reflect |
| 1     | `u32` | First stop                                                                                     |
| 2     | `u32` | Number of stops: 1 for a solid, at least 1 for a gradient                                      |
| 3     | `u32` | Zero                                                                                           |
| 4–9   | `f32` | Geometry, below                                                                                |
| 10–15 | `f32` | Transform `xx, yx, xy, yy, dx, dy`, from the geometry's space to the glyph                     |

- **Linear:** `x0, y0, x1, y1, x2, y2`, the three points `COLR` has. The third turns the line that colors run along;
  a gradient without one puts it a quarter turn from the second around the first.
- **Radial:** `x0, y0, r0, x1, y1, r1`. The larger of the two solutions with a radius of at least zero counts, and where
  there is none nothing is painted.
- **Sweep:** `x, y, start, end`, then two zeros. Angles are in turns, measured from +x toward +y, and lie on `[0, 1)`
  around the centre. An end before the start runs the colors the other way round, in every extend mode; Chromium does
  the same. An end equal to the start makes an edge there when padded, and paints nothing otherwise.

A linear gradient without a length, or whose third point lies along it, paints nothing, as OpenType says. Chromium 149
paints the first color instead. That, and stops at one offset, are the only 2 of 64 cases in
`benches/src/color-rules.ts` where Glyph and Chromium's own `COLR` drawing disagree.

### Stops: 6 words

`offset`, source, `red, green, blue, alpha`. The source is 0 for the color given and 1 for the text's own color, of
which only `alpha` applies. Offsets rise and need not start at 0 or end at 1; extend modes repeat the span from the
first stop to the last. Colors between stops are interpolated as they are encoded. Whether they are multiplied by
their alpha first is bit 16 of the paint's word 0. A `COLR` producer leaves it clear: the `COLR` chapter does not say,
and Chromium 149 draws halfway from opaque red to transparent blue as `124, 0, 131` at alpha 125, both from a `COLR`
font and from a canvas gradient, which is the unpremultiplied answer.

All stops at one offset make an edge there when padded, and paint nothing when repeated or reflected.

The palette is resolved by the producer, so a renderer never sees palette indices. Variation deltas are applied too.

### Composite modes

The numbers of `COLR`'s `CompositeMode`: 0 clear, 1 source, 2 destination, 3 source over, 4 destination over, 5 source
in, 6 destination in, 7 source out, 8 destination out, 9 source atop, 10 destination atop, 11 xor, 12 plus, 13 screen,
14 overlay, 15 darken, 16 lighten, 17 color dodge, 18 color burn, 19 hard light, 20 soft light, 21 difference,
22 exclusion, 23 multiply, 24 hue, 25 saturation, 26 color, 27 luminosity.

### Outlines

Segments have the layout of `ShapePath.segments`: start, control and end point, a line having its control at the
midpoint. Contours follow each other without a mark and each is closed by its own last segment. Cubics are converted by
the producer. An outline is moved so that its box starts at the left side bearing `hmtx` gives the glyph, as FreeType and
Chromium do, layer by layer. A key names one outline of the font, normally its glyph id, and `0xffffffff` names none. Equal keys of one
font at one place on its axes have equal curves. A producer keeps the key of an outline that a moved axis leaves alone,
so that its curves are not sent again.

### Images

`sbix` and `CBDT` glyphs. The bounds place the image's edges, computed from the strike's offsets and pixels per em.
When an `sbix` table's flags ask for outlines
as well (bit 1), word 8 names the glyph's own outline, and the renderer draws it over the image, nonzero, in the text's
color; without the bit it is never drawn. A `CBDT` glyph has none.

The text's color does not tint an image: only the text's alpha and opacity apply, once, to image and outline together.

An `sbix` graphic of type `dupe` is another glyph's, once, and one of type `flip`, which Apple's emoji font uses without
documenting it, is another glyph's mirrored left to right. An image lies at its offset from the lower left corner of the
glyph's own outline box after its side bearing, as Core Text places it; the specification says the glyph's origin,
and the two agree in Apple's font to within one unit. Core Text also cuts an image off at that box, which
Glyph does not.

The producer returns the smallest strike of at least 120 pixels per em, which is what a tile holds, or else the largest
that has the glyph.

The baked-in reader refuses these by the glyph's name: `sbix` types other than `png `, `jpg `, `dupe` and `flip`; an
image drawn under its outline; `CBDT` image formats other than 17, 18 and 19; and strikes whose pixels are not square.

## Which table wins

A font may hold several. The producer picks per glyph the first of these that has the glyph:

1. `COLR`, version 1 before version 0
2. `SVG `, once records can be made from it
3. `sbix`
4. `CBDT`
5. The outline, in the text's color

Curves come before pixels because they stay sharp. OpenType prescribes no order. Chromium 149, given fonts with every
combination of the tables (`benches/src/color-tables.ts`), draws `COLR` before `sbix` before `CBDT`, and never `SVG `. A `COLR` glyph
that is refused is an error and does not fall to the next table, since that would hide what is missing.

## What a hostile font meets

| Limit                                                   | Who refuses | At                                      |
| ------------------------------------------------------- | ----------- | --------------------------------------- |
| Commands of one glyph, after `PaintColrLayers` unrolls  | Both        | 4096                                    |
| Stops of one paint                                      | Both        | 256                                     |
| Clips and groups inside one another                     | Both        | 8                                       |
| Depth of the paint tree                                 | Producer    | 64                                      |
| A `PaintColrGlyph` or `PaintColrLayers` inside itself   | Producer    | The first repeat on the way to the root |
| Curves of one outline that cross one band               | Renderer    | 4095                                    |
| Curves, headers or paints drawn at once by one instance | Renderer    | 8192 lines of 1024 texels               |
| Width or height of an image, read before it is decoded  | Renderer    | 1024 pixels                             |
| Numbers that are not finite, or beyond 2^24 units       | Producer    | Any                                     |

A tree without a cycle can still unroll to more commands than any memory holds, by naming one list twice at every
level. A producer therefore counts while it unrolls and stops at the limit, not after. Each refusal names the glyph. A paint that
contains itself is refused when the font is baked, and at run time for a font that was not baked.

## SVG in OpenType is open

It is not excluded. `parseSvg` reads path data, basic shapes, transforms, fill rules, strokes, solid colors and
gradients, and could write these records when a font is baked. Missing for that:

- `clipPath`;
- groups with an opacity, which become a `group` trimmed by a solid of that alpha under destination in;
- strokes, which a record does not hold: they would have to become outlines first;
- `context-fill`, and palette colors named as `var(--color0, …)`;
- gzip-compressed documents, and one document that holds many glyphs under `id="glyph12"`;
- a flipped y axis, which one transform handles.

`mask`, `filter`, `pattern`, text and animation have no record and would be refused by name.

## How it is drawn

One glyph is one instance and one quad, in text order. Layers combine in sRGB-encoded, premultiplied color as browsers
do, and the result is one color and one alpha, from which follows:

- the text's opacity applies to the finished glyph once, never to a layer;
- no composite mode needs an offscreen pass;
- the glyph blends with the scene as text of one color does.

An outline is encoded once however many commands and glyphs name it. [What it costs](color-glyph-cost.md) decided the
rest, and a producer cannot tell the difference.

**Folding.** When a glyph is first drawn, whatever comes to one color is made one: an outline clipping a stack of solids
is one outline in one color. All 6,216 color glyphs of Geist Mono Highlight, each seven solids composited inside an
outline, fold to one fill.

**A glyph of one outline in one color** is drawn from its outline by the text shader, sharp at any size. The outline and
color are read once per corner of the quad, as those of ordinary text are.

**All others show a tile.** A tile costs less than two layers do, at any size. A glyph that uses the text's own color
among others never has one, because one tile holds one picture; its commands run on every pixel. An image has nothing but
its tile, so it always gets one, and is drawn no sharper than the 120 texels the tile holds.

The font often has more: Apple's largest strike is 160 pixels per em, a third sharper. A tile for it would be 168 texels
square and 576 would fit a page instead of 1024, so every emoji on the page would take 1.8 times the memory for the few
drawn larger than 120 pixels. Tiles of two sizes would keep that for text that is large. They need an estimate, before
the pass, of how large each text is on screen, and are not built.

| Tiles            |                                                                                                                                                                                                                                 |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Size             | One: 128 texels square, the longer side of the glyph filling 120 of them                                                                                                                                                        |
| Padding          | 4 texels, inside the cell; coordinates are clamped to the cell by half of what a pixel spans                                                                                                                                    |
| Mipmaps          | Five levels, down to 8 texels a cell; smaller text keeps the last level                                                                                                                                                         |
| Texture          | One per renderer for all fonts, `rgba8`, premultiplied and sRGB-encoded                                                                                                                                                         |
| Memory           | 512 texels square at first, doubled to 1024 and 2048: 16, 64 and 256 tiles; 1.3, 5.6 and 22 MB. Images alone may double it to 4096 and then add pages of the same size: 85 MB for each 1024 images                              |
| Full             | The tile longest unseen is given up. One the pass itself shows never is: the next glyph draws directly, the next image takes a further page. Past 16 pages, 16,384 images in one pass, an error says that the rest are left out |
| Growth           | Cells keep their places; the GPU copies them into the larger texture, so no decoded image is kept                                                                                                                               |
| Another renderer | Has tiles of its own, so a lost device that comes back as a new renderer draws them again                                                                                                                                       |

**Zoom and rotation.** The fragment decides from its own derivatives, so distance and tilt need nothing from the CPU.
Where a pixel spans a texel or more it shows the tile, trilinear and four times anisotropic. From there to 0.7 of a
texel it blends into the glyph's commands run directly, and below that only those are seen.

**Compilation.** No frame waits for a color shader. A color glyph is blank and keeps its space until the shader it needs
has compiled in the background, and ordinary text beside it is drawn from the first frame. There are two: a small one for
glyphs of one outline in one color, which is ready first, and one that shows tiles and runs commands.
`colorGlyphsReady(renderer)` resolves when nothing is compiling.

**Other renderers.** This describes Three.js. TypeGPU does the same with the same tile cache. PixiJS 3D differs:

- A glyph of several layers has no tile there. Its commands run on every pixel, which draws the same picture and costs more.
- Text there keeps its meshes and never says when it is seen, so pictures stay as long as their font: 32 to a row in a
  texture 4096 texels wide, up to the same 16 pages. The texture belongs to the font, not to the renderer, and a copy in
  memory is kept for its growth and for other renderers.
- It encodes its output by a gamma of 2.2, so a font's colors are decoded by the same and come out as the font states
  them. The text's own color is off by up to 8 of 255 in the darkest colors, as it is for ordinary text there.

## Cache keys

| What                | Key                                    | Changes with          |
| ------------------- | -------------------------------------- | --------------------- |
| Outline curves      | font, axis coordinates, outline key    | Axis coordinates only |
| Commands and paints | font, axis coordinates, palette, glyph | Any of them           |
| Image               | font, strike, image key                | Nothing               |
| A glyph's place     | layout's, not a color concern          | Layout                |

Axis coordinates are the normalized `F2Dot14` values, after `avar`.

- **Another palette or text color:** the text color is an input of the shader and changes no record. A palette is
  another instance: its commands are read again and its curves are found in the cache.
- **Axes that move:** each step is another instance. Its records and curves are read again, for the glyphs drawn. The
  previous step's are unused and their space is reclaimed. A renderer can be told of a step in two ways:
  - As another font. The last text that leaves a font gives back its textures. A new font needs a new material, so text
    is blank until its shader has compiled, which suits a change and not a movement.
  - `ColorGlyphTable.move(source)`, internal until the producer has instances. Glyphs keep their rows and those drawn are
    encoded again for the next frame. In that frame they run their commands and have no tile, so no tile is drawn for one
    frame; tiles return in the first frame without a move. Pictures keep theirs. Every curve is read again, also when
    only the palette changed. Three.js and TypeGPU can do this. PixiJS 3D copies a glyph's record into its
    meshes and can only change fonts.
- **One layer changed:** records are immutable. The producer returns another record under another instance, and never
  edits one that a renderer has read.

## Refusals

A producer refuses a paint it cannot express with an error that names the glyph and the paint format, and never leaves a
layer out. A renderer refuses, by name, an unknown kind or command, unbalanced or too deeply nested groups (more than
eight clips and groups inside one another), and a glyph with more curves than its atlas
holds.

The font baker refuses a Unicode subset that keeps more than 65,536 `COLR` layers, because skera 0.5.1, which writes the
subset, numbers them with 16 bits and gives later glyphs the layers of others. Noto Color Emoji has 73,869. A bake of
every code point carries the font's own `COLR` and `CPAL` and has no such limit.
