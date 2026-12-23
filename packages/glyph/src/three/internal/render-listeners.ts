import type * as THREE from 'three/webgpu';

type AnyRenderer = Parameters<THREE.Scene['onBeforeRender']>[0];

/**
 * Run at the front of every render of a Scene that holds Glyph's draws, before the renderer collects what is visible.
 * A raster program that must know its renderer before it draws anything adds one.
 */
export type RenderListener = (renderer: AnyRenderer, scene: THREE.Object3D, camera: THREE.Camera) => void;
export const renderListeners: Set<RenderListener> = new Set();
