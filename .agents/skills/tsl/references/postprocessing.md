# Render pipeline and post-processing

Read this before adding a `pass()`, an MRT attachment, a shipped effect or a custom effect node. Checked against three
0.185.1, 0.187.0 and 0.188.0.

`RenderPipeline` is the class since 0.183; `PostProcessing` is its deprecated name and logs a warning.

## A pass with extra attachments

```ts
import * as THREE from 'three/webgpu';
import { mrt, normalView, output, pass, screenUV, vec4 } from 'three/tsl';

export async function createPipeline(renderer: THREE.WebGPURenderer, scene: THREE.Scene, camera: THREE.Camera) {
  const scenePass = pass(scene, camera);
  scenePass.setMRT(mrt({ output, normal: normalView })); // extra attachments of the same pass

  const color = scenePass.getTextureNode('output'); // linear, before tone mapping
  const normal = scenePass.getTextureNode('normal'); // zero where nothing was drawn
  const depth = scenePass.getTextureNode('depth'); // raw depth buffer values

  // Any node chain can be the output. `.sample(coordinates)` reads a pass texture elsewhere.
  const shifted = depth.sample(screenUV.add(0.01)).r;
  const outline = depth.r.sub(shifted).abs().mul(200).saturate();

  const pipeline = new THREE.RenderPipeline(renderer);
  pipeline.outputNode = vec4(color.rgb.mul(outline.oneMinus()), color.a);

  await scenePass.compileAsync(renderer); // after setMRT/getTextureNode, so formats match the real pass
  return { pipeline, scenePass, normal }; // `normal` feeds effects such as ao(depth, normal, camera)
}

// Per frame: pipeline.render()  (not renderer.render)
```

- `pass(scene, camera)` renders the scene into its own target. `getTextureNode(name)` returns one attachment;
  `'output'` and `'depth'` always exist, others come from `setMRT(mrt({...}))`.
- MRT attachments read zero where nothing was drawn. A material writes to an attachment through the node named in
  `mrt()` or its own `mrtNode`.
- `scenePass.setResolutionScale(0.5)` renders the pass at lower resolution (`setResolution` is the deprecated name).
- `pipeline.render()` replaces `renderer.render()`. `pipeline.dispose()` and `scenePass.dispose()` release targets.
- Pass textures are screen-aligned: sample them with `screenUV`, not a mesh `uv()`.

## Where tone mapping and colour conversion happen

By default the pipeline applies the renderer's tone mapping and output colour space after `outputNode`
(`outputColorTransform = true`). Measured with a `0x808080` background: 128 on screen with the transform, 55 (the
linear value) with `outputColorTransform = false` and no `renderOutput()`.

Effects that expect display-referred input (FXAA, SMAA, film grain, LUTs authored in sRGB) need the transform before
them:

```ts
import * as THREE from 'three/webgpu';
import { pass, renderOutput } from 'three/tsl';
import { fxaa } from 'three/addons/tsl/display/FXAANode.js';

// FXAA expects display-referred (tone mapped, sRGB) input, so the output transform has to run
// before it instead of at the very end.
export function createAntialiasedPipeline(renderer: THREE.WebGPURenderer, scene: THREE.Scene, camera: THREE.Camera) {
  const scenePass = pass(scene, camera);
  const pipeline = new THREE.RenderPipeline(renderer);
  pipeline.outputColorTransform = false; // the pipeline no longer tone maps or encodes
  pipeline.outputNode = fxaa(renderOutput(scenePass)); // renderOutput() does it at this point
  return pipeline;
}
```

Effects that work on scene-referred light (bloom, depth of field, ambient occlusion, motion blur) go before it.

## Shipped effects

They live in `three/addons/tsl/display/*.js` and are imported one by one. Their signatures change between releases
without deprecation shims, so open the installed file before calling one.

```ts
// three >= 0.188 (denoise takes an options object; before 0.188: denoise(node, depth, normal, camera))
import * as THREE from 'three/webgpu';
import { mrt, normalView, output, pass, vec4 } from 'three/tsl';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { denoise } from 'three/addons/tsl/display/DenoiseNode.js';

export function createAmbientOcclusion(
  renderer: THREE.WebGPURenderer,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
) {
  const scenePass = pass(scene, camera);
  scenePass.setMRT(mrt({ output, normal: normalView }));
  const color = scenePass.getTextureNode('output');
  const normal = scenePass.getTextureNode('normal');
  const depth = scenePass.getTextureNode('depth');

  const occlusion = ao(depth, normal, camera);
  occlusion.resolutionScale = 0.5;
  const filtered = denoise(occlusion.getTextureNode(), { depth, normal, camera });

  const pipeline = new THREE.RenderPipeline(renderer);
  pipeline.outputNode = vec4(color.rgb.mul(filtered.r), color.a); // the AO value is in the red channel
  return pipeline;
}
```

