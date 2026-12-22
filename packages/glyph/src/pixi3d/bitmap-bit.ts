import type { ShaderBit } from '@pixi/3d';

import { bitmapGlsl, bitmapWgsl } from './generated/shaders.js';

/** Pixi-owned attributes and texture access around Glyph's generated TypeGPU Bitmap math.
 *
 * It places vertices, so it is needed at `level: 'shape'`: a pass that declares a level (outline and wireframe at
 * `'shape'`, shadow at `'cutout'`) draws only the bits at or under it, and a bit with no level counts as `'color'`, which
 * would leave every glyph as the unplaced unit quad there.
 */
export const glyphBitmapBit: ShaderBit = {
  level: 'shape',
  name: 'pmndrsGlyphBitmapTypeGpu',
  attributes: {
    aGlyphOrigin: 'float32x2',
    aGlyphSize: 'float32x2',
    aGlyphUvOrigin: 'float32x2',
    aGlyphUvSize: 'float32x2',
    aGlyphColor: 'float32x4',
    // x: the atlas page, a layer of the array texture.
    aGlyphLayer: 'float32x2',
  },
  interStage: {
    vGlyphColor: 'vec4<f32>',
    vGlyphLayer: 'f32',
  },
  textures: [{ name: 'glyphBitmapAtlas', type: 'texture_2d_array<f32>' }],
  gpu: {
    header: bitmapWgsl,
    vertex: {
      beforeTransform: `
  position = vec4<f32>(glyphBitmapQuadPosition(input.aGlyphOrigin, input.aGlyphSize, input.aPosition.xy), 1.0);
`,
      end: `
  uv = glyphBitmapAtlasUv(input.aGlyphUvOrigin, input.aGlyphUvSize, input.aUV);
  output.vGlyphColor = input.aGlyphColor;
  output.vGlyphLayer = input.aGlyphLayer.x;
`,
    },
    fragment: {
      material: `
  let glyphPaint = glyphBitmapPaintCoverageOpacity(sampleGlyphBitmapAtlas(input.vUV, i32(round(input.vGlyphLayer))).r, input.vGlyphColor);
  albedo = input.vGlyphColor.rgb;
  alpha = glyphPaint.y;
`,
    },
  },
  gl: {
    header: bitmapGlsl,
    vertex: {
      beforeTransform: `
  position = vec4(glyphBitmapQuadPosition(aGlyphOrigin, aGlyphSize, aPosition.xy), 1.0);
`,
      end: `
  uv = glyphBitmapAtlasUv(aGlyphUvOrigin, aGlyphUvSize, aUV);
  vGlyphColor = aGlyphColor;
  vGlyphLayer = aGlyphLayer.x;
`,
    },
    fragment: {
      material: `
  vec2 glyphPaint = glyphBitmapPaintCoverageOpacity(sampleGlyphBitmapAtlas(vUV, int(round(vGlyphLayer))).r, vGlyphColor);
  albedo = vGlyphColor.rgb;
  alpha = glyphPaint.y;
`,
    },
  },
};
