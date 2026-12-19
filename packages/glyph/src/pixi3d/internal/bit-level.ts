import type { ShaderBit } from '@pixi/3d';

/**
 * Declares the pass level a bit is needed at: `'shape'` for a bit that places vertices, `'cutout'` for one whose alpha
 * decides which pixels exist. PixiJS 3D draws a pass that declares a level (outline and wireframe at `'shape'`, shadow
 * at `'cutout'`) with each material's bits at or under it, and counts a bit with no level as `'color'`: an unmarked
 * Glyph bit is left out there, and every glyph draws as the unplaced unit quad.
 */
export function leveledBit(level: 'shape' | 'cutout', bit: ShaderBit): ShaderBit {
  return { ...bit, level };
}
