---
name: tsl
description: Write, port, review, debug and verify Three.js Shading Language (TSL) code and the WebGPURenderer stack it runs on. Use whenever work touches `three/tsl`, `three/webgpu`, a NodeMaterial or a `*Node` material slot, `Fn`/`uniform`/`storage` graphs, compute nodes, `RenderPipeline`/`pass()` post-processing, a ShaderMaterial or GLSL port to TSL, a WebGLRenderer to WebGPURenderer move, or a picture that differs between the two renderers or between the WebGPU and WebGL 2 backends, even if TSL is not named. Not for GLSL or ShaderMaterial work that stays on WebGLRenderer, hand-written WGSL outside three, or other engines.
license: MIT
---

# Three.js Shading Language

TSL changes in every three release, the type declarations lag the runtime, and add-on signatures change without a
deprecation warning. Remembered API, including the samples in this skill, is a starting point: the installed package
decides. Everything here was checked against three 0.188.0, and against 0.185.1 and 0.187.0 unless a sample or
sentence names a release.

## First: pin the version

Run these with the project directory (script paths are relative to this skill):

```sh
node scripts/three-versions.mjs <projectDir>     # three, @types/three, typescript, mismatches, duplicate copies
node scripts/tsl-exports.mjs --dir <projectDir> Fn storage PostProcessing   # is each name exported, and from where
node scripts/tsl-exports.mjs --dir <projectDir> --search 'depth'            # find the current name
```

Then read the source of what you are about to call in `node_modules/three/src` or `node_modules/three/examples/jsm`.
Its JSDoc is the reference; `@types/three` is a second opinion that can be wrong in both directions. If the installed
release is not one named above, read [references/versions.md](references/versions.md) first.

## Read the reference for the surface you are changing

| Work                                                                    | Read                                                           |
| ----------------------------------------------------------------------- | -------------------------------------------------------------- |
| Node graphs, material slots, `Fn`, control flow, textures, matrices     | [references/nodes.md](references/nodes.md)                     |
| Storage buffers, compute, readback, GPU timing, WebGL 2 compute limits  | [references/compute.md](references/compute.md)                 |
| `RenderPipeline`, `pass()`, MRT, depth, shipped effects, custom effects | [references/postprocessing.md](references/postprocessing.md)   |
| GLSL or `ShaderMaterial` to TSL                                         | [references/migration.md](references/migration.md)             |
| A scene that looks different after leaving WebGLRenderer; device loss   | [references/renderer-parity.md](references/renderer-parity.md) |
| Type errors, casts, declaration gaps                                    | [references/typescript.md](references/typescript.md)           |
| Proving it works: backend, shader text, pixels, precompilation          | [references/verification.md](references/verification.md)       |
| A name that no longer exists, or a release other than 0.188             | [references/versions.md](references/versions.md)               |

## Scripts

All take `--dir <projectDir>` and use the three installed there. The two browser scripts need `playwright-core`
(resolved from the project, or `--playwright <package dir>`) and an installed Chrome; they run headless.

| Script                               | Use                                                                                                                                            |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/three-versions.mjs <dir>`   | Installed and declared versions, type/runtime mismatch, duplicate copies                                                                       |
| `scripts/tsl-exports.mjs name…`      | Which entry point exports a name; `--search <regex>` to find one                                                                               |
| `scripts/browser-check.mjs check.js` | Run a check on the WebGPU backend and the WebGL 2 fallback; fails on a silent fallback, three errors and warnings, device loss, or `ok: false` |
| `scripts/dump-shaders.mjs entry.js`  | Write the WGSL and GLSL three generates for a material, mesh or compute node                                                                   |
| `scripts/check-samples.mjs`          | Maintenance: typecheck every sample in this skill against an installed release                                                                 |

## The shape of TSL code

```ts
import * as THREE from 'three/webgpu';
import { Fn, positionLocal, sin, time, uniform, vec3 } from 'three/tsl';

export async function createRenderer(canvas: HTMLCanvasElement, requireWebGPU = true) {
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: true });
  await renderer.init(); // the backend is chosen here, not in the constructor
  // `isWebGPUBackend` exists at runtime but is not declared on the Backend base type.
  const backend = renderer.backend as { isWebGPUBackend?: boolean };
  if (requireWebGPU && backend.isWebGPUBackend !== true) {
    throw new Error('WebGPU was requested but three fell back to the WebGL 2 backend');
  }
  return renderer;
}

