# Glyph

A typography engine for all your web graphics. Portable font baking, Unicode shaping, paragraph layout, batched text rendering and more.

```sh
pnpm add @pmndrs/glyph three
```

Upgrading from 0.1? Follow the [0.2 migration guide](packages/glyph/MIGRATION-0.2.md).

```ts
import { glyph, msdf } from '@pmndrs/glyph';
import { ThreeConfig } from '@pmndrs/glyph/three';

await glyph.init();
const three = glyph.handle('main', ThreeConfig);

const Inter = await glyph.fontFace('/fonts/Inter.font.glb', { format: msdf }).load();

const label = three.createText({
  font: Inter,
  text: 'Hello Glyph',
  style: { fontSize: 32, lineHeight: 1.2, color: '#f4f7ff' },
  layout: { align: 'center' },
});

scene.add(label);

glyph.shape();

renderer.render(scene, camera);
```

## Bake fonts

The `glyph` CLI bakes fonts into glb files containing bitmap, msdf, and/or slug font data.
While glyph supports runtime and offline baking, baked fonts require minimal additional processing and load quickly.

```sh
pnpm glyph bake --input Inter-Regular.ttf --output Inter.font.glb --bitmap 32 --msdf --slug
```

Subset a font with `--unicodes U+0020-007E` to bake only a fixed range or specific glyphs for smaller font assets.  
For an icon font, `--glyph-map <path>` outputs a JSON table keyed by the glyph name in an icon font like Font Awesome or Lucide.  
Add `--outlines` to also keep every glyph's outline, for any raster format and for uses such as physics colliders.
`text.glyphs().outlineAt(index)` returns the glyph's closed quadratic contours as
`[x0, y0, cx, cy, x1, y1, isLine]` tuples in em units (y down, origin at the pen on the baseline; place them with the
glyph's `x`, `y` and `fontSize`). Inside `text.readGlyphs`, `glyphs.outlineAt(index, target?)` returns the same outline
as typed-array views. After `text.split()`, blank glyphs are excluded and `glyphs.outlineAt(index)` uses the same dense
drawable index as `glyphs.measurements[index]` and `setMatrixAt(index)`. `glyphs.glyphAt(index)` provides the
`fontHandle` and `glyphId`; equal pairs share one outline, so build a shape once per pair.

See [Extrude a shaped label in Three.js](examples/extrude-shaped-label.md) for a solid mesh example using `outlineAt()`.

## Measure text

You can measure text bounds and font metrics with `Text.measure()`.  
Use `Text.glyphs()` if you need per glyph position and layout metrics, this can incur a small overhead if used before the text is shaped.
Measurements, glyphs, carets, and selection geometry are available before first render and after text edits.
These reads query current layout without publishing the source batch; repeated unchanged reads reuse cached results.
`Text.split()` also works before rendering and returns an independent copy of the current layout.

```ts
const label = three.createText({
  font: Inter,
  text: 'Hello Glyph',
  style: { fontSize: 32, lineHeight: 1.2, color: '#f4f7ff' },
  layout: { align: 'center' },
});

const { width, height, ascent, descent, lineHeight } = label.measure();
const { glyphCount, glyphInkX, glyphInkY } = label.glyphs();
const [x, y] = [glyphInkX[0], glyphInkY[0]];
```

## React Three Fiber

Use `@pmndrs/glyph/react` for @react-three/fiber integration.

R3F 9.7+ and the v10 prereleases are supported; the v10 baseline tested here is 10.0.0-alpha.6. For v9, pass an initialized `WebGPURenderer` through Canvas's async `gl` factory. v10's default `Canvas` already renders with `WebGPURenderer` (falling back to WebGL2) and takes a custom renderer through `renderer`, not `gl`. See the [R3F WebGPU setup guide](https://r3f.docs.pmnd.rs/api/canvas#webgpu). Alpha.6 also moved `useRenderPipeline` to `@react-three/tsl` and made the `physics` frame phase a fixed step, so animate text in the default `update` phase; the [0.2 migration guide](packages/glyph/MIGRATION-0.2.md#move-a-react-three-fiber-v10-application-to-1000-alpha6) lists what changes for Glyph.

```tsx
import { GlyphProvider, Text, TextGroup, useSlug } from '@pmndrs/glyph/react';

useSlug.preload('/fonts/Inter.font.glb');

<GlyphProvider handle="hud" fontFaces={{ Inter: '/fonts/Inter.font.glb' }}>
  <Text font="Inter">Hello, HUD</Text>
</GlyphProvider>;
```

A `GlyphProvider` can be used to load and map fonts to a string name allowing you to refer to the font by name anywhere under the provider. The provider also acts as an optional Suspense and Error boundary to handle glyph errors or suspend while loading fonts.

Check out the [React Three Fiber hello world](apps/r3f-hello-world/README.md) example for more details, and the [React Three Fiber feature tour](apps/r3f-feature-tour/README.md) for rich spans, columns, flow regions, effects, scripts, editing and a per-glyph material on both backends.

## TypeGPU

You can use TypeGPU over TSL in three.js by importing the `ThreeConfig` from `@pmndrs/glyph/three/typegpu`.

```ts
import { ThreeConfig } from '@pmndrs/glyph/three/typegpu';
```

For TypeGPU applications, use the `defineTypeGpuConfig` from `@pmndrs/glyph/typegpu`.

```ts
import { defineTypeGpuConfig } from '@pmndrs/glyph/typegpu';
import { tgpu } from 'typegpu';

const root = await tgpu.init();
const CustomTypeGPUConfig = defineTypeGpuConfig({
  root,
  format, // an sRGB format, such as 'bgra8unorm-srgb': Glyph writes linear color
  //...
});

const handle = glyph.handle('custom:typegpu', CustomTypeGPUConfig);

const encoder = root.createCommandEncoder();
const pass = encoder.beginRenderPass(/* ... */);

glyph.shape();

handle.draw(pass, { width: canvas.clientWidth, height: canvas.clientHeight });
```

See the [TypeGPU hello world](apps/typegpu-hello-world/README.md) example for more details, and the
[TypeGPU feature tour](apps/typegpu-feature-tour/README.md) for layout, effects, scripts, editing and per-glyph shaders.

## PixiJS 3D

Use `@pmndrs/glyph/pixi3d` with [PixiJS 3D](https://github.com/pixijs/3d) (`@pixi/3d` 0.2 and `pixi.js` 8.24 or later,
installed alongside Glyph). Bitmap, MSDF and Slug draw on PixiJS 3D's WebGPU and WebGL2 backends.

```ts
import { View3D } from '@pixi/3d';
import { glyph, slug } from '@pmndrs/glyph';
import { Pixi3DConfig } from '@pmndrs/glyph/pixi3d';
import { Application } from 'pixi.js';

const app = new Application();
await app.init({ preference: 'webgpu', resizeTo: window });
const view = new View3D({ autoResize: true });
app.stage.addChild(view);

await glyph.init();
const pixi3d = glyph.handle('main', Pixi3DConfig);

const Inter = await glyph.fontFace('/fonts/Inter.font.glb', { format: slug }).load();

const label = pixi3d.createText({
  font: Inter,
  text: 'Hello, PixiJS 3D',
  style: { fontSize: 0.5, color: '#ffffff' },
  layout: { align: 'center' },
});

view.root.addChild(label);
```

`font` takes everything a Three text's `font` takes: a FontFace, a family name (`font: 'Inter'` once a FontFace with
that `family` exists), a loaded `Font`, or a stack from `createFontStack(...)` whose later fonts draw the characters the
first lacks. A stack's fonts may differ in format; each format draws as its own mesh. The text holds and releases its
own lease on a FontFace, and never disposes a `Font` or stack you pass.

A text is a `Container3D`: position, rotate and parent it like any other node. A new or changed text is drawn by the
next render, with no call to make per frame: Glyph publishes it at the start of `renderer.render()`, whether a ticker or
your own loop calls it. (A change made while a render is under way, as from an `onRender` callback, is drawn by the one
after it, and so is a ticker callback's change under a renderer initialised before this entry was imported.) Text uses
PixiJS 3D's lit `Material3D` by default, so scene lights light it and other meshes shadow it (`receiveShadow: false`
opts a text out); `Pixi3DTextMaterial` appends shader bits and may supply a factory for another material, such as an
unlit `FlatMaterial`. `text.material` and `text.pixelSnapping` can change after creation. PixiJS 3D culls text outside
the camera's view: a material whose vertex code moves glyphs states how far with `boundsPadding` (without it that text
is never culled), and `cullable: false` opts a text out. Shader math is Glyph's TypeGPU library resolved at build time
to WGSL and GLSL, so this entry has no TypeGPU runtime dependency. Known differences from the Three renderer: MSDF keeps
every baked atlas page resident and draws untrimmed quads, decorations do not take the text material's shader bits, and
a text has no `renderOrder` of its own. Within a text, underlines and overlines draw under the glyphs and line-throughs
over them, whatever else enters or leaves the view; overlapping texts follow PixiJS 3D's own sort.

