# TresJS feature tour

Twelve panels of Glyph text drawn through `@pmndrs/glyph/vue` in one `<TresCanvas>` with an orthographic camera whose
world units are layout pixels. Every text is a `<Text>` component: fonts come from the `useBitmap`, `useMsdf` and
`useSlug` composables, the moving labels share a `<TextGroup>`, rich text is nested `<Text>` runs, and every animation
renders from one `seconds` ref. Add `?backend=webgl` to draw through Three's WebGL2 backend instead of WebGPU; the live
check runs both.

Run `mise exec -- pnpm scripts run tres:tour:dev` from the workspace root and open the printed URL.
`mise exec -- pnpm scripts run tres:tour:live-check` builds the app and runs the shared checks in headless Chromium.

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
| Rich spans and drop cap  | Nested `<Text>` runs: colour, size, spacing, underline, line-through, a drop cap  |
| Flow around a shape      | `flow`: one region with a disc cut out of it                                      |

A Three renderer with its default sRGB output blends in linear light, and the tour's page, like a 2D canvas and like
the other tours, blends in display space. So the renderer has no output transform and the page's handle is created with
a text material that encodes for display before blending: `PAGE_OUTPUT` and `pageTextMaterial` in
[`feature-tour-shared/src/three.ts`](../feature-tour-shared/src/three.ts). With Three's default output every check
but one passes: 40% ink over a panel is drawn at red 162 where the display-space blend the check expects is 111.

The content, the editor and the checks live in [`feature-tour-shared`](../feature-tour-shared/README.md). The checks read
each text's own queries and one frame per requested time: every plain text's drawn ink must sit within 2 px of the ink
box its layout reports, and each panel adds its own facts (a justified line ends at the margin, nothing is drawn below
a clipped box or in the gutter between columns, the caret and selection are drawn where the text says they are).
