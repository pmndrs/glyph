import tgpu, { d, type TgpuBindGroup, type TgpuRoot } from 'typegpu';
import { TYPEGPU_PLACEMENT_SLOT_BUFFER_ID, TYPEGPU_TRANSFORM_INDEX_BUFFER_ID } from './codec.js';
import { requiredLane, sceneFunctions, type BatchLanes, type SceneFunctions, type SceneLayout } from './pipeline.js';

/** Session tables every batched program reads: placements, the per-instance transform index and the offsets. */
const scene = tgpu.bindGroupLayout({
  viewport: { uniform: d.vec2f },
  placementSlots: { storage: d.arrayOf(d.u32), access: 'readonly', visibility: ['vertex'] },
  placements: { storage: d.arrayOf(d.vec2f), access: 'readonly', visibility: ['vertex'] },
  transformIndices: { storage: d.arrayOf(d.u32), access: 'readonly', visibility: ['vertex'] },
  transforms: { storage: d.arrayOf(d.vec2f), access: 'readonly', visibility: ['vertex'] },
});
/** The bind group behind `textScene`, for a pipeline that draws from `lanes`. */
export function createSceneGroup(root: TgpuRoot, lanes: BatchLanes): TgpuBindGroup {
  return root.createBindGroup(scene, {
    viewport: lanes.viewport,
    placementSlots: requiredLane(lanes, TYPEGPU_PLACEMENT_SLOT_BUFFER_ID),
    placements: lanes.placementTable,
    transformIndices: requiredLane(lanes, TYPEGPU_TRANSFORM_INDEX_BUFFER_ID),
    transforms: lanes.transformTable,
  });
}
/** Where an instance is drawn, read by the vertex stage of a program that binds `createSceneGroup`. */
export const textScene: SceneFunctions = sceneFunctions(scene as unknown as SceneLayout);
