# PixiJS 3D hello world

Run `mise exec -- pnpm scripts run pixi3d:hello:dev` from the workspace root and open the printed URL. Add
`?backend=webgl` to draw through WebGL2 instead of WebGPU; the links in the header switch between them. The example
includes its own Inter font artifact and license in `assets/`, and its production build includes the font license.
Regenerate that artifact with `mise exec -- pnpm --filter @pmndrs/glyph-pixi3d-hello-world bake:inter`; the app check
verifies the committed bytes without rewriting them.

The app sets up PixiJS and a `View3D`, then creates one text through `@pmndrs/glyph/pixi3d` as the root README shows:

```ts
import { View3D } from '@pixi/3d';
import { glyph, msdf } from '@pmndrs/glyph';
import { Pixi3DConfig } from '@pmndrs/glyph/pixi3d';
import { Application } from 'pixi.js';

const app = new Application();
await app.init({ canvas, resizeTo: specimen, preference: 'webgpu' });
const view = new View3D({ autoResize: true });
app.stage.addChild(view);

await glyph.init();
const pixi3d = glyph.handle('hello:pixi3d', Pixi3DConfig);

const Inter = await glyph.fontFace(fontUrl, { format: msdf }).load();

const text = pixi3d.createText({ font: Inter, text: 'Hello, PixiJS 3D', style: { fontSize: 0.5, color: '#ffffff' } });
view.root.addChild(text);
```

`font` takes what a Three text's does: this FontFace, its family name, a loaded `Font`, or a `createFontStack(...)`
stack for fallback glyphs. The app keeps one FontFace per raster format and swaps them with `text.update({ font })`;
the text releases its lease on the face it leaves, and the faces stay the app's to dispose.

The text is a `Container3D` in the scene, lit by the same hemisphere fill and sun as the torus knot behind it, while the
camera sways around both. The controls change the message, the size in world units, the colour, and the raster format
(Bitmap from a baked 32 px strike, MSDF, or Slug). Each change is a `text.update(...)`; the next render publishes it,
so the app makes no per-frame Glyph call.

`mise exec -- pnpm scripts run pixi3d:hello:live-check` builds the app and checks it in headless Chromium on WebGPU and
then WebGL2. For each raster format, with the greeting and then an edited message, it requires the text's glyph count,
one mesh draw for the text, and pixels that differ from the scene drawn without the text inside the text's projected
box and nowhere else. Any console error or warning fails the run.
