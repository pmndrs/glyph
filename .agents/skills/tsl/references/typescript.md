# TypeScript with TSL

Read this when a TSL file does not typecheck, or before adding a cast. Checked with `@types/three` 0.185.4, 0.187.0
and 0.188.0 against the matching runtime.

`@types/three` is a separate package written by hand after each release. It must be the same minor version as
`three` (`node scripts/three-versions.mjs <projectDir>` reports a mismatch). When types and runtime disagree, the
runtime source is right; decide which one is wrong before changing code.

## Useful types

```ts
import type { Node, UniformNode } from 'three/webgpu';
import { float, uniform, vec3 } from 'three/tsl';

// Accept a literal or a node, return a node of a known type.
export type FloatInput = number | Node<'float'>;
export const asFloat = (value: FloatInput): Node<'float'> => (typeof value === 'number' ? float(value) : value);

// Class fields need both the shader type and the JavaScript value type.
export class Glow {
  readonly strength: UniformNode<'float', number> = uniform(1);

  apply(color: Node<'vec3'>, amount: FloatInput = 1): Node<'vec3'> {
    return color.add(vec3(1, 0.8, 0.6).mul(this.strength).mul(asFloat(amount)));
  }
}
```

- `Node<'float'>`, `Node<'vec3'>`, … carry the operators for that shader type. Bare `Node` has almost no methods.
- `UniformNode<'float', number>` has both the shader type and the `.value` type. `TextureNode`, `PassNode`,
  `ComputeNode`, `StorageBufferNode` are exported from `three/webgpu`.
- There is no `ShaderNodeObject<T>` wrapper type in these releases; nodes have their methods directly.
- `three/tsl` declarations re-export the whole node namespace, which is more than the runtime module exports. A name
  that typechecks can still be missing at runtime: `node scripts/tsl-exports.mjs` checks the built files.

## Known gaps (0.188.0 declarations)

| Symptom                                                               | Cause                                                          | Do                                                             |
| --------------------------------------------------------------------- | -------------------------------------------------------------- | -------------------------------------------------------------- |
| TS2488 on `Fn(([a, b]) => …)`                                         | Unannotated destructuring matches the builder overload         | Annotate: `([a, b]: [Node<'vec3'>, Node<'float'>])`            |
| Number rejected by `.level()`, `.bias()`, `Switch().Case()`           | Declared for nodes only                                        | `int(1)`, `float(1)`                                           |
| `renderer.backend.isWebGPUBackend` missing                            | Declared on the subclass only                                  | `renderer.backend as { isWebGPUBackend?: boolean }`            |
| `camera`, `object`, `renderer` possibly null in a uniform update hook | Declared nullable                                              | `camera?.position.y ?? 0`                                      |
| Struct member has no arithmetic methods                               | `.get('member')` returns bare `Node`                           | `.get('life') as Node<'float'>`                                |
| `instancedArray(count, structType)` rejected                          | Overload missing; works at runtime                             | `storage(attribute, structType)`                               |
| `storage(a, type, count)`: "Expected 2 arguments"                     | Count removed in 0.188                                         | Drop the count (keep it on ≤ 0.187)                            |
| `new THREE.QuadMesh()` needs an argument                              | Constructor declared with a required material since 0.187      | `new THREE.QuadMesh(material)`                                 |
| `updateBefore` override: `void` not assignable                        | Declared to return `boolean \| undefined`                      | Return `undefined`                                             |
| `passTexture(node, texture)` rejects a custom node                    | Declared for `PassNode`                                        | `node as unknown as THREE.PassNode`, with a comment            |
| `renderer.onError = (info) => info.message` fails                     | Declared `(message: string) => void`; runtime passes an object | Cast the handler; see [renderer-parity.md](renderer-parity.md) |
| `vec3(colorUniform)` rejected; a colour is not a `Node<'vec3'>`       | `'color'` is its own node type                                 | Pass it directly (`mix`, `mul` accept it) or use `.rgb`        |
| `denoise(node, depth, normal, camera)` rejected                       | Signature changed in 0.188                                     | `denoise(node, { depth, normal, camera })`                     |
| `GPUTimer`, `compileComputeAsync`, `DirectRenderPipeline` missing     | Added in 0.188, 0.186, 0.186                                   | Check the installed version                                    |

## Rules for casts

- Narrow, never widen: `as Node<'float'>` on a value whose shader type you know is fine; `as any` and
  `as unknown as Node` hide the next real error.
- One cast at the declaration gap, with a comment naming the gap. If the same cast appears three times, wrap it in a
  typed helper.
- Do not patch `@types/three` in the project to get a sample through. Earlier advice about slow or pathological
  typechecking of node chains no longer applies: the samples in this skill typecheck in about two seconds on each of
  the three releases.
- Treat a new type error after upgrading `three` as information. Look the name up in
  [versions.md](versions.md) before casting it away.
