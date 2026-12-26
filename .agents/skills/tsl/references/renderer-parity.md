# WebGLRenderer to WebGPURenderer: what changes on screen

Read this when a scene is moved from `WebGLRenderer` to `WebGPURenderer`, when the two are compared side by side, or
when the WebGPU backend and the WebGL 2 fallback disagree. Every number below was measured in Chrome on three 0.188.0
(and 0.185.1 where stated) and traced to the source file named.

`WebGPURenderer` has two backends. Most differences below are between the two renderer classes and appear on both
backends; the ones marked "backend" appear only on real WebGPU.

## Comparison setup

```ts
import * as THREE from 'three/webgpu';

// Settings that make a WebGPURenderer frame comparable with a WebGLRenderer frame of the same scene.
export async function createComparableRenderer(canvas: HTMLCanvasElement, forceWebGL = false) {
  const renderer = new THREE.WebGPURenderer({
    canvas,
    forceWebGL, // true exercises the WebGL 2 fallback on a WebGPU-capable machine
    antialias: true, // 4 samples on the WebGPU backend, whatever `samples` asks for above 4
    outputBufferType: THREE.UnsignedByteType, // default is HalfFloatType: no clamping at 1.0 before tone mapping
  });
  renderer.setPixelRatio(1);
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setClearColor(0x000000, 1); // opaque: transparent clears changed meaning in 0.185
  await renderer.init();
  return renderer;
}

// Each renderer needs its own camera: WebGPURenderer rewrites the projection matrix for a 0..1 clip range
// and WebGLRenderer does not rewrite it back.
export function cloneCameraFor<T extends THREE.Camera>(camera: T): T {
  return camera.clone() as T;
}
```

Compare with the same canvas size and pixel ratio 1, fixed time, and probe pixels away from antialiased edges first.
Fix differences in this order: backend, canvas alpha, colour, order, depth, antialiasing.
`node scripts/browser-check.mjs` gives a check both renderers in one page: `import { WebGLRenderer } from 'three'`,
draw the old scene into `referenceCanvas`, the new one with the provided `renderer`, and compare `readPixels` of both.

## The canvas is transparent by default

`WebGPURenderer` defaults to `alpha: true` with a clear alpha of 0; `WebGLRenderer` defaults to `alpha: false`.
Measured: where nothing is drawn or a fragment is discarded, the canvas reads `0, 0, 0, 0` on WebGPURenderer and
`0, 0, 0, 255` on WebGLRenderer, so the page shows through. Construct with `alpha: false` or set an opaque clear
colour to get the old result. A screenshot over a black page hides this difference; compare alpha, or use a coloured
page background.

## Blending happens on linear values

`WebGPURenderer` draws into a linear intermediate target (half float by default) and applies tone mapping and the
output colour space in a final pass. `WebGLRenderer` converts in each material and blends the encoded values in the
canvas.

| 50% white over black (`opacity: 0.5`, sRGB output)  | Result |
| --------------------------------------------------- | ------ |
| WebGLRenderer                                       | 127    |
| WebGPURenderer, either backend                      | 188    |
| WebGPURenderer with `DirectRenderPipeline` (0.186+) | 127    |

Consequences: semi-transparent layers, soft edges, additive effects and antialiased text look lighter and thinner or
heavier than before. Options:

- Accept linear blending and retune opacities. This is the physically consistent result.
- Reproduce the old picture where it is a requirement (UI, text, sprites authored against display-space blending):

```ts
// three >= 0.186
import * as THREE from 'three/webgpu';

// Applies tone mapping and colour space conversion inside each material, as WebGLRenderer does, so
// blending happens on display-encoded values. Transmission and other framebuffer reads are unsupported.
export function createDisplaySpaceBlending(renderer: THREE.WebGPURenderer) {
  const pipeline = new THREE.DirectRenderPipeline(renderer);
  return (scene: THREE.Scene, camera: THREE.Camera) => pipeline.render(scene, camera);
}
```

`DirectRenderPipeline` skips the intermediate target. Its own documentation lists the costs: transparent blending is
"incorrect since it happens after output processing" (the WebGLRenderer behaviour), materials that sample the
framebuffer such as transmission are unsupported, `antialias` has no effect on the WebGL 2 backend, and
`renderer.compileAsync()` does not prepare its pipelines.

Also check:

- 0.185 changed how `WebGPURenderer` implements premultiplied alpha. The migration guide's advice for blending
  problems after that upgrade is an opaque background (`scene.background` or an opaque clear colour).
- The half-float target does not clamp at 1.0. Values above 1 survive until tone mapping; with `NoToneMapping` they
  clip at the output pass. Use `outputBufferType: THREE.UnsignedByteType` to get the clamping the 8-bit canvas gave.

## Draw order

`src/renderers/common/RenderList.js` sorts opaque objects by `groupOrder`, `renderOrder`, then depth front to back,
then id. `WebGLRenderer` sorts by `groupOrder`, `renderOrder`, material id, then depth. Transparent sorting is the
same in both (back to front).

Measured: two overlapping opaque quads with `depthTest: false`. WebGLRenderer shows the nearer one (drawn last by
material id); WebGPURenderer shows the farther one (drawn last because it is farther).

