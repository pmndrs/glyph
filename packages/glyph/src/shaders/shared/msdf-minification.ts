/** The constants of the small-text MSDF filter that its TSL and TypeGPU forms both state. */

/** The rotated grid's two offsets along the screen axes, in screen pixels. */
export const MSDF_GRID_NEAR = 0.125;
export const MSDF_GRID_FAR = 0.375;
/** How much wider the grid spreads on an atlas without mipmaps, to steady text that mips would have filtered. */
export const MSDF_BASE_LEVEL_SPREAD = 1.5;
