# Compute and storage

Read this before writing a compute node, sharing a buffer between compute and render, reading GPU data back, or
promising that compute works on the WebGL 2 fallback. Checked against three 0.185.1, 0.187.0 and 0.188.0.

## A compute pass

```ts
import * as THREE from 'three/webgpu';
import { Fn, instanceIndex, instancedArray } from 'three/tsl';

export async function doubleOnGpu(renderer: THREE.WebGPURenderer, input: Float32Array): Promise<Float32Array> {
  await renderer.init(); // compute() before init only warns and defers

  // One storage buffer of floats; `values.value` is the StorageInstancedBufferAttribute behind it.
  const values = instancedArray(input.slice(), 'float');

  const double = Fn(() => {
    const element = values.element(instanceIndex);
    element.assign(element.mul(2));
  })().compute(input.length); // one invocation per element; chain .setName('double') to label it

  renderer.compute(double); // queued in call order with renders and other computes
  const bytes = await renderer.getArrayBufferAsync(values.value); // resolves after the queued work ran
  double.dispose();
  return new Float32Array(bytes);
}
```

- `instancedArray(countOrArray, type)` creates a per-instance storage buffer, `attributeArray(…)` a per-vertex one.
  `storage(attribute, type)` wraps an attribute you created.
- `renderer.compute(node)` is synchronous and ordered with renders. `computeAsync()` still exists but, like the other
  `*Async` render methods, is deprecated since 0.181: `await renderer.init()` once, then call the synchronous method.
- `getArrayBufferAsync(attribute)` waits for work queued before it. Measured: three queued computes followed by one
  readback returned the value after all three.
- For repeated readback pass a `THREE.ReadbackBuffer` as the second argument: the promise then resolves to that
  object, the data is in its `buffer`, and `release()` hands the mapping back before the next read.

## Compute feeding a draw

```ts
import * as THREE from 'three/webgpu';
import { Fn, deltaTime, instanceIndex, instancedArray, positionLocal, vec3 } from 'three/tsl';

export function createParticles(count: number) {
  const positions = instancedArray(count, 'vec3'); // owned once, shared by compute and render
  const velocities = instancedArray(count, 'vec3');

  const update = Fn(() => {
    const position = positions.element(instanceIndex);
    const velocity = velocities.element(instanceIndex);
    velocity.addAssign(vec3(0, -9.8, 0).mul(deltaTime));
    position.addAssign(velocity.mul(deltaTime));
  })().compute(count);

  const material = new THREE.MeshBasicNodeMaterial();
  // toAttribute() binds the same buffer as a per-instance vertex attribute.
  material.positionNode = positionLocal.add(positions.toAttribute());

  const mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.05, 0.05), material, count);
  mesh.frustumCulled = false; // bounds do not follow GPU-written positions

  return { mesh, update, positions, velocities };
}

// Per frame: renderer.compute(update); renderer.render(scene, camera);
```

`positions.element(instanceIndex)` in the material works as well as `toAttribute()`; the second binds the buffer as a
vertex attribute and also works on WebGL 2. Do not create a second CPU copy of data the GPU owns.

## The WebGL 2 fallback

On the fallback, compute is transform feedback: a vertex shader that runs once per element and writes that element.
Measured on 0.188 with `forceWebGL: true`:

| In the compute function                                   | WebGPU backend | WebGL 2 fallback                                                            |
| --------------------------------------------------------- | -------------- | --------------------------------------------------------------------------- |
| Write `buffer.element(instanceIndex)`                     | works          | works                                                                       |
| Write another index (scatter)                             | works          | ignored; the buffer keeps its old values                                    |
| Read another index                                        | works          | returns the invocation's own element, unless the buffer has `.setPBO(true)` |
| Struct storage                                            | works          | GLSL compile error                                                          |
| Array dispatch size (`renderer.compute(node, [x, y, z])`) | works          | unsupported (warning)                                                       |

