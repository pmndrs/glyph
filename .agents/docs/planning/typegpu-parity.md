---
type: Plan
title: 'TypeGPU parity matrix'
description: 'What the TSL shaders and Three Text support, what each TypeGPU surface supports, each gap with its source location and size, and what still separates TypeGPU from being the authoritative shader source.'
status: draft
sources:
  - id: tsl-library
    resource: ../../../packages/glyph/src/shaders/tsl/index.ts
    title: TSL shader library
  - id: typegpu-library
    resource: ../../../packages/glyph/src/shaders/typegpu/index.ts
    title: TypeGPU shader library
  - id: three-typegpu
    resource: ../../../packages/glyph/src/three/typegpu.ts
    title: Three with TypeGPU shaders
  - id: direct-renderer
    resource: ../../../packages/glyph/src/typegpu/internal/renderer.ts
    title: Direct TypeGPU renderer
  - id: pixi-generator
    resource: ../../../packages/glyph/scripts/generate-pixi3d-shaders.mjs
    title: Ahead-of-time generator for PixiJS 3D
generated:
  by: process:package-concept
  at: '2026-12-14T18:00:00Z'
---

# TypeGPU parity matrix

TSL is the authoritative shader source. This matrix lists what must be equal before TypeGPU can take that role in 0.3.0.
It was read from source and tests at `832fc67b6` (0.2.0 plus the four feature tours); line numbers are from that commit
and paths are under `packages/glyph/src/`. Sizes: S is under a day, M one to three days, L more.

States: **yes** works today; **closed** was a gap at `832fc67b6` and is closed on this branch; **open** is missing.

## Shader libraries: `shaders/tsl` against `shaders/typegpu`

| Feature                                | TypeGPU state | Where the gap is                                                                                                                                             | Size |
| -------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---- |
| Bitmap position, coverage, paint       | yes           |                                                                                                                                                              |      |
| Bitmap pixel snapping                  | yes           | `snapClipAxis`                                                                                                                                               |      |
| Snapped decoration placement           | yes, private  | `snapDecorationClipAxis` is not exported from `shaders/typegpu/index.ts`; TSL's `pixelSnappedDecorationClipPosition` is private too                          |      |
| MSDF fill, median, screen-pixel range  | yes           |                                                                                                                                                              |      |
| MSDF outline and drop shadow           | yes           |                                                                                                                                                              |      |
| MSDF effect selection per program      | open          | TSL leaves an unused effect out (`tsl/msdf-shader.ts:134-160`); `msdfRenderDetailed` always composes both (`typegpu/msdf-shader.ts:229`)                     | S    |
| MSDF trimmed quads                     | open          | no library function: the rule is written once in TSL (`shared/msdf-quad-tsl.ts:57`) and again in the direct renderer (`typegpu/internal/msdf.ts:137`)        | M    |
| MSDF single-channel atlas              | open          | `distanceField` exists in TSL only (`shared/msdf-quad-tsl.ts:113`); the direct renderer has its own (`typegpu/internal/msdf.ts:68`)                          | S    |
| Slug bands, solve, dilation            | yes           |                                                                                                                                                              |      |
| Slug fill rule, weight, stem darkening | yes           | `slugRenderWithOptions`                                                                                                                                      |      |
| Slug coverage at a caller's coordinate | yes           | `slugRender(glyph, coordinate)` is the same integral                                                                                                         |      |
| Slug curve decode                      | yes           | the portable decode is arithmetic (`typegpu/slug/slug-texture.ts:51`); TSL uses the `unpackHalf2x16` builtin. A slot selects the builtin but is not exported | S    |
| Decorations, packed sRGB colour        | yes           | `decorationPaint`                                                                                                                                            |      |
| Colour space                           | yes           | both libraries return unpremultiplied linear colour                                                                                                          |      |
| Glyph placement, indexed transforms    | host-owned    | each host reads its own tables: TSL in `three/internal/material-realizer.ts`, TypeGPU in `typegpu/internal/pipeline.ts:150`                                  |      |

## Three: `/three/typegpu` against `/three`

Both entries share every module of the Three integration except the shader set (`three/internal/shader-set.ts`), so these
are equal by construction: spans, flow, columns, overflow, editing, `onLayout`, `TextGroup` batching, frustum culling and
`boundsPadding`, caller materials (`defineTextMaterial`), `glyphInfo`, `split()`, capacities, `bitmapFilter`,
`msdfAtlas: 'sdf'` and external raster formats (whose author supplies the TSL program).

| Feature                                      | State  | Where the gap is                                                                                                                                                       | Size |
| -------------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| Every program on WebGPU and WebGL2           | yes    | `benchmark:v1-bitmap -- --typegpu`                                                                                                                                     |      |
| Pixel comparison with the TSL programs       | open   | no proof compares the two: `v1-bitmap` runs one library at a time, `typegpu-parity` compares the direct renderer                                                       | M    |
| MSDF effect selection                        | open   | `resources.effects` only sizes the quad (`three/typegpu/internal/msdf-shader.ts:44`); plain text still computes both effects                                           | S    |
| Vertex glue authored in TSL                  | open   | `trimmedCell`, `conditionalShadowSample` (`shared/msdf-quad-tsl.ts`) and `slugVertexPosition` (`shared/slug-vertex-tsl.ts`) are TSL in both entries                    | M    |
| Cast and received shadows (pull request 378) | no gap | `castInk` reads `coverage`, `fillCoverage` and `outlineCoverage`, which the TypeGPU set returns. 378's own proof runs both libraries. It needs no new TypeGPU function |      |
| `@typegpu/three`                             | bridge | `toTSL` emits a WGSL or GLSL function Three parses; resources are sampled by TSL at the boundary because a GLSL ES function cannot take Three's samplers               |      |

