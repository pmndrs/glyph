import type { ShaderBit } from '@pixi/3d';

import { msdfFragmentGlsl, msdfGlsl, msdfMinifiedGlsl, msdfMinifiedWgsl, msdfWgsl } from './generated/shaders.js';

/** Pixi-owned attributes, constants, and texture access around Glyph's generated TypeGPU MTSDF math.
 *
 * It places vertices, so it is needed at `level: 'shape'`: a pass that declares a level (outline and wireframe at
 * `'shape'`, shadow at `'cutout'`) draws only the bits at or under it, and a bit with no level counts as `'color'`, which
 * would leave every glyph as the unplaced unit quad there.
 */
function msdfBit(minified: boolean): ShaderBit {
  const render = minified ? 'glyphMsdfRenderMinified' : 'glyphMsdfRender';
  return {
    level: 'shape',
    name: minified ? 'pmndrsGlyphMsdfMinifiedTypeGpu' : 'pmndrsGlyphMsdfTypeGpu',
    attributes: {
      aGlyphRect: 'float32x4',
      aGlyphUvRect: 'float32x4',
      aGlyphUvBounds: 'float32x4',
      aGlyphColor: 'float32x4',
      aGlyphEffectColor: 'uint32x2',
      aGlyphPage: 'float32x4',
    },
    interStage: {
      vGlyphShadowUv: 'vec2<f32>',
      vGlyphUvBounds: 'vec4<f32>',
      vGlyphFillColor: 'vec4<f32>',
      vGlyphOutlineColor: 'vec4<f32>',
      vGlyphShadowColor: 'vec4<f32>',
      vGlyphOutlineWidth: 'f32',
      vGlyphLayer: 'f32',
    },
    bindings: {
      material: {
        uGlyphAtlasSize: 'vec2<f32>',
        uGlyphPixelRange: 'f32',
        uGlyphEffectScale: 'vec3<f32>',
      },
    },
    textures: [{ name: 'glyphMsdfAtlas', type: 'texture_2d_array<f32>' }],
    gpu: {
      header: minified ? msdfWgsl + msdfMinifiedWgsl : msdfWgsl,
      vertex: {
        beforeTransform: `
  position = vec4<f32>(glyphMsdfPosition(input.aGlyphRect.xy, input.aGlyphRect.zw, input.aPosition), 1.0);
`,
        end: `
  uv = glyphMsdfAtlasCoordinate(input.aGlyphUvRect.xy, input.aGlyphUvRect.zw, input.aUV);
  output.vGlyphShadowUv = uv - input.aGlyphPage.xy * material.uGlyphEffectScale.xy;
  output.vGlyphUvBounds = input.aGlyphUvBounds;
  output.vGlyphFillColor = input.aGlyphColor;
  output.vGlyphOutlineColor = glyphDecorationPaint(vec2<u32>(input.aGlyphEffectColor.x, 0u));
  output.vGlyphShadowColor = glyphDecorationPaint(vec2<u32>(input.aGlyphEffectColor.y, 0u));
  output.vGlyphOutlineWidth = input.aGlyphPage.z * material.uGlyphEffectScale.z;
  output.vGlyphLayer = input.aGlyphPage.w;
`,
      },
      fragment: {
        material: `
  let glyphCoordinates = glyphMsdfClampedCoordinates(
    input.vUV,
    input.vGlyphShadowUv,
    input.vGlyphUvBounds,
    material.uGlyphAtlasSize
  );
  let glyphPaint = ${render}(GlyphMsdfRenderInput(
    input.vUV,
    input.vGlyphShadowUv,
    input.vGlyphUvBounds,
    material.uGlyphAtlasSize,
    material.uGlyphPixelRange,
    sampleGlyphMsdfAtlas(glyphCoordinates.xy, i32(round(input.vGlyphLayer))),
    sampleGlyphMsdfAtlas(glyphCoordinates.zw, i32(round(input.vGlyphLayer))),
    input.vGlyphFillColor,
    input.vGlyphOutlineColor,
    input.vGlyphOutlineWidth,
    input.vGlyphShadowColor
  )${minified ? ', i32(round(input.vGlyphLayer))' : ''});
  albedo = glyphPaint.rgb;
  alpha = glyphPaint.a;
`,
      },
    },
    gl: {
      header: msdfGlsl,
      vertex: {
        beforeTransform: `
  position = vec4(glyphMsdfPosition(aGlyphRect.xy, aGlyphRect.zw, aPosition), 1.0);
`,
        end: `
  uv = glyphMsdfAtlasCoordinate(aGlyphUvRect.xy, aGlyphUvRect.zw, aUV);
  vGlyphShadowUv = uv - aGlyphPage.xy * material.uGlyphEffectScale.xy;
  vGlyphUvBounds = aGlyphUvBounds;
  vGlyphFillColor = aGlyphColor;
  vGlyphOutlineColor = glyphDecorationPaint(uvec2(aGlyphEffectColor.x, 0u));
  vGlyphShadowColor = glyphDecorationPaint(uvec2(aGlyphEffectColor.y, 0u));
  vGlyphOutlineWidth = aGlyphPage.z * material.uGlyphEffectScale.z;
  vGlyphLayer = aGlyphPage.w;
`,
      },
      fragment: {
        // Reconstruction takes derivatives, which GLSL ES 3.0 rejects anywhere in a vertex shader.
        // PixiJS 3D emits the header before its texture getters, so the filter's sampler is declared first.
        header: minified
          ? `${msdfFragmentGlsl}\nvec4 sampleGlyphMsdfAtlasDirect(vec2 uv, int layer);\n${msdfMinifiedGlsl}`
          : msdfFragmentGlsl,
        material: `
  vec4 glyphCoordinates = glyphMsdfClampedCoordinates(
    vUV,
    vGlyphShadowUv,
    vGlyphUvBounds,
    material.uGlyphAtlasSize
  );
  vec4 glyphPaint = ${render}(GlyphMsdfRenderInput(
    vUV,
    vGlyphShadowUv,
    vGlyphUvBounds,
    material.uGlyphAtlasSize,
    material.uGlyphPixelRange,
    sampleGlyphMsdfAtlas(glyphCoordinates.xy, int(round(vGlyphLayer))),
    sampleGlyphMsdfAtlas(glyphCoordinates.zw, int(round(vGlyphLayer))),
    vGlyphFillColor,
    vGlyphOutlineColor,
    vGlyphOutlineWidth,
    vGlyphShadowColor
  )${minified ? ', int(round(vGlyphLayer))' : ''});
  albedo = glyphPaint.rgb;
  alpha = glyphPaint.a;
`,
      },
    },
  };
}

export const glyphMsdfBit: ShaderBit = /* @__PURE__ */ msdfBit(false);
/** `glyphMsdfBit` with the small-text filter, for a handle configured with `msdfMinification`. */
export const glyphMinifiedMsdfBit: ShaderBit = /* @__PURE__ */ msdfBit(true);
