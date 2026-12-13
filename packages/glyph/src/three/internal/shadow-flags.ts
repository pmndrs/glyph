import type * as THREE from 'three/webgpu';

/** The draws of a material binding cast into shadow maps. */
export const CAST_SHADOW = 1;
/** The draws of a material binding are lit through shadow maps, when their material is lit at all. */
export const RECEIVE_SHADOW = 2;

const bindingShadows = new WeakMap<object, number>();

/** Three's `castShadow` and `receiveShadow` of one scene object, as flags. */
export function objectShadowFlags(object: THREE.Object3D): number {
  return (object.castShadow ? CAST_SHADOW : 0) | (object.receiveShadow ? RECEIVE_SHADOW : 0);
}

/**
 * Associate one renderer material binding with the shadow flags its Text resolved. Three reads both flags from the
 * mesh it submits, so they belong to the binding that decides which draw a text joins, beside its batch scope.
 */
export function setThreeShadowFlags(binding: object, flags: number): void {
  if (flags !== 0) bindingShadows.set(binding, flags);
}

/** Preserve the shadow flags while resolving an application material against one Three root. */
export function inheritThreeShadowFlags(source: object, target: object): void {
  setThreeShadowFlags(target, threeShadowFlags(source));
}

/** The shadow flags every draw of one material binding carries; none for a binding that states none. */
export function threeShadowFlags(binding: object | undefined): number {
  return binding === undefined ? 0 : (bindingShadows.get(binding) ?? 0);
}
