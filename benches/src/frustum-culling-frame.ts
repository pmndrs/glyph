// The frame and pixel oracle shared by the frustum culling page's plain Three and R3F lanes.
import * as THREE from 'three/webgpu';

import type { ParityCase } from './frustum-culling-contract';

export const WIDTH = 256;
export const HEIGHT = 128;

/** Renders one scene state with culling on and off and keeps what each case reported. */
export class CullingProof {
  readonly cases: ParityCase[] = [];
  camera: THREE.Camera;
  #culling = true;
  #culledDraws = 0;
  readonly #restore: () => void;
  readonly #draw: () => void;

  /**
   * `draw` submits one frame into the renderer's current target; by default it renders the scene directly. A
   * framework lane passes its own frame loop so the frame takes the path an application's would.
   */
  constructor(
    readonly renderer: THREE.WebGPURenderer,
    readonly scene: THREE.Scene,
    readonly target: THREE.RenderTarget,
    camera: THREE.Camera,
    draw?: () => void,
  ) {
    this.camera = camera;
    this.#draw = draw ?? (() => this.renderer.render(this.scene, this.camera));
    // Off answers every frustum test "inside": exactly what the draws rendered before culling existed.
    const intersectsObject = THREE.Frustum.prototype.intersectsObject;
    const proof = this;
    THREE.Frustum.prototype.intersectsObject = function (object) {
      if (!proof.#culling) return true;
      const inside = intersectsObject.call(this, object);
      if (!inside) proof.#culledDraws += 1;
      return inside;
    };
    this.#restore = () => {
      THREE.Frustum.prototype.intersectsObject = intersectsObject;
    };
  }

  set culling(enabled: boolean) {
    this.#culling = enabled;
  }

  dispose(): void {
    this.#restore();
  }

  async frame(enabled: boolean, renderTarget = this.target) {
    this.#culling = enabled;
    this.#culledDraws = 0;
    this.renderer.setRenderTarget(renderTarget);
    // Info resets itself only inside Three's animation loop.
    this.renderer.info.reset();
    this.#draw();
    const calls = this.renderer.info.render.drawCalls;
    const culled = this.#culledDraws;
    const bytes = new Uint8Array(await this.renderer.readRenderTargetPixelsAsync(renderTarget, 0, 0, WIDTH, HEIGHT));
    return { calls, culled, bytes };
  }

  async parity(name: string, expect: 'visible' | 'empty' | 'any' = 'visible', reduction = false): Promise<void> {
    const unculled = await this.frame(false);
    const culled = await this.frame(true);
    const changed = countChanged(unculled.bytes, culled.bytes);
    const litChannels = countLit(culled.bytes);
    if (changed !== 0) throw new Error(`${name}: culling changed ${String(changed)} channels`);
    if (expect === 'visible' && litChannels === 0) throw new Error(`${name}: the on-screen control drew nothing`);
    if (expect === 'empty' && litChannels !== 0) throw new Error(`${name}: the off-screen control drew pixels`);
    if (reduction && culled.calls >= unculled.calls) {
      throw new Error(`${name}: culling removed no draw call (${String(culled.calls)} of ${String(unculled.calls)})`);
    }
    this.cases.push({
      name,
      litChannels,
      unculledCalls: unculled.calls,
      culledCalls: culled.calls,
      culledDraws: culled.culled,
    });
  }
}

export function createRenderTarget(): THREE.RenderTarget {
  const target = new THREE.RenderTarget(WIDTH, HEIGHT, { format: THREE.RGBAFormat, type: THREE.UnsignedByteType });
  target.texture.colorSpace = THREE.NoColorSpace;
  return target;
}

export function countChanged(left: Uint8Array, right: Uint8Array): number {
  let changed = 0;
  for (let index = 0; index < left.length; index += 1) changed += Number(left[index] !== right[index]);
  return changed;
}

export function countLit(bytes: Uint8Array): number {
  let lit = 0;
  for (let index = 0; index < bytes.length; index += 1) lit += Number(index % 4 !== 3 && bytes[index] !== 0);
  return lit;
}
