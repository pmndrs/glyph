import type { GlyphOwned } from '../config/glyph.js';
import { DeviceRoot, type DeviceRootOptions } from './device-root.js';
import { PlanChanges } from './plan-changes.js';
import type { PlanAcceptance, PlanTarget } from './render-planner.js';

/** Hands one root's publications to its device parts. */
export interface DevicePlanTarget<Transform> extends PlanTarget {
  /** Places the named transforms again, or all of them. */
  syncTransforms(transforms?: Iterable<Transform>): void;
}

export function createDevicePlanTarget<
  Boundary,
  Resource extends GlyphOwned,
  Buffer extends GlyphOwned,
  Draw extends GlyphOwned,
  Material,
  Transform,
>(options: DeviceRootOptions<Boundary, Resource, Buffer, Draw, Material, Transform>): DevicePlanTarget<Transform> {
  const root = new DeviceRoot(options);
  const changes = new PlanChanges();
  let disposed = false;
  return {
    delivery: 'borrowed',
    accept(candidate, signal): PlanAcceptance {
      if (signal.aborted) return { accepted: false, error: signal.reason };
      if (disposed) return { accepted: false, error: new Error('Glyph plan target has been disposed') };
      try {
        root.apply(changes.read(candidate));
        return { accepted: true };
      } catch (error) {
        // The root is empty now, and the planner sends a full publication after a refused one.
        changes.reset();
        return { accepted: false, error };
      }
    },
    syncTransforms: (transforms) => root.syncTransforms(transforms),
    dispose(): void {
      if (disposed) return;
      disposed = true;
      root.dispose();
    },
  };
}
