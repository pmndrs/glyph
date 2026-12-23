/** High-level TypeGPU integration. Reusable shader functions live on @pmndrs/glyph/shaders/typegpu. */
export { defineTypeGpuConfig } from './typegpu/config.js';
export type {
  TypeGpuConfigOptions,
  TypeGpuDraw,
  TypeGpuPositionTransform,
  TypeGpuColorTransform,
  TypeGpuFontFormats,
  TypeGpuGlyphConfig,
  TypeGpuHandle,
  TypeGpuRoot,
} from './typegpu/config.js';
export type {
  TypeGpuFontSelection,
  TypeGpuRasterFormat,
  TypeGpuLayoutCallback,
  TypeGpuText,
  TypeGpuTextOptions,
  TypeGpuTextUpdate,
} from './typegpu/text.js';
export type { BorrowedGlyphLayout } from './layout.js';
// What a config override is written with: the types its device parts pass on, and the pieces of a program.
export type { TypeGpuBuffer, TypeGpuDrawRange, TypeGpuHost, TypeGpuTransform } from './typegpu/internal/host.js';
export type {
  BatchDrawBinding as TypeGpuDrawBinding,
  BatchLanes as TypeGpuDrawLanes,
  SceneFunctions as TypeGpuScene,
  TypeGpuResource,
} from './typegpu/internal/pipeline.js';
export {
  pipelineInPass as typeGpuPipelineInPass,
  requiredLane as typeGpuLane,
  shaderRoot as typeGpuShaderRoot,
  target as typeGpuColorTarget,
} from './typegpu/internal/pipeline.js';
export { createSceneGroup as createTypeGpuSceneGroup, textScene as typeGpuScene } from './typegpu/internal/scene.js';
export { createTypeGpuCodecProgram } from './typegpu/internal/codec.js';
