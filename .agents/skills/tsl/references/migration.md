# GLSL and ShaderMaterial to TSL

Read this when porting a `ShaderMaterial`, `RawShaderMaterial`, an `onBeforeCompile` patch or a GLSL snippet.
Checked against three 0.185.1, 0.187.0 and 0.188.0.

`WebGPURenderer` does not run `ShaderMaterial`, `RawShaderMaterial` or `onBeforeCompile` (the builder logs
`Material "ShaderMaterial" is not compatible`). They have to become node materials. Classic built-in materials
(`MeshStandardMaterial`, …) are converted automatically.

## Method

1. Record what the old material does before touching it: a screenshot or probe pixels at fixed inputs on
   `WebGLRenderer`, plus its render state (`transparent`, `blending`, `depthTest`, `depthWrite`, `side`,
   `premultipliedAlpha`, `polygonOffset*`, `alphaTest`, `toneMapped`).
2. Pick the target by what the shader wrote:
   - It computed the final colour itself: `NodeMaterial` with `fragmentNode`. Nothing else is applied except the
     renderer's output transform.
   - It patched a built-in material with `onBeforeCompile`: the matching `*NodeMaterial` with the slot that
     corresponds to the patched chunk (`colorNode`, `normalNode`, `positionNode`, `emissiveNode`, `outputNode`).
3. Port vertex code to `positionNode` (local space). Use `vertexNode` only if the shader really replaces projection.
4. Carry the render state over by hand. None of it is in the graph.
5. Compare against step 1. Remaining differences are usually renderer differences, not port errors:
   [renderer-parity.md](renderer-parity.md).

## Example

```ts
import * as THREE from 'three/webgpu';
import { Discard, Fn, If, mix, positionLocal, sin, texture, time, uniform, uv, vec4 } from 'three/tsl';

// Port of a ShaderMaterial whose GLSL was:
//   vertex:   vec3 p = position; p.z += sin(p.x * 4.0 + uTime) * uAmplitude;
//             gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
//   fragment: vec4 c = texture2D(map, vUv); if (c.a < 0.1) discard;
//             gl_FragColor = vec4(mix(c.rgb, uTint, uMix), c.a);
export function createWaveMaterial(map: THREE.Texture) {
  const amplitude = uniform(0.2);
  const tint = uniform(new THREE.Color('#ff5500'));
  const blend = uniform(0.5);

  // ShaderMaterial is unlit and writes its colour unchanged: NodeMaterial + fragmentNode is the equivalent.
  const material = new THREE.NodeMaterial();
  material.transparent = true; // render state is not part of the graph; carry it over by hand

  // positionNode is a local-space position; three applies model, view and projection.
  material.positionNode = Fn(() => {
    const position = positionLocal.toVar();
    position.z.addAssign(sin(position.x.mul(4).add(time)).mul(amplitude));
    return position;
  })();

  material.fragmentNode = Fn(() => {
    const sampled = texture(map, uv()); // no varying needed: uv() is interpolated for you
    If(sampled.a.lessThan(0.1), () => {
      Discard();
    });
    return vec4(mix(sampled.rgb, tint, blend), sampled.a);
  })();

  return { material, amplitude, tint, blend };
}
```

`uniforms.uMix.value = x` becomes `blend.value = x`. `defines` and `#ifdef` become JavaScript constants and `if`
statements that run while the graph is built.

## Name mapping

