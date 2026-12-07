import type { ShaderBit } from '@pixi/3d';

/**
 * Declares the pass level a bit is needed at: `'shape'` for a bit that places vertices, `'cutout'` for one whose alpha
 * decides which pixels exist. PixiJS 3D after 0.1.0 draws a pass that declares a level (outline and wireframe at
 * `'shape'`, shadow at `'cutout'`) with each material's bits at or under it, and counts a bit with no level as
 * `'color'`: an unmarked Glyph bit is left out there, and every glyph draws as the unplaced unit quad. 0.1.0 declares
 * no `level` and ignores the field.
 */
export function leveledBit(level: 'shape' | 'cutout', bit: ShaderBit): ShaderBit {
  const leveled: ShaderBit & { level: 'shape' | 'cutout' } = { ...bit, level };
  return leveled;
}