Anything that relied on creation order for opaque objects (UI layers, decals, skyboxes with depth disabled, coplanar
quads) needs an explicit `renderOrder`, or `transparent: true`, or a custom `renderer.setOpaqueSort()`.

Double-sided transparent materials are drawn back faces then front faces per object in both renderers unless
`forceSinglePass` is set.

## Depth

- **Polygon offset (backend).** The WebGPU backend passes `polygonOffsetUnits` as `depthBias`, which WebGPU defines as
  an integer; `depthBiasClamp` stays 0 and the bias applies to triangles only. Measured: a coplanar decal with
  `polygonOffsetUnits: -0.9` wins the depth test on WebGLRenderer and on the WebGL 2 fallback and loses it on the
  WebGPU backend. Use whole units of at least 1, add `polygonOffsetFactor`, or separate the layers by `renderOrder`
  with `depthTest: false`.
- **Clip range (backend).** WebGPU clip-space depth is 0..1. The renderer sets `camera.coordinateSystem` and rebuilds
  `camera.projectionMatrix` when it renders. Measured: `projectionMatrix.elements[10]` changed from -1.222 to -1.111
  after one WebGPU render, and a later WebGLRenderer render did not change it back. Give each renderer its own
  camera, and do not cache a projection matrix or its inverse across renderers.
- **Hand-written clip-space maths.** A `vertexNode`, or code that multiplies by the projection matrix itself, must
  apply projection last (`cameraProjectionMatrix.mul(modelViewMatrix).mul(position)`) and must not assume a -1..1
  depth range. Prefer `positionNode`, which leaves projection to three.
- **Precision.** `reversedDepthBuffer: true` improves far-distance precision on WebGPU; `logarithmicDepthBuffer` is
  ignored when it is on. Depth read in shaders then runs 1 (near) to 0 (far): use the helpers in
  [postprocessing.md](postprocessing.md).

## Antialiasing

- `antialias: true` means 4 samples. The WebGPU backend supports 1 or 4 only (`getSampleCount` in
  `src/renderers/webgpu/utils/WebGPUUtils.js`); a larger `samples` value is clamped. MSAA is disabled in WebGPU
  compatibility mode.
- The multisampled target is the linear intermediate target, so samples are averaged before tone mapping and
  encoding. Measured on a white/black edge covering half a pixel: 188 on WebGPURenderer (both backends), 128 on
  WebGLRenderer. Thin bright lines and text look different even with the same sample count.
- With a `RenderPipeline`, MSAA belongs to the pass: `pass(scene, camera, { samples: 4 })`. FXAA or SMAA run after
  `renderOutput()`.

## Texture and target orientation

- `screenUV` and `screenCoordinate` start at the top left on both backends.
- `readRenderTargetPixelsAsync` returns the top row first on the WebGPU backend and the bottom row first on the WebGL 2
  fallback. Tests that read targets need a per-backend row order or a vertically symmetric probe.
- On 0.185.1 an 8×8 target read back blank rows; 64×64 was correct. Use targets at least 64 pixels wide when testing
  that release.

## Pipelines compiled in the middle of a frame

The WebGPU backend creates a render pipeline the first time a material, geometry layout and render target combination
is drawn, synchronously in that frame. `await renderer.compileAsync(scene, camera)` creates them with the asynchronous
API first. It covers the given scene for the current render target; passes and compute nodes are prepared separately
([verification.md](verification.md)). Objects added later still compile on first draw: compile them against the scene
with `renderer.compileAsync(object, camera, scene)` before adding them.

## Device loss and errors

```ts
import * as THREE from 'three/webgpu';

export function watchRenderer(renderer: THREE.WebGPURenderer, onFatal: (message: string) => void): void {
  const defaultLost = renderer.onDeviceLost;
  renderer.onDeviceLost = (info) => {
    defaultLost.call(renderer, info); // keeps the internal lost flag, so render() and compute() stop
    onFatal(`${info.api} device lost: ${info.message}`); // recovery means a new renderer and new GPU resources
  };

  // Declared as (message: string) => void; at runtime the argument is an object.
  renderer.onError = ((info: string | { api: string; type: string; message: string }) => {
    onFatal(typeof info === 'string' ? info : `${info.api} ${info.type}: ${info.message}`);
  }) as (errorMessage: string) => void;
}
```

- The default `onDeviceLost` logs and sets an internal flag that turns `render()`, `compute()` and `compileAsync()`
  into no-ops. Replacing the handler without calling the default leaves the renderer drawing on a dead device.
- A loss with reason `destroyed` (the result of `renderer.dispose()`) is not reported.
- The WebGL 2 fallback routes `webglcontextlost` to the same handler.
- There is no automatic recovery. Create a new renderer and re-create GPU resources; storage buffer contents that
  existed only on the GPU are gone.

## Node materials on WebGLRenderer

`three/addons/tsl/WebGLNodesHandler.js` lets `WebGLRenderer` draw node materials. Read its header for the list of
unsupported features before relying on it; it is a bridge for incremental migration, not a third backend.
