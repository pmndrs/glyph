/** Texels of one shape's state: three rows of its placement, fill, stroke, line, dash, and its material's data. */
export const SHAPE_STATE_TEXELS = 8;

export const SHAPE_CAP_ROUND = 1;
export const SHAPE_CAP_SQUARE = 2;
export const SHAPE_JOIN_MITER = 4;
export const SHAPE_JOIN_ROUND = 8;
/** The stroke's width is in device pixels, whatever the shape's scale and distance. */
export const SHAPE_SCREEN_WIDTH = 16;
export const SHAPE_EVEN_ODD = 32;
export const SHAPE_HIDDEN = 64;
export const SHAPE_CASTS_SHADOW = 128;
/** The color's place holds the address of a gradient instead. The stroke's flag is the fill's doubled. */
export const SHAPE_FILL_GRADIENT = 256;
export const SHAPE_STROKE_GRADIENT = 512;
