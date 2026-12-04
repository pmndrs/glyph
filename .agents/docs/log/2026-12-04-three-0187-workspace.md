---
type: Log Entry
title: 'Develop and test on Three 0.187.0'
generated:
  by: process:docs-new
  at: '2026-12-04T15:24:04Z'
---

The workspace `renderer` catalog moves Three.js from 0.185.1 to 0.187.0 and `@types/three` from 0.185.4 to 0.187.0.
The published peer range of [`@pmndrs/glyph`](../packages/glyph.md) is `three >=0.185.0` with no ceiling, so an
unpinned install resolves 0.187.0 while every workspace test ran on 0.185.1; issue 335 recorded 38 failing package
tests there. No package source changed: all 38 were test harness and test stand-in assumptions.

- **Shader harness (31 tests and their 3 parent rows).** r187 node builders share bind groups through `renderer._bindings`, which is `null`
  until the renderer has a device, and skip sharing only when it is `undefined`. The device-less renderer in
  `tests/support/node-material-shaders.mjs` now clears the field; `extract-bitmap-tsl-shader.mjs` uses the same
  renderer instead of its own copy.
- **Storage release (4 tests).** r185/r186 free a storage attribute only when the renderer's attribute manager
  deletes it, which `three/internal/attribute-disposal.ts` asks for. From r187 the manager listens for the
  attribute's `dispose` event, and the package already skips its bridge there. The stand-in in `three-v1.test.mjs`
  modelled only the r185/r186 path and one test asserted the installed revision; it now records what the installed
  Three would free on either path.
- **Benchmarks.** `Renderer.dispose()` is async in r187 and loses the WebGL context only of a canvas Three created.
  `disposeConfiguredRenderer` waited for a context-loss event that no longer came, so every WebGL2 conformance case
  timed out; it now awaits the disposal and releases the context itself.
- **Coverage kept for the floor.** `glyph:peer-check` now runs `three-v1.test.mjs`, and CI gained a
  `--three 0.186.1` step, so the r185/r186 storage-release path still runs. `benchmark:three-storage-lifetime`
  accepts and defaults to 0.187.0. The example raster package's Three peer range lost its `<0.186` ceiling.

Checked on 0.187.0: `pnpm build`, `pnpm test` (1,537 package tests) and `pnpm check` (16 browser conformance cases)
pass. `glyph:peer-check` passes at Three 0.185.0, 0.186.1 and 0.187.0, and at Fiber 10.0.0-alpha.6 and React 19.3.1
under both Fiber lines (236 tests each). In Chromium 149, `benchmark:three-storage-lifetime` passes all five
scenarios on 0.187.0 (WebGPU storage buffers 10 drawn, 2 empty, 0 after disposal), and `benchmark:v1-bitmap` with and
without `--typegpu`, `benchmark:typegpu-parity`, `benchmark:retained-uploads` and `benchmark:frustum-culling` pass.
Not run: Safari and Firefox, and the Labs performance suites on 0.187.0.
