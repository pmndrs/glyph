# Feature tour: shared content and checks

The two feature tours, [PixiJS 3D](../pixi3d-feature-tour/README.md) and [TypeGPU](../typegpu-feature-tour/README.md),
draw the same panels from this package and pass the same checks. Nothing here imports a renderer.

- `src/content.ts`: the panel grid, the palette, the copy, and every text that is plain data (`specs`): font, format,
  string, style, layout and constraints. The animated panels are functions of a time in seconds.
- `src/editor.ts`: a caret and a selection over one text, built only from `caret`, `hitTest`, `move`, `boundary`,
  `rangeRects` and `replace`, which every integration's retained text answers.
- `src/verify.ts`: `verifyTour(tour)`. A tour supplies its texts by key and one captured frame per requested time; the
  checks hold each panel's layout facts and its drawn pixels to what the content asks for.
- `assets/`: the baked fonts and their licenses. Inter carries Bitmap (a 32 px strike), MSDF and Slug; Amiri and Noto
  Sans Devanagari are Slug subsets of the characters the tour shows.

A panel that needs a capability an integration lacks is left out of that integration's grid: `layoutTour(['spans',
'decorations', 'flow'])` is the PixiJS 3D tour, `layoutTour([])` the TypeGPU one.

Regenerate the fonts with `mise exec -- pnpm --filter @pmndrs/glyph-feature-tour-shared bake`; the package check verifies
the committed bytes without rewriting them.
