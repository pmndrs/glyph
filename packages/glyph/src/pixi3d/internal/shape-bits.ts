import type { ShaderBit } from '@pixi/3d';

import { shapeFragmentGlsl, shapeGlsl, shapePaintGlsl, shapePaintWgsl, shapeWgsl } from '../generated/shape-shaders.js';

const RECORD = ['First', 'Second', 'Third', 'Own', 'Others'];
/** What a mesh of one shape reads from its material, and a drawing's mesh from its vertices. */
const STYLE = ['Fill', 'Stroke', 'Line', 'Dash'];

/** Where the shader reads a shape's style: equal outlines then draw as instances, or many shapes as one mesh. */
export type ShapeStyleSource = 'material' | 'vertex';

/** How the two shader languages spell what the code below says alike. */
interface Dialect {
  readonly input: string;
  readonly output: string;
  readonly camera: string;
  readonly vec3: string;
  readonly vec4: string;
  readonly mat4: string;
  readonly toBits: string;
  readonly fromBits: string;
  local(type: string, name: string): string;
}

const WGSL: Dialect = {
  input: 'input.',
  output: 'output.',
  camera: 'camera.',
  vec3: 'vec3<f32>',
  vec4: 'vec4<f32>',
  mat4: 'mat4x4<f32>',
  toBits: 'bitcast<vec4<u32>>',
  fromBits: 'bitcast<vec4<f32>>',
  local: (_type, name) => `let ${name}`,
};
const GLSL: Dialect = {
  input: '',
  output: '',
  camera: '',
  vec3: 'vec3',
  vec4: 'vec4',
  mat4: 'mat4',
  toBits: 'floatBitsToUint',
  fromBits: 'uintBitsToFloat',
  local: (type, name) => `${type} ${name}`,
};

/**
 * The bits that turn a material into a shape's: where its corners lie, how much of a pixel it covers, and its color.
 * A pass that asks only where a mesh is, or which of its pixels exist, takes the first or the first two. With
 * `gradients` a style's color may be the address of one.
 */
export function createShapeBits(source: ShapeStyleSource, gradients: boolean): ShaderBit[] {
  const inVertices = source === 'vertex';
  const wgsl = shapeCode(WGSL, inVertices, gradients);
  const glsl = shapeCode(GLSL, inVertices, gradients);
  const kind = gradients ? `${source}:gradients` : source;
  return [
    {
      level: 'shape',
      name: `pmndrsGlyphShape:${kind}`,
      attributes: {
        ...fields('aShape', RECORD, 'float32x4'),
        ...(inVertices ? fields('aShape', ['Basis', 'Origin', ...STYLE], 'float32x4') : {}),
      },
      bindings: {
        material: {
          shapeLines: 'vec2<f32>',
          ...(gradients ? { shapePaintLines: 'f32' } : {}),
          ...(inVertices ? {} : fields('shape', STYLE, 'vec4<f32>')),
        },
      },
      interStage: { vShapePoint: 'vec3<f32>', ...fields('vShape', varyings(inVertices), 'vec4<u32>') },
      textures: ['glyphShapeHeaders', 'glyphShapeCurves', ...(gradients ? ['glyphShapePaints'] : [])],
      gpu: {
        header: `var<private> glyphShapeLines: vec2<f32>;\n${shapeWgsl}${
          gradients ? `\nvar<private> glyphShapePaintLines: f32;\n${shapePaintWgsl}` : ''
        }`,
        vertex: { beforeTransform: wgsl.corner, end: wgsl.varyings },
      },
      gl: {
        header: shapeGlsl,
        vertex: { beforeTransform: glsl.corner, end: glsl.varyings },
      },
    },
    {
      level: 'cutout',
      name: `pmndrsGlyphShapeCoverage:${kind}`,
      gpu: { fragment: { material: wgsl.coverage } },
      gl: {
        fragment: {
          // Coverage takes derivatives, which GLSL ES 3.0 rejects anywhere in a vertex shader. PixiJS 3D defines the
          // samplers after the header that calls them.
          header: `vec2 glyphShapeLines;
vec4 sampleGlyphShapeHeadersDirect(vec2 uv);
vec4 sampleGlyphShapeCurvesDirect(vec2 uv);
${shapeFragmentGlsl}${
            gradients
              ? `\nfloat glyphShapePaintLines;\nvec4 sampleGlyphShapePaintsDirect(vec2 uv);\n${shapePaintGlsl}`
              : ''
          }`,
          material: glsl.coverage,
        },
      },
    },
    {
      name: `pmndrsGlyphShapePaint:${kind}`,
      gpu: { fragment: { material: wgsl.paint } },
      gl: { fragment: { material: glsl.paint } },
    },
  ];
}

