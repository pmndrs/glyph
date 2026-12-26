# Nodes and materials

Read this before writing or reviewing a node graph. Checked against three 0.185.1, 0.187.0 and 0.188.0.

## Entry points

- `three/webgpu`: `WebGPURenderer`, every `*NodeMaterial`, node classes (`Node`, `UniformNode`, `TextureNode`,
  `PassNode`, `ComputeNode`), `RenderPipeline`, storage attributes, and all of core three. Import `THREE` from here,
  not from `three`, in a file that uses the node system.
- `three/tsl`: the functions and constants used to build graphs.
- `three/addons/tsl/**`: shipped effects and utilities. `three/addons/inspector/Inspector.js`: the debugging overlay
  (not exported from `three/webgpu`).

Types and classes come from the public entry points (`import type { Node } from 'three/webgpu'`). `three/src/...`
paths are not needed.

## Material slots

Assign a node to a slot; `null` restores the built-in behaviour. Names in 0.188 (`src/materials/nodes/NodeMaterial.js`):

| Slot                                                                                                             | Meaning                                                                 |
| ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `colorNode`, `opacityNode`, `alphaTestNode`, `maskNode`                                                          | Base colour (before lighting), alpha, discard threshold, discard        |
| `normalNode`                                                                                                     | View-space normal used for lighting                                     |
| `positionNode`                                                                                                   | Local-space vertex position; three applies model, view, projection      |
| `vertexNode`                                                                                                     | Clip-space position; replaces the whole vertex transform                |
| `fragmentNode`                                                                                                   | Final fragment value; lighting and the rest of the material are skipped |
| `outputNode`                                                                                                     | Final colour after lighting; `output` is the lit colour to start from   |
| `emissiveNode`, `metalnessNode`, `roughnessNode`                                                                 | `MeshStandardNodeMaterial` and subclasses                               |
| `lightsNode`, `envNode`, `aoNode`, `lightMapNode`                                                                | Lighting inputs                                                         |
| `depthNode`                                                                                                      | Fragment depth                                                          |
| `backdropNode`, `backdropAlphaNode`                                                                              | Colour behind the surface (refraction-style effects)                    |
| `castShadowNode`, `receivedShadowNode`, `maskShadowNode`, `castShadowPositionNode`, `receivedShadowPositionNode` | Shadow overrides                                                        |
| `mrtNode`                                                                                                        | Per-material values for MRT attachments                                 |
| `geometryNode`, `contextNode`                                                                                    | Runs before the vertex stage; context overrides                         |

`SpriteNodeMaterial` adds `positionNode` (centre), `rotationNode`, `scaleNode`; `PointsNodeMaterial` adds `sizeNode`.
A classic material class name with `Node` inserted exists for each built-in (`MeshBasicNodeMaterial`,
`MeshPhysicalNodeMaterial`, …). `NodeMaterial` itself is unlit and needs `fragmentNode` or `colorNode`.

## Functions

```ts
import type { Node } from 'three/webgpu';
import { Fn, If, Loop, float, mix, vec3 } from 'three/tsl';

// Positional parameters: annotate the tuple, or TypeScript reads the first parameter as the builder.
export const tint = Fn(([base, amount]: [Node<'vec3'>, Node<'float'>]) => mix(base, vec3(1), amount));

// Named parameters.
export const fade = Fn(({ base, amount }: { base: Node<'vec3'>; amount: Node<'float'> }) => base.mul(amount));

// A layout emits a real shader function instead of inlining the body at each call.
export const stripes = Fn(([coordinate, count]: [Node<'float'>, Node<'float'>]) => {
  const value = float(0).toVar();
  Loop(4, ({ i }) => {
    If(coordinate.mul(count).fract().greaterThan(float(i).mul(0.25)), () => {
      value.addAssign(0.25);
    });
  });
  return value;
}).setLayout({
  name: 'stripes',
  type: 'float',
  inputs: [
    { name: 'coordinate', type: 'float' },
    { name: 'count', type: 'float' },
  ],
});

export const example = fade({ base: tint(vec3(1, 0, 0), 0.5), amount: stripes(float(0.3), 8) });
```

- A `Fn` body runs when the graph is built. Calling the `Fn` returns a node; without a layout the body is inlined at
  every call.
- Assignment needs a variable: `.toVar()` for a mutable local, `.toConst()` for a named constant. Do not assign to
  a parameter, a uniform or an expression; copy it with `.toVar()` first.
- `.setName('name')` names a variable or uniform in the shader. `.label()` is its deprecated spelling.
- Use `wgslFn()` / `glslFn()` only for code that cannot be expressed as nodes; such a function works on one backend.

## Number literals and matrices

```ts
import type { Node } from 'three/webgpu';
import { mat2, vec2 } from 'three/tsl';

// GLSL: mat2(c, s, -s, c) lists columns. In TSL the meaning depends on the argument kind.
export function rotate(point: Node<'vec2'>, cos: Node<'float'>, sin: Node<'float'>): Node<'vec2'> {
  // Node arguments are passed through as columns, like GLSL and WGSL.
  return mat2(cos, sin, sin.negate(), cos).mul(point);
}

// Number literals are read in row order (the order of THREE.Matrix2.set):
// this is the matrix with rows (0, 1) and (-1, 0), the transpose of the GLSL constructor.
export const quarterTurnClockwise = mat2(0, 1, -1, 0);

// Column vectors are unambiguous in both cases.
export const quarterTurnCounterClockwise = mat2(vec2(0, 1), vec2(-1, 0));
```