This entry is experimental. It does not yet have, from the Three renderer:

- shadows cast by text: PixiJS 3D leaves blended meshes out of its shadow pass;
- `TextGroup` and batched draws: each text draws on its own.

See the [PixiJS 3D hello world](apps/pixi3d-hello-world/README.md) example for more details, and the
[PixiJS 3D feature tour](apps/pixi3d-feature-tour/README.md) for rich spans, columns, flow regions, effects, scripts,
editing and a per-glyph shader bit on both backends.

### PixiJS 3D with React

Use `@pmndrs/glyph/pixi3d/react` with [`@pixi/react`](https://react.pixijs.io) 9. Its `Text`, `GlyphProvider` and
font hooks are the ones `@pmndrs/glyph/react` has, drawn by PixiJS 3D:

```tsx
import { View3D } from '@pixi/3d';
import { Application, extend } from '@pixi/react';
import { GlyphProvider, Text } from '@pmndrs/glyph/pixi3d/react';

extend({ View3D });

const fontFaces = { Inter: '/fonts/Inter.font.glb' };

<Application>
  <pixiView3D
    autoResize
    camera={{ position: { x: 0, y: 0, z: 5 } }}
    environment={{ skyColor: 0xffffff, groundColor: 0xffffff, intensity: 2 }}
  >
    <GlyphProvider fontFaces={fontFaces}>
      <Text
        font="Inter"
        style={{ fontSize: 0.5, color: '#ffffff' }}
        constraints={{ anchor: { x: 'center', y: 'middle' } }}
      >
        Hello, PixiJS React
      </Text>
    </GlyphProvider>
  </pixiView3D>
</Application>;
```

Glyph initializes itself and loads the font. The scene is yours to set up: `extend` names the PixiJS classes used as
elements, a text draws only inside a `<pixiView3D>`, its default material needs a light (here the view's `environment`),
and the view's camera starts at the origin and has to stand back from the text. `@pixi/react` reports a missing `extend`
or view in the console; without a light or a camera position the canvas stays blank and nothing is reported.

A `GlyphProvider` can be used to load and map fonts to a string name allowing you to refer to the font by name anywhere
under the provider. The provider also acts as an optional Suspense and Error boundary (`fallback`, and `errorFallback`
for a `GlyphFontError`, with `dismiss` to retry) to handle glyph errors or suspend while loading fonts. Without a
provider, texts draw through a default handle with `Pixi3DConfig`.

`useFont`, `useMsdf`, `useBitmap` and `useSlug`, each with `preload` and `clear`, return a `Font` the component holds
until it unmounts. `Text` takes it, a stack of them, a FontFace or a name:

```tsx
import { createFontStack } from '@pmndrs/glyph';
import { Text, useBitmap, useSlug } from '@pmndrs/glyph/pixi3d/react';
import { useMemo } from 'react';

function Greeting() {
  const latin = useSlug('/fonts/Inter.font.glb');
  const icons = useBitmap('/fonts/Icons.font.glb', { strikes: [32] });
  // The icon font draws what Inter lacks; a stack's fonts may differ in format.
  const font = useMemo(() => createFontStack(latin, icons), [latin, icons]);
  return (
    <Text font={font} position={{ x: 0, y: 1, z: 0 }}>
      Hello world {'\uf0ac'}
    </Text>
  );
}
```

`Text` suspends until its font has loaded and is published like any other PixiJS 3D text. Every text option is a prop;
every other prop goes to the `Container3D` that holds the text, and `ref` receives the `Pixi3DText`.

A failed `glyph.init()`, a failed font load or an invalid prop reaches an error boundary placed inside `<Application>`.
`GlyphErrorBoundary` is one. Its `fallback` is PixiJS elements or `null`, and `reset` mounts the children again, retries a
failed `glyph.init()` and loads failed fonts again:

```tsx
import { GlyphErrorBoundary, GlyphProvider, Text } from '@pmndrs/glyph/pixi3d/react';

<GlyphErrorBoundary onError={report} fallback={(error, reset) => <RetryButton onRetry={reset} />}>
  <GlyphProvider fontFaces={{ Inter: '/fonts/Inter.font.glb' }}>
    <Text font="Inter">Hello, PixiJS 3D</Text>
  </GlyphProvider>
</GlyphErrorBoundary>;
```

Until `reset`, rendering again shows the same failure and requests nothing. `@pmndrs/glyph/react` exports the same
component.

`TextGroup` is not part of this entry: each PixiJS 3D text draws on its own.

See the [PixiJS 3D with React hello world](apps/pixi3d-react-hello-world/README.md) example for a lit, animated scene.

## TresJS (Vue)

Use `@pmndrs/glyph/vue` for [TresJS](https://tresjs.org) integration.

Pass a `WebGPURenderer` factory to `TresCanvas` through its `renderer` prop; Glyph does not support the classic `WebGLRenderer`.

```vue
<script setup lang="ts">
import { GlyphProvider, Text } from '@pmndrs/glyph/vue';
import { preloadSlug } from '@pmndrs/glyph/vue/slug';
import { TresCanvas, type TresRendererSetupContext } from '@tresjs/core';
import { WebGPURenderer } from 'three/webgpu';
import { toValue } from 'vue';

preloadSlug('/fonts/Inter.font.glb');

const createRenderer = (context: TresRendererSetupContext) => new WebGPURenderer({ canvas: toValue(context.canvas) });
</script>

<template>
  <TresCanvas :renderer="createRenderer">
    <GlyphProvider handle="hud" :font-faces="{ Inter: '/fonts/Inter.font.glb' }">
      <Text font="Inter">Hello, HUD</Text>
    </GlyphProvider>
  </TresCanvas>
</template>
```

A `Text` renders once its fonts load, and load failures arrive through `onErrorCaptured`. After a failed `glyph.init()`, call it again: mounted texts appear once it succeeds. To load a font inside a component, use `useSlug`, `useMsdf`, or `useBitmap` from `@pmndrs/glyph/vue/*`. Each returns a `ready` promise you can await under `<Suspense>`.

See the [TresJS hello world](apps/tres-hello-world/README.md) example for more details, and the [TresJS feature tour](apps/tres-feature-tour/README.md) for rich spans, columns, flow regions, effects, scripts, editing and a per-glyph material on both backends.

## Integrate with a custom renderer

The core font engine in glyph is platform and framework neutral. A `GlyphConfig` defines the implementation of how glyphs are rendered in your target rendering library. `ThreeConfig` is pre-configured for the three.js integration. A config is made up of mapping, transformations, and config options similar to a bundler config.

```ts
export const CustomConfig = defineGlyphConfig({
  // Attach metadata to glyph defined resources
  schema: ExampleSchema,

  // Register supported font formats
  fonts: { default: 'msdf', formats: { bitmap, msdf, slug } },

  // Encode's the raw glyph data into buffer and resource formats your library will need for rendering
  encode: ({ ids }) => ({ descriptor: exampleCodecDescriptor(ids) }),

  // Resolve a glyph resource to a library specific resource (texture, shader, buffer...)
  resolve: ({ format, resourceName, payload }) => {
    return resourceLease(bindResource({ name: resourceName, resource: payload }), () => destroy());
  },

  // Render the glyphs. Decode the plan, synchronize library transforms, dispose of resources when glyph releases them
  renderer: () => {
    const selectedDevice = device ?? new RecordingExampleRendererDevice();
    return {
      decode: (view) => selectedDevice.decode(view),
      syncTransforms: () => undefined,
      dispose: () => selectedDevice.reset(),
    };
  },

  // Create the renderer-specific root extension and connect it to Glyph's retained root
  root: {
    create: (context) => {
      const extension = new CustomRoot(context.fonts, context.services);
      return context.create(extension, {
        boundary: { name: context.name },
        shape: { accepted: (drawList) => extension.accept(drawList) },
      });
    },
  },
});
```

## Just the shaders

The TSL and TypeGPU shaders are exported from `@pmndrs/glyph/shaders/tsl` and `@pmndrs/glyph/shaders/typegpu`.
You can import them into your custom engine and handle your own font shaping, batching, and loading, while still leveraging the core glyph shaders.

```ts
import { bitmapShader, msdfShader, slugShader } from '@pmndrs/glyph/shaders/tsl';
import { bitmapFragment, bitmapVertexSnapped } from '@pmndrs/glyph/shaders/typegpu';
```

## Feature status

Glyph is pre-release and its features may change with time. **✅ Stable** is the supported baseline, **🟡 Partial** has the gaps listed below, and **🧪 Experimental** is available but still being evaluated.

| Feature                              | Status          | Support and limitations                                                                                             |
| ------------------------------------ | --------------- | ------------------------------------------------------------------------------------------------------------------- |
| Fonts and rich-text styles           | ✅ Stable       | Mixed-font spans, font fallback, size, color, and spacing.                                                          |
| Unicode shaping                      | ✅ Stable       | Complex scripts, ligatures, bidirectional text, and grapheme-aware boundaries.                                      |
| Alignment and justification          | ✅ Stable       | Paragraph alignment, word spacing, first-line indent, and paragraph spacing.                                        |
| Word wrap and box constraints        | ✅ Stable       | Unicode line breaking, width/height constraints, clipping, and ellipsis. Language-specific breaking is future work. |
| Text measurement                     | ✅ Stable       | Text bounds, font metrics, and per-glyph layout queries.                                                            |
| Editorial flow and polygon cut-outs  | ✅ Stable       | Authored regions and exclusions, projected 3D contours, and drop caps.                                              |
| Icon fonts                           | ✅ Stable       | Font-based icons, raster subsetting, and glyph-name maps.                                                           |
| Break-apart glyphs                   | ✅ Stable       | Detached glyph and decoration copies with independent transforms. Copies do not follow later source-text edits.     |
| Bitmap rendering                     | ✅ Stable       | Baked size-specific strikes. No outline or shadow effects.                                                          |
| MSDF rendering                       | ✅ Stable       | MTSDF atlases with outline and hard-shadow effects.                                                                 |
| Slug rendering                       | ✅ Stable       | Vector-outline rendering. No outline or shadow effects.                                                             |
| Three.js                             | ✅ Stable       | WebGPU and WebGL2 through `WebGPURenderer`. Classic `WebGLRenderer` is not supported.                               |
| React Three Fiber                    | ✅ Stable       | React components and font-loading hooks.                                                                            |
| TresJS                               | ✅ Stable       | Vue components and font-loading composables.                                                                        |
| TSL shaders                          | ✅ Stable       | Standalone Bitmap, MSDF, and Slug shaders that work without the Three.js integration.                               |
| Custom renderer integration          | ✅ Stable       | Renderer-neutral `GlyphConfig` API and custom raster/baker extensions.                                              |
| Wasm engine and SIMD kernels         | ✅ Stable       | HarfRust shaping and retained Rust layout with SIMD-optimized kernels.                                              |
| Runtime and offline font baking      | ✅ Stable       | Node API/CLI baking and browser Worker baking for Bitmap, MSDF, and Slug.                                           |
| Editorial columns                    | 🟡 Partial      | Sequential column flow. Automatic column balancing is not implemented.                                              |
| Text decorations                     | 🟡 Partial      | Solid underline, overline, and strikethrough. Double, dotted, dashed, and wavy styles are not implemented.          |
| CJK                                  | 🟡 Partial      | Horizontal shaping and layout. Large-coverage paging and vertical writing are future work.                          |
| Direct TypeGPU rendering and shaders | 🧪 Experimental | Bitmap, MSDF, and Slug in caller-owned WebGPU render passes, plus standalone shader exports.                        |
| TypeGPU shaders in Three.js          | 🧪 Experimental | WebGPU and WebGL2 adapters. Full visual parity with the native TSL path is not yet established.                     |
| PixiJS 3D                            | 🧪 Experimental | Bitmap, MSDF, and Slug on WebGPU and WebGL2 for `@pixi/3d` 0.2. No shadow casting or `TextGroup` batching.          |

## Roadmap

Future work includes:

- **Color emoji.** Color glyph layers and bitmap resources.
- **Micro JS shaping engine.** A small alternative for basic shaping.
- **Glyph page cache.** On-demand raster pages, residency limits, and eviction for large CJK and icon fonts.
- **Language-aware word breaks.** Dictionary segmentation, locale-specific rules, and automatic hyphenation.
- **Expanded editorial layout.** Balanced columns and flow around rendered-pixel or depth-buffer occlusion.
- **Vertical writing.** Vertical CJK shaping and paragraph layout.
- **Live per-glyph transforms.** Deformation that continues to follow retained text updates.

## Contribute

Install [Git LFS](https://git-lfs.com/) for fixtures and assets. [Mise](https://mise.jdx.dev) is optional and installs the required tool versions for you. To set up with mise:

```sh
git lfs install
git lfs pull
mise trust
mise install
mise exec -- pnpm install
mise exec -- pnpm scripts run repo:hooks:install
mise exec -- pnpm dev
```

The hook installer writes only the native `pre-commit` dispatcher in Git's shared common directory. Every worktree in the
clone therefore uses the same hook without `core.hooksPath` or Lefthook configuration. The hook auto-formats and applies
safe lint fixes to fully staged source files, re-stages those fixes, and then shows the package docs to attest. Existing
Git LFS hooks such as `pre-push`, `post-checkout`, `post-commit`, and `post-merge` are not changed.

The benchmark application lives in [`benches/`](benches/). `pnpm dev` opens its interactive harness;
`pnpm scripts list` lists automated benchmarks and fixture generation commands. CI checks out LFS objects before
building or testing. Asset paths remain ordinary local files after `git lfs pull`.

If you already have the pinned Node, pnpm, and Rust versions installed, you can run pnpm commands without `mise exec --`.

`@pmndrs/glyph` is ESM-only and MIT licensed.
