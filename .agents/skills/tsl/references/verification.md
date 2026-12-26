# Verification

Read this before claiming that TSL code works, is fast, or matches another renderer. Checked against three 0.185.1,
0.187.0 and 0.188.0 in headless Chrome.

Typechecking proves little here: the graph is assembled at run time, shader errors are asynchronous, and a missing
WebGPU adapter changes the backend without an exception.

## What three reports, and where

| Event                                   | How it surfaces                                                                                                                                                     |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WebGPU unavailable                      | One warning, then the WebGL 2 backend. `renderer.backend` changes inside `init()`                                                                                   |
| Invalid WGSL, failed pipeline (WebGPU)  | `console.error` through three's wrapper, with the WGSL line; and `renderer.onError` for the uncaptured validation error. Nothing is thrown; the object is not drawn |
| GLSL compile or link failure (fallback) | `console.error` with the program log. `renderer.debug.onShaderError` is WebGL-only                                                                                  |
| TSL graph misuse                        | `console.warn`/`error` starting with `TSL:`. Set `THREE.Node.captureStackTrace = true` before building the graph to get the source location                         |
| Device lost                             | `renderer.onDeviceLost(info)`; later renders are silently skipped                                                                                                   |

`THREE.setConsoleFunction((type, message, ...params) => …)` receives everything three logs, which is more reliable
than scraping the browser console.

## Run a check in Chrome

```sh
node scripts/browser-check.mjs check.js --dir <projectDir> --backend both
```

`check.js` default-exports `async ({ THREE, renderer, canvas, backend, readPixels }) => ({ ok, ...values })`. The
script initialises a real `WebGPURenderer` in headless Chrome for each backend, asserts the backend that ran, collects
three's errors and warnings, `onError` and device loss, and exits non-zero on any of them or on `ok: false`. It needs
`playwright-core` (resolved from the project, or `--playwright <dir>`) and an installed Chrome; it opens no window.
Imports resolve as in a bundler: `three` is the classic build, so a check can also create a `WebGLRenderer` on the
provided `referenceCanvas` and compare both pictures with `readPixels(points, referenceCanvas)`. Relative imports,
including `.ts` files, are served from the check's directory.

For a project's own test suite, the same checks in one function:

```ts
import * as THREE from 'three/webgpu';

export type BackendName = 'webgpu' | 'webgl2';

export interface Evidence {
  revision: string;
  backend: BackendName;
  problems: string[];
  pixels: Record<string, number[]>;
}

// Runs in the page. `draw` renders one deterministic frame; `probes` are canvas pixels to read, top-left origin.
export async function collectEvidence(
  expected: BackendName,
  draw: (renderer: THREE.WebGPURenderer) => void | Promise<void>,
  probes: Record<string, [x: number, y: number]>,
  size = 64,
): Promise<Evidence> {
  const problems: string[] = [];
  // three reports shader, pipeline and TSL errors through its console wrapper, not through exceptions.
  THREE.setConsoleFunction((type, message, ...params) => {
    if (type !== 'log') problems.push(`${type}: ${message} ${params.map(String).join(' ')}`);
  });

  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const renderer = new THREE.WebGPURenderer({ canvas, forceWebGL: expected === 'webgl2' });
  renderer.onDeviceLost = (info) => problems.push(`device lost: ${info.message}`);
  renderer.onError = ((info: unknown) => problems.push(`uncaptured: ${JSON.stringify(info)}`)) as (
    message: string,
  ) => void;
  await renderer.init();

  const backend: BackendName =
    (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend === true ? 'webgpu' : 'webgl2';
  if (backend !== expected) problems.push(`expected the ${expected} backend, got ${backend}`);

  await draw(renderer);

  // Copy in the same task as the last render: a WebGPU canvas is only readable until the frame is presented.
  const copy = document.createElement('canvas');
  copy.width = copy.height = size;
  const context = copy.getContext('2d', { willReadFrequently: true })!;
  context.drawImage(canvas, 0, 0);
  const pixels: Record<string, number[]> = {};
  for (const [name, [x, y]] of Object.entries(probes)) pixels[name] = Array.from(context.getImageData(x, y, 1, 1).data);

  // Pipeline validation results arrive asynchronously; let the device finish before reading `problems`.
  const device = (renderer.backend as { device?: { queue: { onSubmittedWorkDone(): Promise<void> } } }).device;
  if (device) await device.queue.onSubmittedWorkDone();
  await new Promise((resolve) => setTimeout(resolve, 0));

  renderer.dispose();
  return { revision: THREE.REVISION, backend, problems, pixels };
}
```