- 0.188 changed `denoise` to `denoise(node, { depth, normal, camera })` and added `temporalDenoise`. The positional
  form throws "Screen space needs depth and camera" on 0.188.
- `GTAONode.distanceExponent` and `distanceFallOff` have had no effect since 0.186.
- 0.188 changed the look of ambient occlusion (multi-bounce) and refactored `SSRNode`; compare screenshots when
  upgrading a scene that uses them.

## Depth

- The `'depth'` texture holds raw depth-buffer values. The WebGPU backend uses a 0..1 clip range, and
  `reversedDepthBuffer: true` reverses it; do not hand-write the linearisation.
- `getViewPosition(screenUV, depth, cameraProjectionMatrixInverse)` reconstructs a view-space position and handles
  the coordinate system and reversed depth. `perspectiveDepthToViewZ(depth, cameraNear, cameraFar)` and
  `viewZToOrthographicDepth` convert single values; 0.188 adds `depthToViewZ`.
- `scenePass.getLinearDepthNode()` and `getViewZNode()` give the common derived values.
- `logarithmicDepthBuffer` is ignored when `reversedDepthBuffer` is on.

## A custom effect

Most effects are a `Fn` over pass textures and need no class. Write a node class when the effect needs its own render
target or several internal passes.

```ts
// Extends Node on every release checked; TempNode, the older base class, is deprecated since 0.187.
import * as THREE from 'three/webgpu';
import { NodeUpdateType, convertToTexture, passTexture, uv, vec4 } from 'three/tsl';

const size = new THREE.Vector2();

// An effect that needs its own render target: it draws in updateBefore() and exposes the result as a texture.
export class InvertNode extends THREE.Node<'vec4'> {
  readonly target = new THREE.RenderTarget(1, 1, { depthBuffer: false });
  readonly material = new THREE.NodeMaterial();
  readonly quad = new THREE.QuadMesh(this.material);
  readonly input: THREE.TextureNode;
  readonly result: THREE.TextureNode;

  constructor(input: THREE.TextureNode) {
    super('vec4');
    this.input = input;
    this.updateBeforeType = NodeUpdateType.FRAME; // call updateBefore() once per frame
    // The declaration asks for a PassNode; at runtime any node with this lifecycle works.
    this.result = passTexture(this as unknown as THREE.PassNode, this.target.texture);
  }

  override updateBefore(frame: THREE.NodeFrame): undefined {
    const renderer = frame.renderer;
    if (renderer === null) return undefined;
    // Save the caller's target, MRT, clear and tone mapping state, and start from neutral state.
    const state = THREE.RendererUtils.resetRendererState(renderer, THREE.RendererUtils.saveRendererState(renderer));
    renderer.getDrawingBufferSize(size);
    this.target.setSize(size.x, size.y);
    renderer.setRenderTarget(this.target);
    this.quad.render(renderer);
    THREE.RendererUtils.restoreRendererState(renderer, state);
    return undefined;
  }

  override setup(): THREE.Node {
    const sampled = this.input.sample(uv());
    this.material.fragmentNode = vec4(sampled.rgb.oneMinus(), sampled.a);
    this.material.needsUpdate = true;
    return this.result;
  }

  override dispose(): void {
    super.dispose();
    this.target.dispose();
    this.material.dispose();
  }
}

export const invert = (node: THREE.Node) => new InvertNode(convertToTexture(node));
```

- `updateBefore()` runs before the node's consumer is rendered; it must leave the renderer as it found it.
  `RendererUtils.resetRendererState` saves the state and resets it; `restoreRendererState` puts it back.
- `convertToTexture(node)` returns the node if it already is a texture and otherwise renders it to one.
- Size internal targets from `renderer.getDrawingBufferSize()`, which includes the pixel ratio.
- Dispose targets and materials in `dispose()`.

## Preparing pipelines

`renderer.compileAsync(scene, camera)` creates pipelines for the current render target. The same scene rendered by a
pass uses other attachment formats and sample counts, so those pipelines are different objects. Measured on 0.188:
after `compileAsync(scene, camera)` alone, the first `pipeline.render()` created 2 pipelines synchronously; after
`scenePass.compileAsync(renderer)` as well it created 1. Call it after `setMRT()` and every
`getTextureNode()` the graph uses, so the pass has its final attachments.
