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

| Feature                                  | TypeGPU state   | Where the gap is                                                                                                                                                                                                                                                        | Size |
| ---------------------------------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| Bitmap position, coverage, paint         | yes             |                                                                                                                                                                                                                                                                         |      |
| Bitmap pixel snapping                    | yes             | `snapClipAxis`                                                                                                                                                                                                                                                          |      |
| Snapped decoration placement             | yes, private    | `snapDecorationClipAxis` is not exported from `shaders/typegpu/index.ts`; TSL's `pixelSnappedDecorationClipPosition` is private too. See decision 1                                                                                                                     |      |
| MSDF fill, median, screen-pixel range    | yes             |                                                                                                                                                                                                                                                                         |      |
| MSDF outline and drop shadow             | yes             |                                                                                                                                                                                                                                                                         |      |
| MSDF effect selection per program        | closed, private | `msdfFillCoverage`, `msdfOutlineCoverage` and `msdfShadowCoverage` (`typegpu/msdf/distance.ts`) are what both integrations compose. The exported `msdfRenderDetailed` still composes both effects. See decision 1                                                       |      |
| MSDF trimmed quads                       | closed, private | `msdfTrimmedCell` (`typegpu/msdf/trim.ts`), used by the direct renderer and `/three/typegpu`. See decision 1                                                                                                                                                            |      |
| MSDF single-channel atlas                | yes             | no shader function is needed: the host's sample source returns the one channel four times (`typegpu/internal/msdf.ts`, `shared/msdf-quad-tsl.ts`)                                                                                                                       |      |
| Slug bands, solve, dilation, quad corner | yes             | `typegpu/slug/core/quad.ts` holds the corner, normal and em coordinate both hosts derived by hand                                                                                                                                                                       |      |
| Slug fill rule, weight, stem darkening   | yes             | `slugRenderWithOptions`                                                                                                                                                                                                                                                 |      |
| Slug coverage at a caller's coordinate   | yes             | `slugRender(glyph, coordinate)` is the same integral                                                                                                                                                                                                                    |      |
| Slug curve decode                        | yes             | the portable decode is arithmetic (`typegpu/slug/slug-texture.ts:51`); TSL uses the `unpackHalf2x16` builtin. `slugUnpackHalvesSlot` selects the builtin but is not exported, and `/three/typegpu` does not bind it. Pixels agree; the cost under Three is not measured | S    |
| Decorations, packed sRGB colour          | yes             | `decorationPaint`                                                                                                                                                                                                                                                       |      |
| Colour space                             | yes             | both libraries return unpremultiplied linear colour                                                                                                                                                                                                                     |      |
| Glyph placement, indexed transforms      | host-owned      | each host reads its own tables: TSL in `three/internal/material-realizer.ts`, TypeGPU in `typegpu/internal/pipeline.ts:150`                                                                                                                                             |      |

## Three: `/three/typegpu` against `/three`

Both entries share every module of the Three integration except the shader set (`three/internal/shader-set.ts`), so these
are equal by construction: spans, flow, columns, overflow, editing, `onLayout`, `TextGroup` batching, frustum culling and
`boundsPadding`, caller materials (`defineTextMaterial`), `glyphInfo`, `split()`, capacities, `bitmapFilter`,
`msdfAtlas: 'sdf'` and external raster formats (whose author supplies the TSL program).

| Feature                                      | State  | Where the gap is                                                                                                                                                                                                                         | Size |
| -------------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| Every program on WebGPU and WebGL2           | yes    | `benchmark:v1-bitmap -- --typegpu`                                                                                                                                                                                                       |      |
| Pixel comparison with the TSL programs       | closed | `benchmark:three-shader-parity`: 40 cases on WebGPU and 40 on WebGL2, none over 8/255, largest difference 1/255                                                                                                                          |      |
| MSDF effect selection                        | closed | an effect no glyph of the draw has builds no node (`three/typegpu/internal/msdf-shader.ts`)                                                                                                                                              |      |
| Vertex glue authored in TSL                  | closed | trimming and the Slug corner come from the TypeGPU library. What stays TSL is resource access: the atlas samples and the branch around the shadow's (`shared/msdf-quad-tsl.ts`), because a GLSL ES function cannot take Three's samplers |      |
| `pixelSnapping`                              | closed | found by the new comparison: snapped text and its decorations were missing on both backends, because `@typegpu/three` built the vertex node's inputs outside the stage (`three/typegpu/internal/bitmap-shader.ts`)                       |      |
| Cast and received shadows (pull request 378) | no gap | `castInk` reads `coverage`, `fillCoverage` and `outlineCoverage`, which the TypeGPU set returns. 378's own proof runs both libraries. It needs no new TypeGPU function                                                                   |      |
| `@typegpu/three`                             | bridge | `toTSL` emits a WGSL or GLSL function Three parses; resources are sampled by TSL at the boundary because a GLSL ES function cannot take Three's samplers                                                                                 |      |

