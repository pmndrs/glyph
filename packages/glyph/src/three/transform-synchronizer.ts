import * as THREE from 'three/webgpu';
import type { LayoutPoint } from '../layout.js';

import {
  foldUpdateRanges,
  invalidateStorageTexture,
  SHADOW_FLAGS_COMPONENT,
  storageTexture,
} from './internal/host-buffer.js';
import { setDrawShadowFlags } from './internal/shadow-flags.js';
import { visibleBelowRoot } from './internal/scene-tree.js';

export interface ThreeTransformState {
  readonly renderObject: THREE.Object3D;
  readonly activeTransformIndices: ReadonlySet<number>;
  readonly directDrawsByTransform: ReadonlyMap<number, readonly THREE.Mesh[]>;
  readonly transforms: ReadonlyMap<number, THREE.Object3D>;
  readonly transformAttribute: THREE.StorageInstancedBufferAttribute;
  readonly anchorOffset?: (object: THREE.Object3D) => LayoutPoint | undefined;
  readonly visibleObject?: (object: THREE.Object3D) => boolean;
  /** Three's shadow flags of the text behind a transform object; absent while the owner states none. */
  readonly shadowFlags?: ((object: THREE.Object3D) => number) | undefined;
}

/** Cheap scene-side synchronization that never enters the Glyph engine or command decoder. */
export class ThreeTransformSynchronizer {
  readonly #rootInverse = new THREE.Matrix4();
  readonly #relativeTransform = new THREE.Matrix4();
  readonly #anchorTranslation = new THREE.Matrix4();
  /** Whether the latest synchronization changed the shadow flags of a row that indexed draws read. */
  indexedShadowsChanged = false;

  sync(state: ThreeTransformState, transformIds: Iterable<number>, worldMatricesCurrent: boolean): number {
    const target = state.transformAttribute.array as Float32Array;
    const attribute = state.transformAttribute;
    const textureBacked = storageTexture(attribute) !== undefined;
    const shadowFlags = state.shadowFlags;
    this.indexedShadowsChanged = false;
    let rootPrepared = false;
    let changedTransforms = 0;
    let indexedChanged = 0;
    for (const transformId of transformIds) {
      const indexed = state.activeTransformIndices.has(transformId);
      const directDraws = state.directDrawsByTransform.get(transformId);
      if (!indexed && directDraws === undefined) continue;
      if (!rootPrepared) {
        if (!worldMatricesCurrent) state.renderObject.updateWorldMatrix(true, false, true);
        this.#rootInverse.copy(state.renderObject.matrixWorld).invert();
        rootPrepared = true;
      }
      const object = state.transforms.get(transformId);
      if (object === undefined)
        throw new Error(`Three command-buffer renderer has no retained transform ${transformId}`);
      if (!worldMatricesCurrent) object.updateWorldMatrix(true, false, true);
      if (object === state.renderObject) this.#relativeTransform.identity();
      else this.#relativeTransform.multiplyMatrices(this.#rootInverse, object.matrixWorld);
      const anchor = state.anchorOffset?.(object);
      if (anchor !== undefined && (anchor.x !== 0 || anchor.y !== 0)) {
        this.#relativeTransform.multiply(this.#anchorTranslation.makeTranslation(anchor.x, -anchor.y, 0));
      }
      const visible = state.visibleObject?.(object) ?? visibleBelowRoot(object, state.renderObject);
      let transformChanged = false;
      let shadowsChanged = false;
      const shadows = shadowFlags === undefined ? undefined : shadowFlags(object);
      if (indexed) {
        // The row's flags share its upload: a flag that changes under a still matrix writes the row as a move does.
        const offset = transformId * 16;
        const flags = shadows ?? 0;
        if (target[offset + SHADOW_FLAGS_COMPONENT] !== flags) {
          shadowsChanged = true;
          this.indexedShadowsChanged = true;
        }
        if (visible) {
          if (shadowsChanged || !matrixEquals(target, offset, this.#relativeTransform.elements)) {
            target.set(this.#relativeTransform.elements, offset);
            transformChanged = true;
          }
        } else if (shadowsChanged || !zeroMatrixEquals(target, offset)) {
          target.fill(0, offset, offset + 16);
          transformChanged = true;
        }
        if (transformChanged) {
          target[offset + SHADOW_FLAGS_COMPONENT] = flags;
          if (!textureBacked) attribute.addUpdateRange(offset, 16);
          indexedChanged += 1;
        }
      }
      if (directDraws !== undefined) {
        for (const draw of directDraws) {
          if (shadows !== undefined && setDrawShadowFlags(draw, shadows)) shadowsChanged = true;
          let drawChanged = false;
          if (draw.visible !== visible) {
            draw.visible = visible;
            drawChanged = true;
          }
          if (!draw.matrix.equals(this.#relativeTransform)) {
            draw.matrix.copy(this.#relativeTransform);
            draw.matrixWorldNeedsUpdate = true;
            drawChanged = true;
          }
          if (drawChanged) {
            draw.updateMatrixWorld(false);
            transformChanged = true;
          }
        }
      }
      if (transformChanged || shadowsChanged) changedTransforms += 1;
    }
    if (changedTransforms === 0) return 0;
    if (indexedChanged !== 0) {
      attribute.needsUpdate = true;
      // One synchronization records at most one range per row. More than that means the host is not uploading (the
      // draws are not rendered), so the pending ranges collapse to their envelope instead of growing every frame.
      if (!invalidateStorageTexture(attribute) && attribute.updateRanges.length > target.length / 16) {
        foldUpdateRanges(attribute);
      }
    }
    return changedTransforms;
  }
}

/** Whether a row holds `matrix`, apart from the component that holds its shadow flags. */
function matrixEquals(target: Float32Array, offset: number, matrix: readonly number[]): boolean {
  for (let index = 0; index < 16; index += 1) {
    if (index !== SHADOW_FLAGS_COMPONENT && target[offset + index] !== Math.fround(matrix[index]!)) return false;
  }
  return true;
}

/** Whether a row is the hidden encoding: zero apart from the component that holds its shadow flags. */
function zeroMatrixEquals(target: Float32Array, offset: number): boolean {
  for (let index = 0; index < 16; index += 1) {
    if (index !== SHADOW_FLAGS_COMPONENT && target[offset + index] !== 0) return false;
  }
  return true;
}