Measured: `mat2(0, 1, -1, 0).mul(vec2(1, 0))` gives `(0, -1)`; the emitted WGSL is `mat2x2(0, -1, 1, 0)`. The same
rule applies to `mat3` and `mat4` with number arguments. Pass column vectors when porting a GLSL constructor.

JavaScript numbers become `float` unless the other operand fixes the type. Where a declaration or a builder needs an
integer, say so: `int(2)`, `uint(2)`. `Switch(value).Case(int(0), …)`, `.level(int(1))` and `.bias(float(1))` do not
accept bare numbers in the declarations.

## Method forms

A method is the function with the receiver as first argument, except these, where the receiver is the varying operand
(`src/nodes/math/MathNode.js`):

| Method                    | Equals                     |
| ------------------------- | -------------------------- |
| `x.step(edge)`            | `step(edge, x)`            |
| `x.smoothstep(low, high)` | `smoothstep(low, high, x)` |
| `t.mix(a, b)`             | `mix(a, b, t)`             |

`mod(a, b)` and `a.mod(b)` on floats follow GLSL (floored): `mod(-0.25, 1)` is `0.75` on both backends. Comparison is
`equal`, `notEqual`, `lessThan`, `greaterThanEqual`, …; there is no `equals`. Two-argument arctangent is
`atan(y, x)`; `atan2` is not exported.

## Control flow

- `If(cond, () => {…}).ElseIf(cond, () => {…}).Else(() => {…})` and `Switch(value).Case(…).Default(…)` are statements;
  results leave through a `toVar()` variable.
- `select(cond, a, b)` is an expression, but the emitted WGSL for it was an `if`/`else` writing a temporary. It is
  not guaranteed branchless, and it is not guaranteed to evaluate both sides.
- `Loop(count, ({ i }) => {…})`, `Loop({ start, end, type: 'int', condition: '<' }, ({ i }) => {…})`, nested ranges
  as further arguments, `Break()`, `Continue()`.
- `Discard()` inside `If`, or `value.discard()` on a condition.
- A JavaScript `if` on a node is always truthy: the node is an object.

## Inputs

```ts
import * as THREE from 'three/webgpu';
import { attribute, positionWorld, texture, uniform, uv, varying, vec4, vertexStage } from 'three/tsl';

export function createMaterial(map: THREE.Texture) {
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true });

  const gain = uniform(1); // UniformNode<'float', number>; set gain.value
  const tintColor = uniform(new THREE.Color('#ffaa00')); // type follows the JavaScript value
  const cameraHeight = uniform(0).onRenderUpdate(({ camera }) => camera?.position.y ?? 0); // refreshed by three

  // The generic states the shader type; the string is what the builder uses.
  const instanceTint = attribute<'vec3'>('instanceTint', 'vec3');

  // Computed per vertex, interpolated, then read per fragment.
  const height = vertexStage(positionWorld.y);
  const namedHeight = varying(positionWorld.y, 'vHeight');

  const base = texture(map, uv()); // TextureNode
  const shifted = base.sample(uv().add(0.01)); // same texture and sampler, other coordinates

  material.colorNode = vec4(base.rgb.mul(tintColor).mul(instanceTint), base.a).mul(gain);
  material.opacityNode = shifted.a.mul(height.add(namedHeight).sub(cameraHeight).saturate());
  return { material, gain, tintColor };
}
```

- `uniform(value)` infers the type from a number, `Color`, `Vector*` or `Matrix*`. Update hooks:
  `.onFrameUpdate`, `.onRenderUpdate`, `.onObjectUpdate`; the callback's `renderer`, `camera`, `object` and `scene`
  can be null.
- `uniformArray(values, type)` for arrays; `.element(i)` to read.
- Position and normal come per space: `positionGeometry` (the raw attribute), `positionLocal`, `positionWorld`,
  `positionView`; `normalLocal`, `normalView`, `normalWorld`. Since 0.185 `positionLocal` read inside `positionNode`
  does not carry skinning or other internal vertex transforms; the migration guide points to `positionGeometry` for
  the untransformed vertices.
- `screenUV` (0..1) and `screenCoordinate` (pixels) have their origin at the top left on both backends.
  `viewportUV` is relative to the viewport rectangle. `screenSize` is the drawing buffer size.
- Anything used in the fragment stage that is computed from vertex data is interpolated automatically; `vertexStage()`
  or `varying()` forces the computation into the vertex stage.

## Textures

- `texture(map, coordinates)` returns a `TextureNode`. `.sample(coordinates)` reuses the texture with other
  coordinates; `.level(int)` picks a mip; `.bias(float)`, `.grad(dx, dy)`, `.blur(amount)` exist; `textureLoad(map,
ivec2)` reads a texel without a sampler.
- `.bias()` on a texture whose filters are all `NearestFilter` (the `DataTexture` default) produced invalid WGSL
  (`unresolved value 'nodeUniformN_sampler'`) on 0.185 and 0.188. Give the texture a linear filter or do not bias it.
- A texture's colour space is applied on sampling: mark colour maps `SRGBColorSpace` and data maps `NoColorSpace`.
- A render-target texture sampled with a mesh's `uv()` appears vertically flipped relative to `screenUV`, on both
  backends. Sample screen-aligned targets with `screenUV`.
- The UV transform is `texture.matrix` through the `uv` slot; in 0.188 `textureMatrix(texture)` exposes it and
  `TextureNode.setUpdateMatrix()` is deprecated.

## Custom node classes

Write a class only when a `Fn` cannot do it: the node owns GPU resources, renders in `updateBefore()`, or needs builder
access. Extend `Node` from 0.187 (`TempNode` warns "Extend Node instead"; up to 0.186 the shipped effects extend
`TempNode`). [postprocessing.md](postprocessing.md) has a complete example.
