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

| Word | Type  | Header                                                                                  |
| ---- | ----- | --------------------------------------------------------------------------------------- |
| 0    | `u32` | Kind: 1 paints, 2 image. Another value is refused.                                      |
| 1    | `f32` | Units per em                                                                            |
| 2–5  | `f32` | Bounds `xMin, yMin, xMax, yMax`: nothing is drawn outside them                          |
| 6    | `u32` | Flags. Bit 0: the bounds are a clip box the font states, so their edges are antialiased |
| 7    | `u32` | Command count, or the image key                                                         |
| 8    | `u32` | Paint count                                                                             |
| 9    | `u32` | Stop count                                                                              |
| 10   | `f32` | An image's pixels per em                                                                |
| 11   | `u32` | Zero                                                                                    |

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
  around the centre.

### Stops: 6 words

`offset`, source, `red, green, blue, alpha`. The source is 0 for the color given and 1 for the text's own color, of
which only `alpha` applies. Offsets rise and need not start at 0 or end at 1; extend modes repeat the span from the
first stop to the last. Colors between stops are interpolated as they are encoded, without premultiplying.

The palette is resolved by the producer, so a renderer never sees palette indices. Variation deltas are applied too.

### Composite modes

The numbers of `COLR`'s `CompositeMode`: 0 clear, 1 source, 2 destination, 3 source over, 4 destination over, 5 source
in, 6 destination in, 7 source out, 8 destination out, 9 source atop, 10 destination atop, 11 xor, 12 plus, 13 screen,
14 overlay, 15 darken, 16 lighten, 17 color dodge, 18 color burn, 19 hard light, 20 soft light, 21 difference,
22 exclusion, 23 multiply, 24 hue, 25 saturation, 26 color, 27 luminosity.

### Outlines

Segments have the layout of `ShapePath.segments`: start, control and end point, a line having its control at the
midpoint. Contours follow each other without a mark and each is closed by its own last segment. Cubics are converted by
the producer. A key names one outline of the font, normally its glyph id, and `0xffffffff` names none. Equal keys of one
font at one place on its axes have equal curves.

### Images

`sbix` and `CBDT` glyphs. The bounds place the image's edges, computed from the strike's offsets and pixels per em.
The producer returns the strike that the instance asks for. It may ask for a number of pixels per em, and gets the
nearest strike that is not smaller, or the largest.

## How it is drawn

One glyph is one instance. The fragment shader runs the glyph's commands and composites them in registers, in
sRGB-encoded and premultiplied color as browsers do, and hands the scene one color and one alpha. From this follows:

- the text's opacity applies to the finished glyph once, never to a layer;
- no composite mode needs an offscreen pass;
- the glyph blends with the scene as text of one color does.

An outline is encoded once however many commands and glyphs name it.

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
  previous step's are unused and their space is reclaimed.
- **One layer changed:** records are immutable. The producer returns another record under another instance, and never
  edits one that a renderer has read.

## Refusals

A producer refuses a paint it cannot express with an error that names the glyph and the paint format, and never leaves a
layer out. A renderer refuses, by name, an unknown kind or command, unbalanced or too deeply nested groups (more than
eight clips and groups inside one another), and a glyph with more curves than its atlas
holds. SVG-in-OpenType glyphs are not covered.
