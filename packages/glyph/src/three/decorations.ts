import type { LayoutPoint } from '../layout.js';
import * as THREE from 'three/webgpu';

import type { GlyphCopy } from '../config/legacy-glyph.js';
import { ThreeCommandBufferRenderer, type ThreeRendererHost } from './command-buffer-renderer.js';
import type { ThreePublicationBoundary } from './internal/publication-boundary.js';
import type { ThreeRendererResources } from './internal/renderer-resources.js';
import { copyCurrentLocalTransform } from './detached-object.js';

interface DetachedTextSource extends THREE.Object3D {
  readonly pixelSnapping: boolean;
}

/** @internal Constructed only by `Text.split()`. */
interface DecorationsOptions {
  readonly source: DetachedTextSource;
  readonly anchorOffset: LayoutPoint;
  readonly copy: (renderer: ThreeCommandBufferRenderer, boundary: ThreePublicationBoundary) => GlyphCopy<void>;
  readonly resources: ThreeRendererResources;
  readonly renderOrderBase: number;
  /** Three's `castShadow` and `receiveShadow` of the split Text, as shadow flags. */
  readonly shadows: number;
}

const decorationsConstructorToken: unique symbol = Symbol('pmndrs.glyph.Decorations');
let constructDecorations: ((options: DecorationsOptions) => Decorations) | undefined;
let decorationsHaveDraws: ((decorations: Decorations) => boolean) | undefined;
let inspectDecorationDraws:
  | ((decorations: Decorations) => Readonly<{ under: readonly THREE.Mesh[]; over: readonly THREE.Mesh[] }>)
  | undefined;

/** @internal Constructs the detached branch while keeping the public class receive-only. */
export function createDecorations(options: DecorationsOptions): Decorations | undefined {
  if (constructDecorations === undefined || decorationsHaveDraws === undefined) {
    throw new Error('Decorations constructor is unavailable');
  }
  const decorations = constructDecorations(options);
  if (decorationsHaveDraws(decorations)) return decorations;
  decorations.dispose();
  return undefined;
}

/** @internal Returns detached decoration draws partitioned by CSS paint pass. */
export function decorationDraws(
  decorations: Decorations,
): Readonly<{ under: readonly THREE.Mesh[]; over: readonly THREE.Mesh[] }> {
  if (inspectDecorationDraws === undefined) throw new Error('Decorations draw-order coordinator is unavailable');
  return inspectDecorationDraws(decorations);
}

/** An independently rendered copy of one prepared paragraph's decorations. */
export class Decorations extends THREE.Object3D {
  readonly #target: ThreeCommandBufferRenderer;
  readonly #copy: GlyphCopy<void>;
  #disposed = false;

  static {
    constructDecorations = (options) => new Decorations(decorationsConstructorToken, options);
    decorationsHaveDraws = (decorations) => decorations.#target.draws.length !== 0;
    inspectDecorationDraws = (decorations) => {
      const under: THREE.Mesh[] = [];
      const over: THREE.Mesh[] = [];
      for (const draw of decorations.#target.draws) {
        const depthKey = draw.userData.pmndrsGlyphDepthKey;
        if (depthKey === 0) under.push(draw);
        else if (depthKey === 2) over.push(draw);
        else throw new Error(`detached decoration draw has unsupported depth key ${String(depthKey)}`);
      }
      return Object.freeze({ under: Object.freeze(under), over: Object.freeze(over) });
    };
  }

  private constructor(token: typeof decorationsConstructorToken, options: DecorationsOptions) {
    super();
    if (token !== decorationsConstructorToken) {
      throw new TypeError('Decorations objects are created by Text.split()');
    }
    let target: ThreeCommandBufferRenderer | undefined;
    let copy: GlyphCopy<void> | undefined;
    try {
      copyCurrentLocalTransform(options.source, this);
      const anchor = options.anchorOffset;

      const owner: ThreeRendererHost = {
        renderObject: this,
        pixelSnapping: options.source.pixelSnapping,
        renderOrderBase: options.renderOrderBase,
        objectForTransform: () => this,
        ...(anchor.x === 0 && anchor.y === 0 ? {} : { anchorOffset: () => anchor }),
        ...(options.shadows === 0 ? {} : { shadowFlags: () => options.shadows }),
      };
      target = new ThreeCommandBufferRenderer(options.resources, owner);
      this.#target = target;
      copy = options.copy(target, {
        renderObject: this,
        root: Object.freeze({ name: undefined, scene: undefined, renderObject: this }),
        material: options.resources.material,
        objectForTransform: () => this,
      });
      this.#copy = copy;
      this.matrixWorldNeedsUpdate = true;
    } catch (error) {
      copy?.dispose();
      if (copy === undefined) target?.dispose();
      throw error;
    }
  }

  /** Mutable material instances owned by this detached branch. */
  get materials(): readonly THREE.NodeMaterial[] {
    this.#assertActive();
    return this.#target.materials;
  }

  /** Releases what the decorations draw with. The object stays where it is in the scene, no longer drawn. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    let failure: unknown;
    try {
      this.#copy.dispose();
    } catch (error) {
      failure = error;
    }
    if (failure !== undefined) throw failure;
  }

  #assertActive(): void {
    if (this.#disposed) throw new Error('decorations have been disposed');
  }
}
