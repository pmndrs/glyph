import { defineShapeMaterial } from '@pmndrs/glyph/three/shape';
import { defineTextMaterial } from '@pmndrs/glyph/three';
import * as TSL from 'three/tsl';
import {
  DoubleSide,
  HalfFloatType,
  LinearFilter,
  LinearMipmapLinearFilter,
  MeshBasicNodeMaterial,
  MeshLambertNodeMaterial,
  MeshStandardNodeMaterial,
  QuadMesh,
  RedFormat,
  RenderTarget,
  RepeatWrapping,
  Color,
  Matrix4,
  Vector3,
  type Node,
  type WebGPURenderer,
} from 'three/webgpu';

import { STAGE_BACKGROUND } from './palette.js';

/** Units of the page one tile of its grain covers. */
const TILE = 24;
const grain = new RenderTarget(2048, 2048, {
  format: RedFormat,
  type: HalfFloatType,
  generateMipmaps: true,
  minFilter: LinearMipmapLinearFilter,
  magFilter: LinearFilter,
  wrapS: RepeatWrapping,
  wrapT: RepeatWrapping,
  depthBuffer: false,
  anisotropy: 8,
});
const grainAt = (at: Node<'vec2'>): Node<'float'> => TSL.texture(grain.texture, at.div(TILE)).r as Node<'float'>;

/** Works the card's fibres out once. Noise at every pixel of every frame would cost more than everything drawn. */
export function bakeGrain(renderer: WebGPURenderer): void {
  const at = TSL.uv() as Node<'vec2'>;
  const noise = (across: number, up: number, seed: number): Node<'float'> => {
    const scale = TSL.vec2(across, up);
    const sample = (dx: number, dy: number) => TSL.mx_noise_float(TSL.vec3(at.sub(TSL.vec2(dx, dy)).mul(scale), seed));
    const edge = TSL.smoothstep(0.86, 1, at);
    return TSL.mix(
      TSL.mix(sample(0, 0), sample(1, 0), edge.x),
      TSL.mix(sample(0, 1), sample(1, 1), edge.x),
      edge.y,
    ) as Node<'float'>;
  };
  const material = new MeshBasicNodeMaterial();
  material.colorNode = TSL.vec3(
    noise(41, 125, 2)
      .mul(0.55)
      .add(noise(154, 50, 9).mul(0.45))
      .add(noise(336, 336, 5).mul(0.5)),
  ) as Node<'vec3'>;
  renderer.setRenderTarget(grain);
  new QuadMesh(material).render(renderer);
  renderer.setRenderTarget(null);
  material.dispose();
}

/** Where the light strip hangs, as a direction across the view; it swings slowly and with the pointer. */
export const strip = TSL.uniform(0);
/** Undoes the page's lean, so the grain stays with what is printed on it. */
export const upright = TSL.uniform(new Matrix4());
/** What the camera looks at: the light falls away from it, and everything with it. */
export const centre = TSL.uniform(new Vector3());
export const spread = TSL.uniform(100);

const far = (): Node<'float'> => TSL.positionWorld.xz.sub(centre.xz).length().div(spread) as Node<'float'>;
/** What the page fades to, and the colour behind it. */
export const DARK = new Color(STAGE_BACKGROUND);

/**
 * Leaf and ink. A strip light overhead mirrors in it as a narrow bar, brighter than white so it blooms, and the grain
 * of the card under the leaf breaks the bar up. `data[0]` adds light of the line's own;
 * `data[1]` is how far along it a spark runs, and `data[2]` how bright the spark is.
 */
export const foil = defineShapeMaterial(({ shader }) => {
  const material = new MeshLambertNodeMaterial({
    depthWrite: false,
    forceSinglePass: true,
    side: DoubleSide,
    transparent: true,
  });
  // Leaf takes the tooth of the card under it and nothing coarser: fine grain breaks the light up, it never stains.
  const tooth = grainAt(shader.pathCoordinate.mul(2.6) as Node<'vec2'>);
  const facing = TSL.normalize(shader.normalView.add(TSL.vec3(tooth.mul(0.035), tooth.mul(0.05), 0)));
  const mirrored = TSL.reflect(TSL.positionViewDirection.negate(), facing).transformDirection(TSL.cameraWorldMatrix);
  // The strip's mirror image is a slanted bar that crosses the view, so it travels over a word instead of lighting
  // every letter of it at once.
  const place = TSL.positionWorld.sub(centre).div(spread);
  const across = mirrored.x
    .mul(0.9)
    .add(mirrored.z.mul(0.35))
    .add(place.x.mul(1.15))
    .add(place.y.mul(1.9))
    .sub(place.z.mul(0.5))
    .sub(strip);
  const wide = TSL.exp(across.mul(across).mul(-3)).mul(0.42);
  // What stands is lit more toward its top, as a sheet of metal held up to a bright ceiling is.
  const height = TSL.clamp(TSL.positionWorld.y.div(spread).mul(2.6), 0, 0.5);
  const narrow = TSL.exp(across.mul(across).mul(-420)).mul(1.5).mul(tooth.mul(0.5).add(0.75));
  material.positionNode = shader.position;
  material.normalNode = shader.normalView;
  const along = shader.strokeDistance.sub(shader.data.y);
  // Sharp at its head, with a tail behind it.
  const tail = TSL.exp(along.mul(TSL.select(along.greaterThan(0), TSL.float(-3), TSL.float(0.22))));
  const spark = shader.strokeDistance.greaterThan(0).select(tail, 0).mul(shader.data.z);
  const away = TSL.exp(far().mul(-1.1)).mul(0.85).add(0.15);
  material.colorNode = shader.color.mul(0.34).mul(away);
  material.emissiveNode = shader.color
    .mul(TSL.float(0.2).add(height).add(wide).add(narrow).add(shader.data.x).add(spark))
    .mul(away) as Node<'vec3'>;
  material.opacityNode = shader.opacity;
  return material;
});

