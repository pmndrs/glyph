# PixiJS 3D with React hello world

Run `mise exec -- pnpm scripts run pixi3d:react-hello:dev` from the workspace root and open the printed URL. Add
`?backend=webgl` to draw through WebGL2 instead of WebGPU; the links in the header switch between them. The example
includes its own Inter font artifact and license in `assets/`, and its production build includes the font license.
Regenerate that artifact with `mise exec -- pnpm --filter @pmndrs/glyph-pixi3d-react-hello-world bake:inter`; the app
check verifies the committed bytes without rewriting them.

This is the [PixiJS 3D hello world](../pixi3d-hello-world/README.md) written with `@pixi/react` and
`@pmndrs/glyph/pixi3d/react`. The smallest scene that shows a text is:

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

There is no Glyph setup to write: the provider and the text start `glyph.init()` and the font load, and suspend until
both are done. The rest is PixiJS's. `@pixi/react` reports a missing `extend` or view in the console, but nothing
reports a missing light or camera position:

- `extend({ View3D })` before the first render, with every other PixiJS class the scene names as an element.
- `<pixiView3D>` around the text. A text placed straight under `<Application>` draws nothing.
- A light, here the view's `environment`, because a text's default material is lit. Without one the text is black.
- A camera that stands back from the text. The view's camera starts at the origin, where the text is.

A `GlyphErrorBoundary` around the scene catches a failed `glyph.init()` or font load. Its fallback, which can only
render PixiJS elements, hands the error and `reset` to the page, which shows them as a message and a Retry button. Retry
covers fonts too, because the provider that loads them is inside the boundary.

In [`src/scene.tsx`](src/scene.tsx) the provider declares one font name per raster format, and the text's `font` prop
picks one. A format chosen for the first time suspends the text until its font loads. The text stays the same retained
`Pixi3DText` through every edit. `useTick` sways the camera and turns the knot; the app makes no per-frame Glyph call.

`mise exec -- pnpm scripts run pixi3d:react-hello:live-check` builds the app and checks it in headless Chromium on
WebGPU and then WebGL2. For each raster format, with the greeting and then an edited message typed into the page's own
controls, it requires the same retained text, its glyph count, one mesh draw for the text, and pixels that differ from
the scene drawn without the text inside the text's projected box and nowhere else. Any console error or warning fails
the run.