378 and effect selection touch the same adapter: an effect that is left out returns a zero node, as TSL does, because
`castInk` reads `outlineCoverage` only for a program that composes the outline.

The exported `msdfRenderDetailed`, `msdfFragment` and the functions generated for PixiJS 3D still test that the base
sample lies inside the atlas cell. TSL makes no such test. Where a pixel centre lies on the cell's edge within float
error the test can drop an outline or shadow pixel that Three draws; the two TypeGPU integrations no longer make it.
Removing it from the exported functions would change the generated PixiJS 3D output, so it is left for the owner of that
integration.

## Direct renderer: `/typegpu` against Three `Text`

| Feature                                 | State  | Where the gap is                                                                                                                                                                                                                        | Size |
| --------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| Flow regions and exclusions             | closed | `flow` on `createText` and `update`                                                                                                                                                                                                     |      |
| Spans: fonts, formats and styles        | closed | `text` takes `txt` and `span`; `replace` moves the spans                                                                                                                                                                                |      |
| Decorations                             | closed | `typegpu/internal/decoration.ts`, through both callbacks                                                                                                                                                                                |      |
| Snapped decorations                     | closed | `snapDecorationClipAxis`, from the line's snapped baseline                                                                                                                                                                              |      |
| `glyphInfo` for decorations             | closed | vertices get an end glyph's index, fragments the interpolated one rounded                                                                                                                                                               |      |
| Columns, overflow, drop caps, anchors   | yes    |                                                                                                                                                                                                                                         |      |
| Outline, shadow, opacity                | yes    |                                                                                                                                                                                                                                         |      |
| Bitmap, MSDF, Slug, `bitmapFilter`, SDF | yes    |                                                                                                                                                                                                                                         |      |
| Editing geometry, `replace`, `onLayout` | yes    |                                                                                                                                                                                                                                         |      |
| Batching across texts                   | yes    | one draw per run of compatible records                                                                                                                                                                                                  |      |
| `transformPosition`, `transformColor`   | yes    | per config. Three's materials are per text and per span                                                                                                                                                                                 |      |
| Materials per text or span              | open   | only the private snapping material exists (`typegpu/internal/bindings.ts:18`). Needs a public API                                                                                                                                       | L    |
| Rotation and scale per text             | open   | the transform table holds one `vec2f` (`typegpu/internal/renderer.ts:99`). Needs a public API                                                                                                                                           | M    |
| Groups: visibility, order, `batching`   | open   | named roots separate draws; a text has no visibility or order. Needs a public API                                                                                                                                                       | M    |
| Culling                                 | open   | every accepted text is recorded (`typegpu/internal/renderer.ts:138`); Three bounds each draw (`three/internal/draw-bounds.ts`). A caller's `transformPosition` hides where a text lands, so this needs an API for the visible rectangle | M    |
| `split()`                               | open   | Three `text.ts:1638`                                                                                                                                                                                                                    | M    |
| Ink bounds without a draw               | open   | Three `boundingBox`, PixiJS `measureInk()`; TypeGPU has `glyphs().inkBounds`, which copies the layout                                                                                                                                   | S    |
| Property lists in `style` and `layout`  | open   | Three takes nested lists; TypeGPU and PixiJS 3D take one object                                                                                                                                                                         | S    |
| External raster formats                 | open   | `createResource` refuses them (`typegpu/internal/resources.ts:120`); Three has `raster-program-registry.ts`                                                                                                                             | L    |
| WebGL2                                  | no     | the renderer records into a WebGPU pass                                                                                                                                                                                                 |      |