| GLSL (three's ShaderMaterial environment)          | TSL                                                                |
| -------------------------------------------------- | ------------------------------------------------------------------ |
| `position`, `normal`, `uv`, `color`                | `positionLocal`, `normalLocal`, `uv()`, `vertexColor()`            |
| custom `attribute vec3 aOffset`                    | `attribute<'vec3'>('aOffset', 'vec3')`                             |
| `modelMatrix`, `modelViewMatrix`, `normalMatrix`   | `modelWorldMatrix`, `modelViewMatrix`, `modelNormalMatrix`         |
| `viewMatrix`, `projectionMatrix`, `cameraPosition` | `cameraViewMatrix`, `cameraProjectionMatrix`, `cameraPosition`     |
| `varying vec3 vWorld` written in the vertex shader | use `positionWorld` (or `vertexStage(expr)`) in the fragment graph |
| `gl_FragCoord.xy`                                  | `screenCoordinate` (origin top left; GLSL on WebGL is bottom left) |
| `gl_FragCoord.xy / resolution`                     | `screenUV`                                                         |
| `gl_FrontFacing`, `gl_PointCoord`                  | `frontFacing`, `pointUV`                                           |
| `gl_VertexID`, `gl_InstanceID`                     | `vertexIndex`, `instanceIndex`                                     |
| `texture2D(map, uv)`, `texelFetch`, `textureSize`  | `texture(map, uv)`, `textureLoad`, `textureSize`                   |
| `discard`                                          | `Discard()` inside `If`, or `condition.discard()`                  |
| `a * b + c` on vectors or matrices                 | `a.mul(b).add(c)`; JavaScript operators do not build nodes         |
| `a < b`, `a == b`, `!a`, `a && b`                  | `a.lessThan(b)`, `a.equal(b)`, `a.not()`, `a.and(b)`               |
| `cond ? a : b`                                     | `select(cond, a, b)`                                               |
| `mod`, `atan(y, x)`, `inversesqrt`                 | `mod` (same floored result), `atan(y, x)`, `inverseSqrt`           |
| `clamp(x, 0.0, 1.0)`                               | `x.saturate()`                                                     |
| `mat2(a, b, c, d)` with constants                  | `mat2(vec2(a, b), vec2(c, d))` — see below                         |
| `out vec4` to several targets                      | `mrt({ output, name: node })` on a pass                            |

Confirm a name on the installed release before relying on the table:
`node scripts/tsl-exports.mjs --dir <projectDir> modelWorldMatrix pointUV`.

## Traps in a port

- **Literal matrices transpose.** GLSL constructors take columns; TSL matrix constructors with number literals take
  rows. Use column vectors. Details in [nodes.md](nodes.md).
- **`gl_FragCoord` y.** Screen-space effects written for WebGL come out upside down unless the y term is flipped
  (`screenSize.y.sub(screenCoordinate.y)`), or better, rewritten on `screenUV`.
- **Clip-space depth.** Vertex shaders that write `gl_Position.z` directly, or bias it, assume -1..1. WebGPU uses
  0..1.
- **`vec3 * mat3` order.** `a.mul(b)` keeps GLSL's meaning for matrix-vector and vector-matrix products; keep the
  operand order of the source.
- **Colour.** A `ShaderMaterial` wrote display-encoded values straight to the canvas unless it included the
  colour space chunk. A `fragmentNode` writes linear working-space values that the renderer then encodes. Constants
  tuned by eye in the old shader need converting (`new THREE.Color(hex)` converts sRGB hex to linear) or the picture
  comes out washed out.
- **Uniform types.** `uniform(0)` is a float. Integer and boolean uniforms need `uniform(0, 'int')` or `uniform(true)`.

## The shipped transpiler

`three/examples/jsm/transpiler` converts GLSL text to TSL text. It is a first draft, not a port:

```js
import GLSLDecoder from 'three/examples/jsm/transpiler/GLSLDecoder.js';
import TSLEncoder from 'three/examples/jsm/transpiler/TSLEncoder.js';

const encoder = new TSLEncoder();
encoder.iife = false; // emit ES module code with imports
console.log(encoder.emit(new GLSLDecoder().parse(glslSource)));
```

Checked on 0.185 and 0.188 (identical output). What it leaves for you:

- `mat2(0.0, 1.0, -1.0, 0.0)` is copied as is, so the matrix is transposed.
- `gl_FragColor.assign(…)` and `gl_Position` stay as undefined names: return the value from the `Fn` and assign it to
  a material slot.
- Uniforms become `uniform('float')`, samplers `texture(/* <THREE.Texture> */)`, varyings `varying(vec2(), 'vUv')`:
  placeholders with no values and no connection between stages.
- `#ifdef` blocks are decided while transpiling (an undefined symbol takes the `#else` branch), so variants are lost.
- `ShaderMaterial` built-ins that have other names in TSL (`projectionMatrix`, `position`) are left as undefined
  names.
