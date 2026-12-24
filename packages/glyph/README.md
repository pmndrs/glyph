# @pmndrs/glyph

A typography engine for web graphics: portable font baking, Unicode shaping, paragraph layout and batched text
rendering for Three.js, React Three Fiber, TresJS, TypeGPU and PixiJS 3D.

```sh
npm install @pmndrs/glyph three
```

The package is ESM-only. It draws through Three's `WebGPURenderer`, on WebGPU and on WebGL2; the classic
`WebGLRenderer` is not supported.

Upgrading from 0.1? Run `npx glyph migrate`, then follow the
[0.2 migration guide](https://github.com/pmndrs/glyph/blob/main/packages/glyph/MIGRATION-0.2.md).

## Quick start

1. Bake a font. The `glyph` CLI ships in the package:

   ```sh
   npx glyph bake --input Inter-Regular.ttf --output public/fonts/Inter.font.glb --msdf
   ```

2. Create a text and add it to the scene:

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
   ```

3. Call `glyph.shape()` before each render:

   ```ts
   glyph.shape();
   renderer.render(scene, camera);
   ```

## Fallback fonts and inline runs

`createFontStack` and `span` take a font face as they take a `Font`. Each text leases the face's `Font` from its own
handle when it binds, and releases the lease when its font changes or it is disposed. Load each face first.

```ts
import { createFontStack, glyph, msdf, slug, span, txt } from '@pmndrs/glyph';

const latin = glyph.fontFace('/fonts/Inter.font.glb', { format: msdf });
const icons = glyph.fontFace('/fonts/Icons.font.glb', { format: slug });
await Promise.all([latin.load(), icons.load()]);

const label = three.createText({
  font: createFontStack(latin, icons),
  text: txt`Hello ${span(icons, { color: '#ffd166' })`★`}`,
});
```

A face not loaded on the handle throws `GlyphFontError`. A stack that names one font twice, including a face and a
`Font` leased from it, throws `GlyphInputError`. React and Vue `Text` take the same stack as `font` and load its faces.

## Bake fonts

`glyph bake` writes one `.font.glb` file that holds the shaping data and the raster formats you ask for.

| Option                     | What it does                                                                |
| -------------------------- | --------------------------------------------------------------------------- |
| `--bitmap 16,32`           | Bakes a Bitmap strike at each pixel size, for pixel-exact text.             |
| `--msdf`                   | Bakes an MSDF atlas, for text that scales, with outline and shadow effects. |
| `--slug`                   | Bakes Slug curve data, for text drawn from its vector outlines.             |
| `--unicodes U+0020-007E`   | Keeps only those code points, for a smaller file.                           |
| `--layout-features <tags>` | Keeps optional OpenType features, such as `tnum`, `smcp` or `ss01`.         |
| `--outlines`               | Keeps each glyph's outline for `outlineAt()` reads.                         |
| `--glyph-map <path>`       | Writes a JSON table from glyph name to code point, for icon fonts.          |

An MSDF shadow has room for half the baked distance range, by default 1/16 of the font size: 2 px at 32 px. What
reaches farther is cut off without an error. For a longer shadow, bake a larger range, with a larger file, and load the
font with the same numbers. This gives 8 px at 32 px:

```sh
npx glyph bake --input Inter-Regular.ttf --output Inter.font.glb --msdf em-size=64,pixel-range=32
```

```ts
const Inter = glyph.fontFace('/fonts/Inter.font.glb', { format: msdf({ emSize: 64, pixelRange: 32 }) });
```

A bake keeps the common OpenType features only. Text that enables a feature the bake dropped throws
`GlyphInputError`, and the message names the flag to add. Run `npx glyph bake --help` for every option.

`glyph bake`, `bakeFont` and `bakeProject` compress the MSDF, Slug, and Bitmap rasters losslessly by default; a
third-party raster is left as it is. The file stays a valid GLB that works on any host with no CDN setup, and the loader
decompresses it with the browser's `DecompressionStream` (Chrome 80, Firefox 113, Safari 16.4) into the same data, so
GPU memory use does not change. Fonts baked by 0.2 need 0.2 to load.

| `--compression`, or `compression` | What it does                                                               |
| --------------------------------- | -------------------------------------------------------------------------- |
| `deflate`                         | The default. Nothing extra to download.                                    |
| `zstd`                            | A smaller file. The first such font on a page also fetches a 4 kB decoder. |
| `none`                            | Uncompressed.                                                              |

Use `zstd` for large MSDF fonts: at 9 Mbps, Inter draws its first text after 3.1 s instead of 3.7 s. Slug files and small
fonts save less than the extra request costs, so they load no sooner. Baking with `zstd` needs Node 22.15, or 23.8 on
Node 23; loading works wherever Glyph does.

## Serve fonts

A baked font needs no CDN setup. If your host can also compress `.glb` files, downloads get a little smaller. Inter, in
MB, baked with `deflate` / `zstd`:

| Host sends                   |        MSDF |        Slug | Bitmap 16,32,64 |
| ---------------------------- | ----------: | ----------: | --------------: |
| the file as it is            | 3.83 / 3.09 | 0.54 / 0.48 |     1.28 / 1.10 |
| gzip                         | 3.68 / 2.99 | 0.45 / 0.39 |     1.17 / 1.00 |
| Brotli, level 5              | 3.71 / 2.98 | 0.44 / 0.38 |     1.17 / 1.00 |
| Brotli, level 11             | 3.64 / 2.97 | 0.43 / 0.37 |     1.15 / 0.98 |
| Brotli 11, uncompressed bake |        4.18 |        0.40 |            0.89 |

The last row is a font baked with `--compression=none`: worth it for Bitmap when you know that every download is served
with Brotli, and 10.56 MB when it is not.

Most hosts choose what to compress by content type, and `model/gltf-binary` is rarely on the list:

- **Cloudflare** does not compress it by default. Add a
  [Compression Rule](https://developers.cloudflare.com/rules/compression-rules/) with the expression
  `http.request.uri.path.extension eq "glb"` and choose Brotli and Gzip.
- **CloudFront** compresses only
  [its own list of types](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/ServingCompressedFiles.html),
  and `.glb` is not one of them. Compress the file yourself and store it with its encoding:

  ```sh
  brotli -q 11 inter.font.glb
  aws s3 cp inter.font.glb.br s3://my-bucket/inter.font.glb --content-type model/gltf-binary --content-encoding br
  ```

- **nginx** needs `gzip on;` and `gzip_types model/gltf-binary;`.
- **GitHub Pages** already sends `.glb` gzipped.

The browser undoes the host's compression before Glyph sees the file. Do not rename a font to `.glb.gz` or `.glb.br`
without the matching `Content-Encoding` header: the loader reads a GLB, not a gzip file.

## Measure and edit

Layout runs when you read it, so these work before the first render and after every change:

```ts
const { width, height, lineCount } = label.measure();
const { glyphCount, glyphInkX, glyphInkY } = label.glyphs();

const position = label.hitTest({ x: 12, y: 8 });
const caret = label.caret(position);
const selection = label.rangeRects(0, 5);
```

`label.split()` returns independent `Glyphs` that you can move one by one. Selection state, caret drawing, input and
undo stay with your application.

## Errors

- Invalid input throws `GlyphInputError` from the call that gave it. The previous value stays.
- A failure found while rendering is thrown once from the render you call: `renderer.render()` in Three, `draw()` in
  TypeGPU. In React, Vue and PixiJS 3D the framework owns the loop, so it is reported as an uncaught error (the
  window's `error` event) and drawing goes on. An explicit `glyph.shape()` throws to its caller. The failed text draws
  nothing until its input changes.
- In React, wrap text in `GlyphErrorBoundary` from `@pmndrs/glyph/react` (`@pmndrs/glyph/pixi3d/react` for `@pixi/react`). In Vue, use `onErrorCaptured`.
- No failed request retries by itself. After a failed `glyph.init()`, call it again: it also restarts an engine that stopped. In
  React, `GlyphErrorBoundary`'s `reset` does that and loads failed fonts again. In Vue, mounted text appears once
  `glyph.init()` succeeds; mount a text again to load its failed font again.

```ts
import { GlyphInputError } from '@pmndrs/glyph';

try {
  label.text = value;
} catch (error) {
  if (!(error instanceof GlyphInputError)) throw error;
}
```

## Renderers

### React Three Fiber

```tsx
import { GlyphProvider, Text } from '@pmndrs/glyph/react';

<GlyphProvider handle="hud" fontFaces={{ Inter: '/fonts/Inter.font.glb' }}>
  <Text font="Inter">Hello, HUD</Text>
</GlyphProvider>;
```

Glyph targets React Three Fiber v10 and is developed on 10.0.0-alpha.6, whose `Canvas` renders with `WebGPURenderer` by
default. Fiber 9.7 and later is also supported: pass an initialized `WebGPURenderer` through the async `gl` factory of
`Canvas`.

The [React Three Fiber feature tour](https://github.com/pmndrs/glyph/blob/main/apps/r3f-feature-tour/README.md) draws every text feature through these
components on WebGPU and WebGL2.

### TresJS (Vue)

```vue
<script setup lang="ts">
import { GlyphProvider, Text } from '@pmndrs/glyph/vue';
</script>

<template>
  <GlyphProvider handle="hud" :font-faces="{ Inter: '/fonts/Inter.font.glb' }">
    <Text font="Inter">Hello, HUD</Text>
  </GlyphProvider>
</template>
```

Pass a `WebGPURenderer` factory to `TresCanvas` through its `renderer` prop.

The [TresJS feature tour](https://github.com/pmndrs/glyph/blob/main/apps/tres-feature-tour/README.md) draws every text feature through these components on
WebGPU and WebGL2.

### TypeGPU and PixiJS 3D

- `@pmndrs/glyph/typegpu` draws text in a render pass that you own. It is experimental.
- `@pmndrs/glyph/three/typegpu` is a `ThreeConfig` whose shaders are TypeGPU, not TSL. It is experimental.
- `@pmndrs/glyph/pixi3d` draws text as `Container3D` nodes in [PixiJS 3D](https://github.com/pixijs/3d). It is
  experimental: text receives shadows but casts none, and each text draws on its own.

The [repository README](https://github.com/pmndrs/glyph#readme) has a full example for each renderer.
The [TypeGPU feature tour](https://github.com/pmndrs/glyph/blob/main/apps/typegpu-feature-tour/README.md) and the
[PixiJS 3D feature tour](https://github.com/pmndrs/glyph/blob/main/apps/pixi3d-feature-tour/README.md) draw the same panels as the two above, as far as each
integration reaches.

## Vector shapes and SVG

Shapes are optional: their code loads only from the `/shape` entry points, and they need neither a font nor the Wasm
engine. Fills use the same exact coverage as Slug text; strokes stay live, so width, dashes, joins and how much of a
line is drawn animate without rebuilding anything.

```tsx
import { path } from '@pmndrs/glyph/shape';
import { Shape, ShapeGroup, Svg } from '@pmndrs/glyph/react/shape';

const heart = path('M12 21C2 14 2 3 8 3C11 3 12 6 12 6C12 6 13 3 16 3C22 3 22 14 12 21Z');

<ShapeGroup>
  <Shape path={heart} fill="tomato" stroke="white" strokeWidth={0.5} strokeJoin="round" />
  <Shape path={heart} fill={null} stroke="white" strokeWidth={2} strokeUnits="pixel" strokeEnd={0.5} position-x={30} />
</ShapeGroup>;

<Svg source={markup} currentColor="white" />;
```

- `path()` takes SVG path data or a function that draws with a pen: `path((pen) => pen.rect(0, 0, 40, 20, 4))`. It can
  be measured with `length`, `pointAt()`, `distanceTo()` and `contains()`.
- Path units are the object's units and y points down, as in SVG, so a drawing stands upright.
- A `ShapeGroup` draws all shapes below it in scene order, up to 256 to a draw, and Three culls each draw by its bounds.
- `Svg` makes one `Shape` per painted element; `svg.byId('wheel')` finds them. `parseSvg(source).unsupported` names what
  a document uses that is not drawn: text, images, filters, masks and style sheets. A gradient draws its first stop, and
  a malformed path is drawn up to its mistake.
- `shape.inkBounds()` is the box of the ink, to fit a camera before the first frame; `Box3.setFromObject()` finds none
  until then. With on-demand rendering, call `invalidate()` after `shape.set()`.
- A ray, and so a pointer event in React Three Fiber or TresJS, hits a shape's fill and path-unit stroke, not its box.
  Where shapes of a group overlap in one plane, the one drawn on top is hit first. A stroke in pixels is not hit.
- `defineShapeMaterial()` builds a lit or animated material from the shape's nodes. A shape casts a shadow of its own
  outline when `castShadow` is set.

In Three.js, use the same names from `@pmndrs/glyph/three/shape`, and change a shape with `shape.set({ strokeEnd: 0.5 })`.
`@pmndrs/glyph/three/typegpu/shape` has those names too and draws with the TypeGPU shader; it is experimental.

In a TypeGPU render pass of your own, WebGPU only:

```ts
import { createTypeGpuShapes } from '@pmndrs/glyph/typegpu/shape';

const shapes = createTypeGpuShapes({ root, format });
const line = shapes.createShape({ path: heart, fill: 'tomato', transform: [4, 0, 0, 4, 40, 40] });
shapes.createSvg(markup);

line.update({ strokeEnd: 0.5 });
shapes.draw(pass, { width, height });
```

In PixiJS 3D, a shape and a drawing are nodes, and `material` takes a function for a lit one:

```ts
import { Pixi3DShape, Pixi3DSvg } from '@pmndrs/glyph/pixi3d/shape';
import { Material3D } from '@pixi/3d';

const shape = new Pixi3DShape({ path: heart, fill: 'tomato', material: (options) => new Material3D(options) });
const drawing = new Pixi3DSvg(markup);
view.root.addChild(shape, drawing);

shape.update({ strokeEnd: 0.5 });
drawing.shapes[0].update({ fill: 'gold' });
```

PixiJS 3D shapes cast no shadow and are not culled. `ShapeGroup`, `byId()` and `defineShapeMaterial()` are Three's.

## Entry points

| Import                                       | Use it for                                                  |
| -------------------------------------------- | ----------------------------------------------------------- |
| `@pmndrs/glyph`                              | `glyph`, font faces, raster formats, text types and errors. |
| `@pmndrs/glyph/three`                        | Three.js text, groups and materials.                        |
| `@pmndrs/glyph/react`                        | React Three Fiber components and hooks.                     |
| `@pmndrs/glyph/vue`, `/vue/*`                | TresJS components and composables.                          |
| `@pmndrs/glyph/shape`                        | Vector paths and SVG parsing.                               |
| `/three/shape`, `/react/shape`, `/vue/shape` | Vector shapes and SVG drawings.                             |
| `/three/typegpu/shape`                       | Three.js shapes with the TypeGPU shader.                    |
| `/typegpu/shape`                             | Shapes in a TypeGPU render pass.                            |
| `/pixi3d/shape`                              | Shapes as PixiJS 3D nodes.                                  |
| `@pmndrs/glyph/typegpu`                      | Text in a TypeGPU render pass.                              |
| `@pmndrs/glyph/three/typegpu`                | Three.js text with TypeGPU shaders.                         |
| `@pmndrs/glyph/pixi3d`                       | PixiJS 3D text.                                             |
| `@pmndrs/glyph/bake`                         | `bakeFont()` in Node.                                       |
| `@pmndrs/glyph/runtime-bake`                 | Baking in a browser Worker.                                 |
| `@pmndrs/glyph/shaders/tsl`, `/typegpu`      | The Bitmap, MSDF and Slug shaders alone.                    |
| `@pmndrs/glyph/core`                         | A renderer integration of your own.                         |

## Peer dependencies

Every peer is optional. Install the ones your renderer uses.

| Peer                 | Supported range                         |
| -------------------- | --------------------------------------- |
| `three`              | `>=0.185.0`                             |
| `react`              | `>=19.0.0 <20`                          |
| `@react-three/fiber` | `>=9.7.0 <10` or `>=10.0.0-alpha.6 <11` |
| `vue`                | `>=3.5 <4`                              |
| `@tresjs/core`       | `>=5.8.3 <6`                            |
| `typegpu`            | `>=0.12.5 <0.13`                        |
| `@typegpu/three`     | `>=0.12.1 <0.13`                        |
| `@typegpu/gl`        | `>=0.12.4 <0.13`                        |
| `pixi.js`            | `>=8.24.0 <9`                           |
| `@pixi/3d`           | `>=0.2.0 <0.3`                          |

## Serve the Wasm files

Bundlers that resolve `new URL(..., import.meta.url)` need no setup. If your application hosts the `.wasm` files
itself, deploy every file from the same package version as the JavaScript; `glyph.init()` rejects a text shaper from
another version.

## More

- [Repository and full documentation](https://github.com/pmndrs/glyph#readme)
- [Changelog](https://github.com/pmndrs/glyph/blob/main/packages/glyph/CHANGELOG.md)
- [0.2 migration guide](https://github.com/pmndrs/glyph/blob/main/packages/glyph/MIGRATION-0.2.md)
- [Issues](https://github.com/pmndrs/glyph/issues)

MIT licensed.