/** Dark charcoal card without an edge: its grain is fixed to the page, so the shape under it may follow the camera. */
export const card = defineShapeMaterial(({ shader }) => {
  const material = new MeshLambertNodeMaterial({
    depthWrite: false,
    forceSinglePass: true,
    side: DoubleSide,
    transparent: true,
  });
  const at = upright.mul(TSL.vec4(TSL.positionWorld, 1)).xz as Node<'vec2'>;
  const relief = grainAt(at).sub(grainAt(at.add(TSL.vec2(0.02, 0.046)) as Node<'vec2'>));
  const light = TSL.exp(far().mul(far()).mul(-0.9));
  material.positionNode = shader.position;
  material.normalNode = shader.normalView;
  material.colorNode = shader.color.mul(TSL.float(1).add(relief.mul(0.8))).mul(light) as Node<'vec3'>;
  material.emissiveNode = TSL.vec3(DARK.r, DARK.g, DARK.b);
  return material;
});

/** Ink the colour of the card, to knock a line out of what is under it. */
export const matte = defineShapeMaterial(({ shader }) => {
  const material = new MeshBasicNodeMaterial({
    depthWrite: false,
    forceSinglePass: true,
    side: DoubleSide,
    transparent: true,
  });
  material.positionNode = shader.position;
  material.colorNode = shader.color;
  material.opacityNode = shader.opacity;
  return material;
});

/** Enamelled type: the distance field's slope rounds each letter's edge, so highlights run along the strokes. */
export const enamel = defineTextMaterial((context) => {
  if (context.kind !== 'glyph' || context.format !== 'pmndrs.msdf') {
    const plain = context.createDefaultMaterial();
    plain.depthTest = true;
    return plain;
  }
  const { shader, position } = context;
  const material = new MeshStandardNodeMaterial({
    depthWrite: false,
    forceSinglePass: true,
    metalness: 0.3,
    roughness: 0.24,
    side: DoubleSide,
    transparent: true,
  });
  material.positionNode = position;
  material.colorNode = shader.color;
  material.opacityNode = shader.opacity;
  const inside = shader.trueDistance.mul(shader.pixelRange);
  const slope = TSL.smoothstep(0.16, 0, shader.trueDistance).mul(1.15);
  const outward = TSL.vec3(TSL.dFdx(inside).negate(), TSL.dFdy(inside).negate(), 0);
  material.normalNode = TSL.normalize(TSL.normalFlat.add(outward.mul(slope))) as Node<'vec3'>;
  material.emissiveNode = shader.color.mul(0.42);
  return material;
});

/** Type printed on the page, hidden by whatever stands in front of it, and dimmer the further it is from what is looked at. */
export const printed = defineTextMaterial((context) => {
  const material = context.createDefaultMaterial();
  material.depthTest = true;
  const { color } = context.shader as { color?: Node<'vec3'> };
  if (color !== undefined)
    material.colorNode = color.mul(
      TSL.exp(TSL.max(far().sub(0.5), 0).mul(-2.4))
        .mul(0.9)
        .add(0.1),
    ) as Node<'vec3'>;
  return material;
});

/** What the Ink island hands its reader as `wave`: a gradient that runs through the letters. */
export const wave = defineTextMaterial((context) => {
  const material = context.createDefaultMaterial();
  if (context.kind !== 'glyph') return material;
  const run = TSL.sin(TSL.positionWorld.x.mul(0.5).add(TSL.time.mul(2)))
    .mul(0.5)
    .add(0.5);
  material.colorNode = TSL.mix(TSL.color('#e8b64c'), TSL.color('#ffffff'), run) as unknown as Node<'color'>;
  material.depthTest = true;
  return material;
});
