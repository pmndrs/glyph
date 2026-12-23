import type { ShaderBit } from '@pixi/3d';

import {
  colorCompleteFragmentGlsl,
  colorCompleteWgsl,
  colorGlsl,
  colorSingleFragmentGlsl,
  colorSingleWgsl,
  colorWgsl,
} from '../generated/color-shaders.js';

/** Glyphs of one outline in one color, whose material reads no program, or glyphs of every kind. */
export type ColorDrawKind = 'single' | 'complete';

export interface ColorBits {
  /** Places the quads and starts the glyph coordinate, `glyphColorCoordinate`, that following bits may change. */
  readonly setup: ShaderBit;
  /** Evaluates the color at the final coordinate. */
  readonly coverage: ShaderBit;
}

/** Values of one glyph passed on as their bits, which interpolation cannot round. */
const CONSTANTS = {
  single: ['Matrix', 'Placed', 'BandTransform', 'Outline'],
  complete: ['PlaneRect', 'Program'],
} as const;

/** How the two shader languages spell what the code below says alike. */
interface Dialect {
  readonly input: string;
  readonly output: string;
  readonly camera: string;
  readonly vec2: string;
  readonly vec3: string;
  readonly vec4: string;
  readonly toBits: string;
  readonly fromBits: string;
  readonly variable: string;
  local(type: string, name: string): string;
}

const WGSL: Dialect = {
  input: 'input.',
  output: 'output.',
  camera: 'camera.',
  vec2: 'vec2<f32>',
  vec3: 'vec3<f32>',
  vec4: 'vec4<f32>',
  toBits: 'bitcast<vec4<u32>>',
  fromBits: 'bitcast<vec4<f32>>',
  variable: 'var',
  local: (_type, name) => `let ${name}`,
};
const GLSL: Dialect = {
  input: '',
  output: '',
  camera: '',
  vec2: 'vec2',
  vec3: 'vec3',
  vec4: 'vec4',
  toBits: 'floatBitsToUint',
  fromBits: 'uintBitsToFloat',
  variable: 'vec2',
  local: (type, name) => `${type} ${name}`,
};

function createColorBits(kind: ColorDrawKind): ColorBits {
  const complete = kind === 'complete';
  const wgsl = colorCode(WGSL, kind);
  const glsl = colorCode(GLSL, kind);
  const attributes = [
    'aGlyphRect',
    'aGlyphPlaneRect',
    'aGlyphColor',
    ...CONSTANTS[kind].map((name) => `aGlyph${name}`),
  ];
  return {
    setup: {
      level: 'shape',
      name: `pmndrsGlyphColor:${kind}`,
      attributes: Object.fromEntries(attributes.map((name) => [name, 'float32x4' as const])),
      bindings: {
        material: {
          glyphColorAtlasLines: 'vec4<f32>',
          ...(complete ? { glyphColorPicturesSize: 'vec2<f32>' as const } : {}),
        },
      },
      interStage: {
        vGlyphPoint: 'vec2<f32>',
        vGlyphColor: 'vec4<f32>',
        ...Object.fromEntries(CONSTANTS[kind].map((name) => [`vGlyph${name}`, 'vec4<u32>' as const])),
      },
      textures: [
        'glyphColorHeaders',
        'glyphColorCurves',
        ...(complete
          ? [
              'glyphColorTable',
              'glyphColorPlaces',
              { name: 'glyphColorPictures', type: 'texture_2d_array<f32>' as const },
            ]
          : []),
      ],
      gpu: {
        header: `var<private> glyphColorLines: vec2<f32>;
${complete ? 'var<private> glyphColorProgramLines: vec2<f32>;\n' : ''}${colorWgsl}
${complete ? colorCompleteWgsl : colorSingleWgsl}`,
        vertex: { beforeTransform: wgsl.corner, end: wgsl.varyings },
        fragment: { material: wgsl.coordinate },
      },
      gl: {
        header: colorGlsl,
        vertex: { beforeTransform: glsl.corner, end: glsl.varyings },
        fragment: { material: glsl.coordinate },
      },
    },
    coverage: {
      level: 'cutout',
      name: `pmndrsGlyphColorCoverage:${kind}`,
      gpu: { fragment: { material: wgsl.paint } },
      gl: {
        fragment: {
          // Coverage takes derivatives, which GLSL ES 3.0 rejects anywhere in a vertex shader. PixiJS 3D defines the
          // samplers after the header that calls them.
          header: `vec2 glyphColorLines;
vec4 sampleGlyphColorHeadersDirect(vec2 uv);
vec4 sampleGlyphColorCurvesDirect(vec2 uv);
${
  complete
    ? `vec2 glyphColorProgramLines;
vec4 sampleGlyphColorTableDirect(vec2 uv);
vec4 sampleGlyphColorPlacesDirect(vec2 uv);
vec4 sampleGlyphColorPicturesGrad(vec2 uv, int layer, vec2 ddx, vec2 ddy);
${colorCompleteFragmentGlsl}`
    : colorSingleFragmentGlsl
}`,
          material: glsl.paint,
        },
      },
    },
  };
}