export const amplitude = uniform(0.1); // change with amplitude.value, no recompile

export const material = new THREE.MeshStandardNodeMaterial();
material.colorNode = vec3(0.2, 0.5, 1);
material.positionNode = Fn(() => {
  const position = positionLocal.toVar(); // a node is a value; toVar() makes it assignable
  position.y.addAssign(sin(position.x.mul(4).add(time)).mul(amplitude));
  return position;
})(); // the trailing call turns the Fn into a node
```

JavaScript in a graph runs once, while the graph is built; nodes run on the GPU. A JavaScript `if` or `for` selects or
repeats graph structure. `If`, `Loop`, `select` and node methods become shader code.

## What goes wrong

Each of these was reproduced in Chrome. The linked reference has the measurement and the fix.

- **Fallback is silent.** Without WebGPU the renderer warns once and runs WebGL 2. `renderer.backend` reports the
  requested backend until `init()` resolves, so assert after it. The fallback also has a narrower compute model.
  → [verification](references/verification.md), [compute](references/compute.md)
- **Shader failures do not throw.** Invalid WGSL and failed pipelines are reported through three's console wrapper
  and `renderer.onError`, and the object is not drawn. A test that only waits for a frame passes.
  → [verification](references/verification.md)
- **Matrix constructors change meaning with the argument kind.** `mat2(a, b, c, d)` is column order for node
  arguments and row order for number literals. The GLSL transpiler copies literal matrices unchanged, so they come
  out transposed. → [nodes](references/nodes.md), [migration](references/migration.md)
- **Method forms reorder arguments.** `x.step(edge)`, `x.smoothstep(low, high)` and `t.mix(a, b)` take the varying
  operand as the receiver. → [nodes](references/nodes.md)
- **`select` is not branchless.** It is emitted as `if`/`else` when a side has work in it. Read the shader before
  making a cost claim. → [verification](references/verification.md)
- **Blending and the MSAA resolve happen in linear space.** 50% white over black is 188 on WebGPURenderer and 127 on
  WebGLRenderer. Canvas alpha, opaque draw order, fractional polygon offset, render-target row order and camera reuse
  differ too.
  → [renderer-parity](references/renderer-parity.md)
- **Pipelines are created in the frame that first needs them.** `renderer.compileAsync(scene, camera)` prepares the
  current render target only; a scene drawn through `pass()` needs `scenePass.compileAsync(renderer)`.
  → [verification](references/verification.md)
- **Signatures move between releases.** `storage()` lost its count argument and `denoise()` became options-based in
  0.188; `TempNode` is deprecated since 0.187; `PostProcessing` is `RenderPipeline` since 0.183.
  → [versions](references/versions.md)

## Working rules

- Keep the renderer the project already uses unless the task is a migration. A TSL task is not a reason to rewrite
  working GLSL.
- Prefer a shipped node or add-on (`three/addons/tsl/**`) over a new pass, and read its installed source for the
  current signature, channel layout and disposal.
- Keep node types. `Node<'vec3'>` carries operators and swizzles; bare `Node`, `any` and double casts remove them. One
  commented cast at a declaration gap is fine; scattered `@ts-expect-error` is not.
- Whoever creates a render target, storage attribute, pass or material disposes it. Custom passes restore the renderer
  state they change.

## Before calling it done

1. The project's own typecheck and lint pass, with the project's compiler.
2. A real browser initialised the real renderer and the test asserted which backend ran
   (`node scripts/browser-check.mjs check.js --dir <projectDir>`, or the project's own browser test). If the WebGL 2
   fallback is supported, it ran there too with `forceWebGL: true`.
3. Console errors, three warnings, `renderer.onError` and device loss fail the test.
4. Fixed inputs produced checked pixels or buffer values, and a deliberately wrong input made the check fail.
5. Claims about branches, loops or duplicated work were read off the emitted shader:
   `node scripts/dump-shaders.mjs entry.js --dir <projectDir> --out <dir>`.
6. Timing claims come after correctness, from a hardware GPU, with compilation and readback reported separately.

State which of these ran and which did not. An unrun check is a fact about the work, not a detail to leave out.

## Provenance

Adapted from `thejustinwalsh/three-flatland` `skills/tsl` at commit `2935a89fcd9999e8a8b3d3b733f7f7302285cd60`. API
facts come from the three.js package source and its migration guide
(<https://github.com/mrdoob/three.js/wiki/Migration-Guide>); behaviour statements come from runs in Chrome against the
releases named above.
