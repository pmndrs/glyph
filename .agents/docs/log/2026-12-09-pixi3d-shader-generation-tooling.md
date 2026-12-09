---
type: Log Entry
title: "PixiJS 3D shader generation uses TypeGPU's Node hooks, snippets and namespaces"
generated:
  by: process:docs-new
  at: '2026-12-09T11:27:20Z'
---

The generator behind the [PixiJS 3D renderer](../packages/glyph.md)'s shaders,
[packages/glyph/scripts/generate-pixi3d-shaders.mjs](../../../packages/glyph/scripts/generate-pixi3d-shaders.mjs), now
uses three TypeGPU features in place of its own workarounds. The committed `src/pixi3d/generated/shaders.ts` is
byte-identical.

- `unplugin-typegpu/node` installs synchronous module hooks. The generator installs them and imports the `'use gpu'`
  Slug specialization directly, instead of transforming it into a temporary `.mjs` and importing that.
- `slugHeaderWidthAccessor` is bound to a raw code snippet named `GLYPH_SLUG_HEADER_WIDTH`, instead of a marker value
  replaced in the resolved text.
- The both-stage and fragment-only GLSL headers of MSDF and Slug resolve in one TypeGPU namespace, so the fragment
  header leaves out what the shared header defined, instead of having its repeated blocks filtered out by name. The
  check that no name is defined twice across the two stays.

The hooks are scoped to that one file. The built shader modules already carry their metadata, and on
`unplugin-typegpu` 0.12.9 compiling them again renames their structs after their minified identifiers
(`SlugShaderGlyph` became `f`).

Checked: `pnpm --filter @pmndrs/glyph check` exits 0 (it reruns the generator with `--check`), and the 46
`tests/package/pixi3d-*.test.mjs` pass. `benchmark:pixi3d-parity` on WebGPU and WebGL2 printed the same table as
`main` with byte-identical images for all 32 scenes, both with this change on `unplugin-typegpu` 0.12.7 and on the
toolchain bump below it, whose PixiJS 3D sources are identical.