378 and effect selection touch the same adapter: when an effect is left out, `outlineCoverage` must be a zero node, as
TSL returns, because `castInk` reads it only for a program that composes the outline.

## Direct renderer: `/typegpu` against Three `Text`

| Feature                                 | State | Where the gap is                                                                                                                                                                                                                        | Size |
| --------------------------------------- | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| Flow regions and exclusions             | open  | no option (`typegpu/text.ts:45`), not forwarded (`:431`)                                                                                                                                                                                | S    |
| Spans: fonts, formats and styles        | open  | `text: string` (`typegpu/text.ts:47`); `replace` rebases none (`:348`)                                                                                                                                                                  | S    |
| Decorations                             | open  | refused (`typegpu/text.ts:456`), no codec program (`typegpu/internal/codec.ts:53`), no draw                                                                                                                                             | M    |
| Snapped decorations                     | open  | follows decorations                                                                                                                                                                                                                     | S    |
| `glyphInfo` for decorations             | open  | follows decorations                                                                                                                                                                                                                     | S    |
| Columns, overflow, drop caps, anchors   | yes   |                                                                                                                                                                                                                                         |      |
| Outline, shadow, opacity                | yes   |                                                                                                                                                                                                                                         |      |
| Bitmap, MSDF, Slug, `bitmapFilter`, SDF | yes   |                                                                                                                                                                                                                                         |      |
| Editing geometry, `replace`, `onLayout` | yes   |                                                                                                                                                                                                                                         |      |
| Batching across texts                   | yes   | one draw per run of compatible records                                                                                                                                                                                                  |      |
| `transformPosition`, `transformColor`   | yes   | per config. Three's materials are per text and per span                                                                                                                                                                                 |      |
| Materials per text or span              | open  | only the private snapping material exists (`typegpu/internal/bindings.ts:18`). Needs a public API                                                                                                                                       | L    |
| Rotation and scale per text             | open  | the transform table holds one `vec2f` (`typegpu/internal/renderer.ts:99`). Needs a public API                                                                                                                                           | M    |
| Groups: visibility, order, `batching`   | open  | named roots separate draws; a text has no visibility or order. Needs a public API                                                                                                                                                       | M    |
| Culling                                 | open  | every accepted text is recorded (`typegpu/internal/renderer.ts:138`); Three bounds each draw (`three/internal/draw-bounds.ts`). A caller's `transformPosition` hides where a text lands, so this needs an API for the visible rectangle | M    |
| `split()`                               | open  | Three `text.ts:1638`                                                                                                                                                                                                                    | M    |
| Ink bounds without a draw               | open  | Three `boundingBox`, PixiJS `measureInk()`; TypeGPU has `glyphs().inkBounds`, which copies the layout                                                                                                                                   | S    |
| Property lists in `style` and `layout`  | open  | Three takes nested lists; TypeGPU and PixiJS 3D take one object                                                                                                                                                                         | S    |
| External raster formats                 | open  | `createResource` refuses them (`typegpu/internal/resources.ts:120`); Three has `raster-program-registry.ts`                                                                                                                             | L    |
| WebGL2                                  | no    | the renderer records into a WebGPU pass                                                                                                                                                                                                 |      |

## Ahead-of-time compilation

`scripts/generate-pixi3d-shaders.mjs` resolves the built TypeGPU library to the strings in `pixi3d/generated/shaders.ts`,
and `--check` fails when they are stale. It emits WGSL and GLSL ES 3.0 **functions**: Bitmap UV, position and paint; snap;
MSDF position, UV, clamp and render; Slug dilation and coverage; decoration paint. PixiJS 3D's shader bits own everything
around them.

| Needed for a renderer that ships only generated code     | State | Gap                                                                                                                            | Size                         |
| -------------------------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------- |
| Functions for every technique, WGSL and GLSL             | yes   |                                                                                                                                |                              |
| Functions for trimming, effect selection, single channel | open  | not in the library, so not generated                                                                                           | S after the library has them |
| Decoration position                                      | open  | `decorationPosition` is in the library; the generator leaves it out and `pixi3d/internal/mesh.ts` writes the corners itself    | S                            |
| Entry points with bindings and varyings                  | open  | only the direct renderer has them, in WGSL, resolved at run time against a device (`typegpu/internal/msdf.ts`, `resources.ts`) | L                            |
| A generator a renderer other than PixiJS 3D can use      | open  | names, stage split and texture access are PixiJS 3D's (`scripts/support/pixi3d-slug-shader-source.js`)                         | M                            |
| GLSL resource access                                     | open  | `@typegpu/gl` emits no texture or storage declarations that Three or PixiJS accept; each host supplies loaders through slots   | per host                     |
