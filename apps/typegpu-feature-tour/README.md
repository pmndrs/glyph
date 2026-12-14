# TypeGPU feature tour

Twelve panels of Glyph text drawn through `@pmndrs/glyph/typegpu` into one caller-owned render pass, after the app's own
instanced-rectangle pipeline (panel backgrounds, the selection and the caret): the same panels as the
[PixiJS 3D](../pixi3d-feature-tour/README.md), [React Three Fiber](../r3f-feature-tour/README.md) and
[TresJS](../tres-feature-tour/README.md) tours, held to the same checks.

Run `mise exec -- pnpm scripts run typegpu:tour:dev` from the workspace root and open the printed URL.
`mise exec -- pnpm scripts run typegpu:tour:live-check` builds the app and runs the shared checks in headless Chromium.

| Panel                    | What it exercises                                                                 |
| ------------------------ | --------------------------------------------------------------------------------- |
| Raster formats           | The same words at 32 px through Bitmap, MSDF and Slug                             |
| Justify and align        | A justified paragraph, and centred and end-aligned lines in an exact width        |
| Columns                  | One paragraph flowing through two columns of a fixed-height box                   |
| Overflow                 | `overflow: 'ellipsis'` and `'clip'` in a fixed height, and `maxLines`             |
| Outline, shadow, opacity | The paint effects and letter spacing                                              |
| Scripts and direction    | Arabic right to left, Devanagari, and a line holding both directions              |
| Caret and selection      | The shared editor: click, type, arrows, Shift to extend, double click for a word  |
| Live reflow              | A paragraph whose width changes every frame, and a Bitmap counter whose text does |
| Moving labels            | 48 labels in three formats moved every frame without being shaped again           |
| Per-glyph shader         | `glyphInfo`: each glyph rides a wave and takes its own colour                     |
| Rich spans and drop cap  | `txt` and `span`: colour, size, spacing, underline, line-through, and a drop cap  |
| Flow around a shape      | `flow`: one region with a disc cut out of it                                      |

The content, the editor and the checks live in [`feature-tour-shared`](../feature-tour-shared/README.md). The checks read
each text's own queries and one frame per requested time: every plain text's drawn ink must sit within 2 px of the ink
box its layout reports, and each panel adds its own facts (a justified line ends at the margin, nothing is drawn below
a clipped box or in the gutter between columns, the caret and selection are drawn where the text says they are).
