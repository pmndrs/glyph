# Changes by release

Read this when a name is missing, a sample from elsewhere does not run, or the installed three is not 0.188. Sources:
export lists of the built files of 0.185.1, 0.186.1, 0.187.0 and 0.188.0, deprecation messages in their source, and
the three.js migration guide (<https://github.com/mrdoob/three.js/wiki/Migration-Guide>).

The migration guide states that deprecation warnings last for ten releases and recommends upgrading old projects in
steps of ten. Add-ons under `examples/jsm` often change without a warning period.

## Find out where you are

```sh
node scripts/three-versions.mjs <projectDir>
node scripts/tsl-exports.mjs --dir <projectDir> <name> [...]
```

For a release newer than 0.188: read the migration guide section for each release in between, then confirm with
`tsl-exports.mjs` and the installed source. Do not assume this file is complete beyond 0.188.
`node scripts/check-samples.mjs --dir <dir with three, @types/three and typescript>` typechecks every sample in this
skill against that release and reports the ones that no longer compile.

## 0.188

| Change                                                                               | Replace with                                                                                                        |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `storage(value, type, count)`: count argument removed                                | `storage(value, type)`                                                                                              |
| `denoise(node, depth, normal, camera)` (add-on) throws                               | `denoise(node, { depth, normal, camera })`; `temporalDenoise` added                                                 |
| `renderer.compute(node, dispatchSize)` throws for a node made with `.compute(count)` | `.computeKernel(workgroupSize)` and pass the dispatch size                                                          |
| `renderer.resolveTimestampsAsync()`, `trackTimestamp`                                | `new THREE.GPUTimer(renderer)`, `begin()`, `await end()`                                                            |
| `TextureNode.setUpdateMatrix()` deprecated                                           | `textureMatrix(texture)`                                                                                            |
| `builtinGIContext` removed                                                           | `builtinIndirectDiffuseContext`                                                                                     |
| Added                                                                                | `storageStruct`, `atomicExchange`, `depthToViewZ`, `getScreenPositionAndDepth`, `isDepthInFront`                    |
| `SSRNode` refactored                                                                 | Integrate through `builtinIndirectSpecularContext()`; read the add-on                                               |
| `LightProbe` deprecated, no longer lights                                            | `scene.environment` or a light probe grid                                                                           |
| Look changes                                                                         | Multi-bounce ambient occlusion (weaker on bright and metallic surfaces); ambient and hemisphere lights add specular |

## 0.187

| Change                                                                                      | Replace with                                                                      |
| ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `TempNode` deprecated (constructor warns)                                                   | Extend `Node`                                                                     |
| `transformedNormalView`, `transformedNormalWorld`, `transformedClearcoatNormalView` removed | `normalView`, `normalWorld`, `clearcoatNormalView`                                |
| Struct storage is always an array                                                           | `buffer.element(0).get('member')` even for one element                            |
| Math operands and parameters are coerced to the broader common type                         | Check results where an `int` meets a `float`                                      |
| `renderer.library.addLight(NodeClass, LightClass)`                                          | `LightClass.registerNode(NodeClass)`                                              |
| `pixelationPass()` `pixelSize` is a number                                                  | Do not pass a node                                                                |
| Added                                                                                       | `isBackgroundDepth`, `projectionDepth`, `renderer.drawingPipeline` (experimental) |

## 0.186

| Change                                                                                               | Replace with                                                                                                      |
| ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `viewportResolution` removed                                                                         | `screenSize`                                                                                                      |
| `rangeFog`, `densityFog` removed                                                                     | `fog(color, rangeFogFactor(near, far))`, `densityFogFactor(density)`                                              |
| `append()` / `.append()` removed                                                                     | `Stack()` / `.toStack()`                                                                                          |
| `blur`, `screen` (blend), `textureCubeUV`, `PCFSoftShadowFilter` no longer exported from `three/tsl` | Search the installed exports for the current name                                                                 |
| `GTAONode.distanceExponent`, `distanceFallOff` have no effect                                        | Remove; tune `radius`, `thickness`, `scale`                                                                       |
| `PCFSoftShadowMap` removed for `WebGPURenderer`                                                      | `PCFShadowMap` (now soft)                                                                                         |
| `Source` renamed                                                                                     | `TextureSource`                                                                                                   |
| Added                                                                                                | `renderer.compileComputeAsync()`, `DirectRenderPipeline`, `isolate`, `instanceColor`, `getScreenPositionFromClip` |

## 0.185

| Change                                                           | Replace with                                                    |
| ---------------------------------------------------------------- | --------------------------------------------------------------- |
| Premultiplied alpha handling changed in `WebGPURenderer`         | Opaque background or clear colour unless blending with the page |
| `directionToColor`, `colorToDirection` renamed                   | `packNormalToRGB`, `unpackRGBToNormal`                          |
| `directionToFaceDirection` renamed                               | `negateOnBackSide`                                              |
| `Line2NodeMaterial.lineColorNode` deprecated                     | `colorNode`                                                     |
| `positionLocal` inside `positionNode` no longer carries skinning | `positionGeometry` for untransformed vertices                   |
| `GTAONode` output darker and wider                               | Lower `radius` and `scale`                                      |
| `AnamorphicNode`, `TiledLighting` removed                        | `BloomNode`, `ClusteredLighting`                                |

## Earlier renames still seen in samples

| Old                                                                     | Current                                                 | Since                   |
| ----------------------------------------------------------------------- | ------------------------------------------------------- | ----------------------- |
| `PostProcessing`                                                        | `RenderPipeline`                                        | 0.183                   |
| `renderer.renderAsync()`, `computeAsync()`, other `*Async` render calls | `await renderer.init()` once, then the synchronous call | 0.181                   |
| `PI2`                                                                   | `TWO_PI`                                                | 0.181                   |
| `cache()`                                                               | `isolate()`                                             | 0.181                   |
| `PassNode.setResolution()`                                              | `setResolutionScale()`                                  | 0.181                   |
| `.label()`                                                              | `.setName()`                                            | 0.179                   |
| `tslFn`                                                                 | `Fn`                                                    | not exported in 0.185+  |
| `equals`                                                                | `equal`                                                 | never existed in 0.185+ |
| `atan2`                                                                 | `atan(y, x)`                                            | not exported in 0.185+  |

## Announced for the next release

The migration guide states that the progress callback of `compileAsync` moves into an options object. Check the guide
before upgrading past 0.188.