/** PixiJS 3D encodes its output by a gamma of 2.2, not by the sRGB curve, so colors go the same way in. */
function colorCode(
  dialect: Dialect,
  kind: ColorDrawKind,
): Record<'corner' | 'varyings' | 'coordinate' | 'paint', string> {
  const { input, output, camera, vec2, vec3, vec4, toBits, fromBits, variable, local } = dialect;
  const constant = (name: string): string => `${fromBits}(${input}vGlyph${name})`;
  const [rect, plane] = [`${input}aGlyphRect`, `${input}aGlyphPlaneRect`];
  const corner = `${input}aPosition`;
  return {
    // PixiJS 3D gives a material the size of the camera's image in logical pixels only; see the Slug bits.
    corner: `
  position = ${vec4}(${rect}.x + ${corner}.x * ${rect}.z, -(${rect}.y + ${corner}.y * ${rect}.w), 0.0, 1.0);
  ${local('vec2', 'glyphPoint')} = ${vec2}(${plane}.x + ${corner}.x * ${plane}.z, ${plane}.y - ${corner}.y * ${plane}.w);
  ${local('vec4', 'glyphDilated')} = glyphColorDilate(
    position.xy,
    ${vec2}(${corner}.x - 0.5, 0.5 - ${corner}.y),
    glyphPoint,
    (${plane}.z + ${plane}.w) / max(${rect}.z + ${rect}.w, 1e-30),
    ${camera}uViewProjectionMatrix * modelMatrix,
    ${camera}uFrameSize
  );
  position = ${vec4}(glyphDilated.xy, 0.0, 1.0);
`,
    varyings: `
  ${output}vGlyphPoint = glyphDilated.zw;
  ${output}vGlyphColor = ${input}aGlyphColor;
${CONSTANTS[kind].map((name) => `  ${output}vGlyph${name} = ${toBits}(${input}aGlyph${name});`).join('\n')}
`,
    coordinate: `
  ${variable} glyphColorCoordinate = ${input}vGlyphPoint;
  glyphColorLines = material.glyphColorAtlasLines.xy;
${
  kind === 'single'
    ? `  albedo = ${input}vGlyphColor.rgb;
`
    : ''
}`,
    paint:
      kind === 'single'
        ? `
  alpha = ${input}vGlyphColor.a * glyphColorCoverage(
    ${CONSTANTS.single.map(constant).join(',\n    ')},
    glyphColorCoordinate
  );
`
        : `
  glyphColorProgramLines = material.glyphColorAtlasLines.zw;
  ${local('vec4', 'glyphPlane')} = ${constant('PlaneRect')};
  ${local('vec4', 'glyphPaint')} = glyphColorText(
    ${vec4}(glyphPlane.x, glyphPlane.y - glyphPlane.w, glyphPlane.x + glyphPlane.z, glyphPlane.y),
    ${constant('Program')},
    ${vec4}(pow(max(${input}vGlyphColor.rgb, ${vec3}(0.0)), ${vec3}(1.0 / 2.2)), ${input}vGlyphColor.a),
    glyphColorCoordinate,
    material.glyphColorPicturesSize
  );
  albedo = decodeColor(glyphPaint.rgb);
  alpha = glyphPaint.a;
`,
  };
}

export const colorBits: Readonly<Record<ColorDrawKind, ColorBits>> = {
  single: createColorBits('single'),
  complete: createColorBits('complete'),
};