Run it for `'webgpu'` and, if the fallback is supported, `'webgl2'`. Then break something on purpose (a wrong
expected colour, an invalid `wgslFn`) and confirm the test fails: measured here, a broken shader produced several
`problems` entries on WebGPU and one on the fallback, and a blocked adapter produced "expected the webgpu backend".

Pixel checks:

- Use fixed size, pixel ratio 1, fixed uniforms instead of `time`, and probes away from edges.
- Canvas reads have a top-left origin. `readRenderTargetPixelsAsync` returns the top row first on WebGPU and the
  bottom row first on the fallback.
- Expected values are display-encoded: linear 0.5 reads 188, not 128, with sRGB output. Set
  `renderer.outputColorSpace = THREE.LinearSRGBColorSpace` in a test to compare raw node output.
- Allow a tolerance of 1–2 per channel between backends.

Headless Chrome needs `--enable-unsafe-webgpu` on some platforms, and may use a software adapter. That is fine for
correctness and useless for timing.

## Read the generated shader

```sh
node scripts/dump-shaders.mjs entry.js --dir <projectDir> --out shaders/      # default export: material, mesh or compute node
node scripts/dump-shaders.mjs entry.js --export update --backend webgpu       # a named export, one backend
```

In application code the same text comes from `await renderer.debug.getShaderAsync(scene, camera, object)`
(`vertexShader`, `fragmentShader`).

Look for: an `if`/`else` where a `select` was meant to be branchless; a `Fn` body inlined at every call (give it a
layout); the same texture sampled more than once (store the sample in a variable with `.toVar()`); work in the
fragment stage that could be a varying; loops that did not unroll or did not stay loops as intended.

## Pipelines created during a frame

Count them. Wrap the device methods before the first render and compare the numbers at the first visible frame:

```js
const proto = GPUDevice.prototype;
const counts = { sync: 0, async: 0 };
for (const [name, key] of [
  ['createRenderPipeline', 'sync'],
  ['createRenderPipelineAsync', 'async'],
]) {
  const original = proto[name];
  proto[name] = function (...args) {
    counts[key]++;
    return original.apply(this, args);
  };
}
```

Measured on 0.188: a first `render()` without preparation created its pipelines synchronously in that frame; after
`await renderer.compileAsync(scene, camera)` the first frame created none. What each call prepares:

| Call                                           | Prepares                                                 | Since            |
| ---------------------------------------------- | -------------------------------------------------------- | ---------------- |
| `renderer.compileAsync(scene, camera)`         | The scene's materials for the current render target      | —                |
| `renderer.compileAsync(object, camera, scene)` | An object not yet added, with the scene's lights and fog | —                |
| `scenePass.compileAsync(renderer)`             | The scene as rendered by that pass (call after `setMRT`) | 0.185 or earlier |
| `renderer.compileComputeAsync(nodes)`          | Compute pipelines                                        | 0.186            |

`DirectRenderPipeline` is not covered by `compileAsync`. The fourth argument of `compileAsync` is a progress callback
in 0.188; the migration guide announces that it moves into an options object in the next release.

## Performance claims

Report in this order and keep the parts separate: correctness evidence; the GPU and backend; pipeline creation time;
steady-state frame or pass time (`GPUTimer` on 0.188, [compute.md](compute.md)); readback latency. A number from a
software adapter, from the first frame, or from a frame that includes a readback does not describe steady-state cost.