Each remaining open row except `split()`, ink bounds and property lists needs a public API, so it waits on the
[decisions](#decisions-for-the-owner) below.

## Ahead-of-time compilation

`scripts/generate-pixi3d-shaders.mjs` resolves the built TypeGPU library to the strings in `pixi3d/generated/shaders.ts`,
and `--check` fails when they are stale. It emits WGSL and GLSL ES 3.0 **functions**: Bitmap UV, position and paint; snap;
MSDF position, UV, clamp and render; Slug dilation and coverage; decoration paint. PixiJS 3D's shader bits own everything
around them.

| Needed for a renderer that ships only generated code | State | Gap                                                                                                                            | Size     |
| ---------------------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------ | -------- |
| Functions for every technique, WGSL and GLSL         | yes   |                                                                                                                                |          |
| Functions for trimming and effect selection          | open  | in the library since this branch; the generator does not name them and PixiJS 3D draws untrimmed quads with both effects       | S        |
| Decoration position                                  | open  | `decorationPosition` is in the library; the generator leaves it out and `pixi3d/internal/mesh.ts` writes the corners itself    | S        |
| Entry points with bindings and varyings              | open  | only the direct renderer has them, in WGSL, resolved at run time against a device (`typegpu/internal/msdf.ts`, `resources.ts`) | L        |
| A generator a renderer other than PixiJS 3D can use  | open  | names, stage split and texture access are PixiJS 3D's (`scripts/support/pixi3d-slug-shader-source.js`)                         | M        |
| GLSL resource access                                 | open  | `@typegpu/gl` emits no texture or storage declarations that Three or PixiJS accept; each host supplies loaders through slots   | per host |

## What stands between this and TypeGPU as the authority

1. **No entry points are generated.** The generator emits functions. Bindings, varyings, vertex inputs and the stages that
   call the functions exist only in the direct renderer (WGSL, resolved against a device at run time), in Three's node
   graphs, and in PixiJS 3D's shader bits. Ahead-of-time output for a renderer needs its stages written in TypeGPU (L).
2. **Every Three and R3F application would load TypeGPU**, or Three needs generated functions wrapped as `wgslFn` and
   `glslFn` nodes. `/three` requests no TypeGPU peer today; `/three/typegpu` does.
3. **The Three bridge is fragile.** `@typegpu/three` is held at 0.12.1 because 0.12.2 broke a snapped decoration, and at
   0.12.1 the same shaders were missing until this branch wrapped them in a typed `Fn`. The wrapper may also suit 0.12.2;
   that is not tested.
4. **Authors write TSL.** Caller materials (`defineTextMaterial`), external raster programs and `/shaders/tsl` hosts
   compose TSL nodes. A swap keeps TSL as an output of TypeGPU or breaks them.
5. **GLSL resource access is per host.** `@typegpu/gl` emits no texture or storage declarations Three or PixiJS accept.
6. **The comparison is not in CI.** `benchmark:three-shader-parity` needs a GPU; CI runs `benchmark:v1-bitmap` only.

## Decisions for the owner

1. **Which shader functions are public.** Exporting the per-effect coverages, `msdfTrimmedCell`, the snap functions and
   `slugUnpackHalvesSlot` from `/shaders/typegpu` is additive, but each becomes a name to keep. Options: (a) export them
   now; (b) export them with the swap, when the stages that use them are public too; (c) keep them private.
   Recommended: (b), since nobody outside the package has asked for them.
2. **Materials per text and span in the direct renderer.** Options: (a) a TypeGPU `defineTextMaterial` whose factory
   returns the two callbacks, chosen per text or span as in Three; (b) keep callbacks per config and use one handle per
   look. Recommended: (a), after the swap settles what a material context holds.
3. **Rotation and scale per text.** Options: (a) widen the transform table to a 2D affine, set by `rotation` and `scale`;
   (b) leave it to `transformPosition` and the glyph info. Recommended: (a); it costs 16 more bytes per text.
4. **Groups, visibility and order.** Options: (a) a `TextGroup` as in Three; (b) `visible` and `order` on a text only;
   (c) one named root per group, which exists. Recommended: (b), with (c) for separate draws.
5. **Culling.** A caller's `transformPosition` hides where text lands. Options: (a) `draw(pass, viewport, { visible })`
   with a rectangle in text coordinates; (b) cull only when the default projection is used; (c) none. Recommended: (b)
   first, because it needs no new name, then (a) for cameras.
6. **External raster formats.** Three takes a TSL program; a direct equivalent needs a public TypeGPU raster program
   contract. Recommended: define it with the swap, so there is one contract and not two.
