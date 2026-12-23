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
  TypeGpuColorFontSelection,
  TypeGpuFontSelection,
  TypeGpuLayoutCallback,
  TypeGpuText,
  TypeGpuTextOptions,
  TypeGpuTextUpdate,
} from './typegpu/text.js';
export type { BorrowedGlyphLayout } from './layout.js';