```ts
import * as THREE from 'three/webgpu';
import { Fn, instanceIndex, instancedArray } from 'three/tsl';

// Works on the WebGPU backend and on the WebGL 2 fallback (transform feedback).
export function createNeighbourAverage(source: Float32Array) {
  const count = source.length;
  // setPBO(true): on WebGL 2 the buffer is also exposed as a texture so any index can be read.
  // Without it, WebGL 2 reads the invocation's own element whatever index is asked for.
  const input = instancedArray(source, 'float').setPBO(true);
  const output = instancedArray(count, 'float');

  const average = Fn(() => {
    const next = instanceIndex.add(1).mod(count);
    // Each invocation writes only its own element: that is all WebGL 2 can do.
    output.element(instanceIndex).assign(input.element(instanceIndex).add(input.element(next)).mul(0.5));
  })().compute(count);

  return { average, output };
}

export async function readFloats(renderer: THREE.WebGPURenderer, attribute: THREE.BufferAttribute) {
  return new Float32Array(await renderer.getArrayBufferAsync(attribute));
}
```

Atomics and workgroup memory are WGSL features and were not tried on the fallback. If a compute design needs scatter
writes or shared workgroup memory, assume the fallback cannot run it. Say so and choose:
require WebGPU, or write a second gather-only version.

## Struct elements

```ts
// three >= 0.188. Up to 0.187 storage() takes the element count as a third argument.
import * as THREE from 'three/webgpu';
import type { Node } from 'three/webgpu';
import { Fn, deltaTime, instanceIndex, storage, struct } from 'three/tsl';

export const Particle = struct({ position: 'vec3', life: 'float' });

export function createAging(count: number) {
  // WGSL layout: vec3 aligns to 16 bytes and the float fills its padding, so 4 floats per element.
  const attribute = new THREE.StorageBufferAttribute(count, 4);
  const particles = storage(attribute, Particle);

  const age = Fn(() => {
    // Since 0.187 a struct buffer is always indexed, even when it holds one element.
    // Members are declared as plain Node, so state the member type once here.
    const life = particles.element(instanceIndex).get('life') as Node<'float'>;
    life.subAssign(deltaTime);
  })().compute(count);

  return { attribute, particles, age };
}
```

Up to 0.187 `storage(attribute, type, count)` takes the count as a third argument; 0.188 reads it from the attribute
and its declaration rejects three arguments. The layout follows WGSL alignment rules (`vec3` aligns to 16 bytes):
compute the stride from the struct, not from the sum of member sizes. `instancedArray(count, structType)` works at
runtime but is not typed.

## Dispatch size and workgroups

- `fn().compute(count)` picks a workgroup size and guards the tail (`if (instanceIndex >= count) return`).
- `fn().computeKernel([x, y, z])` sets the workgroup size and leaves the dispatch count to the call:
  `renderer.compute(node, [groupsX, groupsY, groupsZ])`.
- In 0.188 passing a dispatch size for a node created with `compute(count)` throws. It was accepted in 0.185.
- Indirect dispatch (`IndirectStorageBufferAttribute` as the dispatch size) was not run for this skill; read
  `compute()` in `src/renderers/common/Renderer.js` of the installed release before using it.

## Preparing compute pipelines (0.186+)

```ts
// three >= 0.186
import * as THREE from 'three/webgpu';

export async function warmUp(
  renderer: THREE.WebGPURenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  computeNodes: THREE.ComputeNode[],
) {
  await renderer.compileComputeAsync(computeNodes);
  await renderer.compileAsync(scene, camera);
}
```

Before 0.186 the pipeline is created at the first `renderer.compute(node)`.

## Timing (0.188+)

```ts
// three >= 0.188
import * as THREE from 'three/webgpu';

export async function measureCompute(renderer: THREE.WebGPURenderer, node: THREE.ComputeNode): Promise<number | null> {
  const timer = new THREE.GPUTimer(renderer); // renderer must be initialized
  timer.begin();
  renderer.compute(node);
  const result = await timer.end(); // null when the backend has no timestamp queries
  return result === null ? null : result.delta; // milliseconds
}
```

Before 0.188: construct the renderer with `trackTimestamp: true` and call
`renderer.resolveTimestampsAsync(THREE.TimestampQuery.COMPUTE)`. Both report GPU time for the pass, not the latency of
a readback. Timestamp queries need the `timestamp-query` feature; a software adapter's numbers say nothing about a
hardware GPU.

## Ownership

- One owner per storage attribute. Share the node, not a copy of the array.
- `computeNode.dispose()` releases the node's pipeline and bindings.
- A buffer written by compute has no CPU-side bounds: set `frustumCulled = false` or maintain a bounding volume.
- Race rules are WebGPU's: two invocations writing the same element in one dispatch is undefined order. Use atomics
  (`atomicAdd`, `atomicStore`, … on a buffer created with `.toAtomic()`) or a gather design.
