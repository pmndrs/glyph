import type * as THREE from 'three/webgpu';

/** The text casts into shadow maps. */
export const CAST_SHADOW = 1;
/** The text is lit through shadow maps, when its material is lit at all; a draw receives when any of its texts does. */
const RECEIVE_SHADOW = 2;
/** Both flags: the most a draw can state. */
export const ALL_SHADOW_FLAGS = 3;

/** Three's `castShadow` and `receiveShadow` of one scene object, as flags. */
export function objectShadowFlags(object: THREE.Object3D): number {
  return (object.castShadow ? CAST_SHADOW : 0) | (object.receiveShadow ? RECEIVE_SHADOW : 0);
}

/** Writes flags onto the mesh Three submits; answers whether either changed. */
export function setDrawShadowFlags(draw: THREE.Object3D, flags: number): boolean {
  const castShadow = (flags & CAST_SHADOW) !== 0;
  const receiveShadow = (flags & RECEIVE_SHADOW) !== 0;
  if (draw.castShadow === castShadow && draw.receiveShadow === receiveShadow) return false;
  draw.castShadow = castShadow;
  draw.receiveShadow = receiveShadow;
  return true;
}