function fields<Type extends string>(prefix: string, names: readonly string[], type: Type): Record<string, Type> {
  return Object.fromEntries(names.map((name) => [prefix + name, type]));
}

/** Floats passed on as the same bits at every corner, which interpolation cannot round. */
function varyings(inVertices: boolean): string[] {
  return inVertices ? [...RECORD, ...STYLE] : RECORD;
}

function shapeCode(
  dialect: Dialect,
  inVertices: boolean,
  gradients: boolean,
): Record<'corner' | 'varyings' | 'coverage' | 'paint', string> {
  const { input, output, camera, vec3, vec4, mat4, toBits, fromBits, local } = dialect;
  const given = (name: string): string => (inVertices ? `${input}aShape${name}` : `material.shape${name}`);
  const passed = (name: string): string =>
    inVertices ? `${fromBits}(${input}vShape${name})` : `material.shape${name}`;
  const ink = `mix(${passed('Fill')}, ${passed('Stroke')}, step(0.5, ${input}vShapePoint.z))`;
  const painted = gradients ? 'shapePaint' : `(${ink})`;
  const paint = gradients
    ? `
  glyphShapePaintLines = material.shapePaintLines;
  ${local(vec4, 'shapePaint')} = glyphShapePaint(${ink}, ${passed('Line')}, ${input}vShapePoint.z > 0.5, ${input}vShapePoint.xy);`
    : '';
  const placement = inVertices
    ? `
  ${local(vec4, 'shapeBasis')} = ${input}aShapeBasis;
  ${local(vec4, 'shapeOrigin')} = ${input}aShapeOrigin;`
    : `
  ${local(vec4, 'shapeBasis')} = ${vec4}(1.0, 0.0, 0.0, 1.0);
  ${local(vec4, 'shapeOrigin')} = ${vec4}(0.0);`;
  return {
    // A path's y points down and the scene's up. PixiJS 3D gives a material the size of the camera's image in logical
    // pixels only; one is never smaller than a physical pixel at a resolution of 1 or more, so the quad holds at least
    // the fringe and a pixel-wide line, and coverage is computed from physical pixels.
    corner: `${placement}
  ${local(mat4, 'shapePlacement')} = ${mat4}(
    ${vec4}(shapeBasis.x, -shapeBasis.y, 0.0, 0.0),
    ${vec4}(shapeBasis.z, -shapeBasis.w, 0.0, 0.0),
    ${vec4}(0.0, 0.0, 1.0, 0.0),
    ${vec4}(shapeOrigin.x, -shapeOrigin.y, 0.0, 1.0)
  );
  ${local('vec2', 'shapePoint')} = glyphShapeCorner(
    ${input}aPosition.xy,
    ${input}aPosition.z > 0.5,
    GlyphShapeRecord(${RECORD.map((name) => `${input}aShape${name}`).join(', ')}),
    ${given('Line')},
    ${given('Dash')},
    ${camera}uViewProjectionMatrix * modelMatrix * shapePlacement,
    ${camera}uFrameSize
  );
  position = shapePlacement * ${vec4}(shapePoint, 0.0, 1.0);
`,
    varyings: `
  ${output}vShapePoint = ${vec3}(shapePoint, ${input}aPosition.z);
${varyings(inVertices)
  .map((name) => `  ${output}vShape${name} = ${toBits}(${input}aShape${name});`)
  .join('\n')}
`,
    coverage: `${paint}
  glyphShapeLines = material.shapeLines;
  ${local('float', 'shapeCovered')} = glyphShapeCoverage(
    ${input}vShapePoint.xy,
    ${input}vShapePoint.z > 0.5,
    GlyphShapeRecord(${RECORD.map((name) => `${fromBits}(${input}vShape${name})`).join(', ')}),
    ${passed('Line')},
    ${passed('Dash')}
  );
  alpha *= ${painted}.a * shapeCovered;
`,
    paint: `
  albedo *= decodeColor(${painted}.rgb);
`,
  };
}
