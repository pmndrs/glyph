# Feature tour: shared content and checks

The four feature tours, [React Three Fiber](../r3f-feature-tour/README.md), [TresJS](../tres-feature-tour/README.md),
[PixiJS 3D](../pixi3d-feature-tour/README.md) and [TypeGPU](../typegpu-feature-tour/README.md), draw the same panels
from this package and pass the same checks. A tour holds only its renderer's glue: how a text is created or mounted,
how a rectangle is filled, and how a frame is drawn. The package's main entry imports no renderer.

- `src/content.ts`: the panel grid, the palette, the copy, and every text as data (a `TextSpec`): font, format,
  string, style, layout and constraints. `plainSpecs(layout)` is every text that never changes; the animated and rich
  panels are specs too, as functions of a time in seconds (`liveSpecs`, `motionSpec`) or with the extra input their
  capability takes (`richSpecs` with runs, `flowSpec` with regions). `specOrigin`, `specLayout` and `pickFont` turn a
  spec into what a text call or component takes.
- `src/editor.ts`: a caret and a selection over one text, built only from `caret`, `hitTest`, `move`, `boundary`,
  `rangeRects` and `replace`, which every integration's retained text answers. `controlledText` is the same text when
  a framework's state owns its string, and `editorMarks` the rectangles a tour fills for the caret and the selection.
- `src/input.ts`: the pointer and keyboard events of the editing panel, bound to any canvas.
- `src/registry.ts`: the texts a tour has created or mounted, by key, for the checks.
- `src/page.ts`: the camera frustum and the transforms that put the page in a Y-up scene, as plain numbers.
- `src/verify.ts`: `verifyTour(tour)`. A tour supplies its texts by key and one captured frame per requested time; the
  checks hold each panel's layout facts and its drawn pixels to what the content asks for.
- `src/capture.ts`: reading a frame from a canvas, and `verifyMountedTour` for a tour whose framework owns the frame
  loop.
- `src/three.ts` (the `./three` entry, the only module that imports a renderer): the per-glyph wave as a Three text
  material, shared by the React and Vue tours.
- `src/style.css`, `vite.ts`, `scripts/run-live-check.mts`: the page's stylesheet, the Vite plugin that ships the font
  licenses, and the process side of every live check.
- `assets/`: the baked fonts and their licenses. Inter carries Bitmap (a 32 px strike), MSDF and Slug; Amiri and Noto
  Sans Devanagari are Slug subsets of the characters the tour shows.

A panel that needs a capability an integration lacks is left out of that integration's grid: `layoutTour(['spans',
'decorations', 'flow'])` is the React Three Fiber, TresJS and PixiJS 3D tours, `layoutTour([])` the TypeGPU one.

Regenerate the fonts with `mise exec -- pnpm --filter @pmndrs/glyph-feature-tour-shared bake`; the package check verifies
the committed bytes without rewriting them.
