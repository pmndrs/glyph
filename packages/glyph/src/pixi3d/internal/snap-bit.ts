import type { BaseMaterial3D, ShaderBit } from '@pixi/3d';

import { snapGlsl, snapWgsl } from '../generated/shaders.js';
import { leveledBit } from './bit-level.js';

/** The material field the snap bits read the renderer's pixel ratio from. */
const PIXEL_RATIO_FIELD = 'glyphPixelRatio';

/**
 * Rounds the projected position onto whole physical pixels after PixiJS 3D's own transform: the rule Three's snapped
 * Bitmap quads follow, through the same generated `snapClipAxis`. A pixel-snapped text appends it to its Bitmap bits;
 * an unsnapped text never compiles it. PixiJS 3D 0.2 gives a material only the image's size in logical pixels
 * (`camera.uFrameSize`), so the physical grid is that size times the renderer's resolution, which the material holds as
 * `glyphPixelRatio` (see {@link setGlyphPixelRatio}), rounded to the whole pixel count of the viewport.
 */
export const glyphPixelSnapBit: ShaderBit = leveledBit('shape', {
  name: 'pmndrsGlyphPixelSnap',
  bindings: { material: { [PIXEL_RATIO_FIELD]: 'f32' } },
  gpu: {
    header: snapWgsl,
    vertex: {
      afterTransform: `
  let glyphSnapViewport = round(camera.uFrameSize * material.glyphPixelRatio);
  clipPosition = vec4<f32>(
    glyphSnapClipAxis(clipPosition.x, clipPosition.w, glyphSnapViewport.x),
    glyphSnapClipAxis(clipPosition.y, clipPosition.w, glyphSnapViewport.y),
    clipPosition.z,
    clipPosition.w
  );
`,
    },
  },
  gl: {
    header: snapGlsl,
    vertex: {
      afterTransform: `
  vec2 glyphSnapViewport = round(uFrameSize * material.glyphPixelRatio);
  gl_Position = vec4(
    glyphSnapClipAxis(gl_Position.x, gl_Position.w, glyphSnapViewport.x),
    glyphSnapClipAxis(gl_Position.y, gl_Position.w, glyphSnapViewport.y),
    gl_Position.z,
    gl_Position.w
  );
`,
    },
  },
});

/**
 * A pixel-snapped text's decoration corner: inline as a snapped glyph corner, block from its line's snapped baseline
 * plus the rectangle's offset and thickness each rounded (the generated `snapDecorationClipAxis`), so the decoration
 * keeps one whole-pixel distance from the text's snapped glyphs. `aGlyphDecorationSnap` holds the rectangle's top,
 * bottom and baseline in paragraph space (+Y down) and 1 for a bottom corner.
 */
export const glyphDecorationPixelSnapBit: ShaderBit = leveledBit('shape', {
  name: 'pmndrsGlyphDecorationPixelSnap',
  attributes: { aGlyphDecorationSnap: 'float32x4' },
  bindings: { material: { [PIXEL_RATIO_FIELD]: 'f32' } },
  gpu: {
    header: snapWgsl,
    vertex: {
      afterTransform: `
  let glyphSnapViewport = round(camera.uFrameSize * material.glyphPixelRatio);
  let glyphSnapProjection = camera.uViewProjectionMatrix * modelMatrix;
  let glyphSnapTop = glyphSnapProjection * vec4<f32>(position.x, -input.aGlyphDecorationSnap.x, 0.0, 1.0);
  let glyphSnapBottom = glyphSnapProjection * vec4<f32>(position.x, -input.aGlyphDecorationSnap.y, 0.0, 1.0);
  let glyphSnapBaseline = glyphSnapProjection * vec4<f32>(position.x, -input.aGlyphDecorationSnap.z, 0.0, 1.0);
  clipPosition = vec4<f32>(
    glyphSnapClipAxis(clipPosition.x, clipPosition.w, glyphSnapViewport.x),
    glyphSnapDecorationClipAxis(glyphSnapTop.yw, glyphSnapBottom.yw, glyphSnapBaseline.yw, input.aGlyphDecorationSnap.w, clipPosition.w, glyphSnapViewport.y),
    clipPosition.z,
    clipPosition.w
  );
`,
    },
  },
  gl: {
    header: snapGlsl,
    vertex: {
      afterTransform: `
  vec2 glyphSnapViewport = round(uFrameSize * material.glyphPixelRatio);
  mat4 glyphSnapProjection = uViewProjectionMatrix * modelMatrix;
  vec4 glyphSnapTop = glyphSnapProjection * vec4(position.x, -aGlyphDecorationSnap.x, 0.0, 1.0);
  vec4 glyphSnapBottom = glyphSnapProjection * vec4(position.x, -aGlyphDecorationSnap.y, 0.0, 1.0);
  vec4 glyphSnapBaseline = glyphSnapProjection * vec4(position.x, -aGlyphDecorationSnap.z, 0.0, 1.0);
  gl_Position = vec4(
    glyphSnapClipAxis(gl_Position.x, gl_Position.w, glyphSnapViewport.x),
    glyphSnapDecorationClipAxis(glyphSnapTop.yw, glyphSnapBottom.yw, glyphSnapBaseline.yw, aGlyphDecorationSnap.w, gl_Position.w, glyphSnapViewport.y),
    gl_Position.z,
    gl_Position.w
  );
`,
    },
  },
});

/** The renderer resolution snapped materials hold; 1 until a renderer with Glyph's PixiJS system first renders. */
let pixelRatio = 1;
/** Every live material whose bits read {@link PIXEL_RATIO_FIELD}. */
const ratioMaterials = new Set<BaseMaterial3D>();

/** Whether a material's bits snap, and so read the pixel ratio. */
function readsPixelRatio(material: BaseMaterial3D): boolean {
  return material.extraBits.some((bit) => bit.bindings?.material?.[PIXEL_RATIO_FIELD] !== undefined);
}

/** @internal A material the pool created: a snapped one starts at the current ratio and follows every change. */
export function trackGlyphPixelRatio(material: BaseMaterial3D): void {
  if (!readsPixelRatio(material)) return;
  material.data[PIXEL_RATIO_FIELD] = pixelRatio;
  ratioMaterials.add(material);
}

/** @internal A material the pool destroyed. */
export function untrackGlyphPixelRatio(material: BaseMaterial3D): void {
  ratioMaterials.delete(material);
}

/**
 * @internal The resolution of the renderer about to render, written before it uploads materials. Renderers of
 * different resolutions rewrite every snapped material each frame; one renderer writes only when it changes.
 */
export function setGlyphPixelRatio(resolution: number): void {
  if (resolution === pixelRatio || !(resolution > 0)) return;
  pixelRatio = resolution;
  for (const material of ratioMaterials) material.data[PIXEL_RATIO_FIELD] = resolution;
}
