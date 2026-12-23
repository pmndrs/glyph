import {
  Box,
  FlatMaterial,
  Mesh3D,
  type BaseMaterial3D,
  type Destroy3DOptions,
  type Geometry3D,
  type HitResult3D,
  type IHitVolume3D,
  type Ray,
  type ShaderBit,
} from '@pixi/3d';
import { Color, type ColorSource } from 'pixi.js';

import { encodeGradient, isGradient, ShapeGradients, type ShapeInk } from '../../shape/gradient.js';
import {
  hasGradient,
  inkContains,
  strokeReach,
  STYLE_WORDS,
  writeStyle,
  type PlacedShapeStyle,
} from '../../shape/style.js';
import { createShapeBits, type ShapeStyleSource } from './shape-bits.js';
import {
  gradientTextures,
  paints,
  shapeTextures,
  syncPaints,
  trackMaterial,
  untrackMaterial,
} from './shape-outlines.js';

/** What a shape's material must be made with. */
export interface Pixi3DShapeMaterialOptions {
  /** The bits that place, cover and paint the shape. Bits added after them may change `albedo` and `alpha`. */
  readonly extraBits: ShaderBit[];
  readonly alphaMode: 'blend';
  readonly doubleSided: true;
}

/**
 * Makes the material of one mesh, which destroys it: `(options) => new Material3D(options)` makes a lit shape. A mesh
 * made without gradients asks for another material when it is given one.
 */
export type Pixi3DShapeMaterial = (options: Pixi3DShapeMaterialOptions) => BaseMaterial3D;

export type Pixi3DShapeStyle = PlacedShapeStyle<ColorSource>;

const unlit: Pixi3DShapeMaterial = (options) => new FlatMaterial(options);
const bits: Partial<Record<string, ShaderBit[]>> = {};

function materialFor(source: ShapeStyleSource, create: Pixi3DShapeMaterial, gradients: boolean): BaseMaterial3D {
  const extraBits = (bits[`${source} ${gradients}`] ??= createShapeBits(source, gradients));
  const material = create({ extraBits: [...extraBits], alphaMode: 'blend', doubleSided: true });
  const textures = gradients ? gradientTextures : shapeTextures;
  for (const [name, texture] of Object.entries(textures)) material.textures[name] = texture;
  trackMaterial(material);
  return material;
}

/** A mesh whose geometry holds the outlines of `ink`, back to front. */
export class ShapeMesh extends Mesh3D {
  #own: BaseMaterial3D;
  #gradients: boolean;
  readonly #source: ShapeStyleSource;
  readonly #create: Pixi3DShapeMaterial;

  constructor(
    label: string,
    source: ShapeStyleSource,
    outline: () => Geometry3D,
    create: Pixi3DShapeMaterial = unlit,
    gradients: boolean,
    ink: () => readonly Pixi3DShapeStyle[],
  ) {
    const material = materialFor(source, create, gradients);
    // Only now, so that a material the caller could not make leaves no outlines behind.
    super({ label, geometry: outline(), material, castShadow: false });
    this.#own = material;
    this.#gradients = gradients;
    this.#source = source;
    this.#create = create;
    this.boundsVolume = new Box();
    this.hitVolume = new InkVolume(this.boundsVolume, ink);
  }

  /** Nothing but a destroyed shape's own material goes with it: other shapes draw its outlines' textures. */
  override destroy(options?: Destroy3DOptions): void {
    if (this.destroyed) return;
    super.destroy({ children: typeof options === 'boolean' ? options : (options?.children ?? false) });
    untrackMaterial(this.#own);
    this.#own.destroy();
  }

  /** Replaces the mesh's material by one that draws gradients, unless it does. */
  protected expect(style: Pixi3DShapeStyle): void {
    if (this.#gradients || !hasGradient(style)) return;
    const material = materialFor(this.#source, this.#create, true);
    const previous = this.#own;
    this.#own = material;
    this.#gradients = true;
    // A material the application put in its place stays.
    if (this.material === previous) this.material = material;
    untrackMaterial(previous);
    previous.destroy();
  }

  protected measure(ink: readonly Pixi3DShapeStyle[]): void {
    const { min, max } = this.boundsVolume!;
    this.boundsVolume!.makeEmpty();
    for (const style of ink) {
      const { bounds } = style.path;
      const reach = strokeReach(style);
      const [a, b, c, d, e, f] = style.transform;
      for (const x of [bounds.x - reach, bounds.x + bounds.width + reach]) {
        for (const y of [bounds.y - reach, bounds.y + bounds.height + reach]) {
          const right = a * x + c * y + e;
          const up = -(b * x + d * y + f);
          min.set(Math.min(min.x, right), Math.min(min.y, up), 0);
          max.set(Math.max(max.x, right), Math.max(max.y, up), 0);
        }
      }
    }
  }
}

/** Picks a mesh by its ink. A pixel-wide stroke counts as a line without width. */
class InkVolume implements IHitVolume3D {
  readonly #bounds: Box;
  readonly #ink: () => readonly Pixi3DShapeStyle[];

  constructor(bounds: Box, ink: () => readonly Pixi3DShapeStyle[]) {
    this.#bounds = bounds;
    this.#ink = ink;
  }

  get boundingRadiusSq(): number {
    const { min, max } = this.#bounds;
    return Math.max(min.x ** 2, max.x ** 2) + Math.max(min.y ** 2, max.y ** 2);
  }

  raycast(ray: Ray, out: HitResult3D): number {
    const distance = -ray.origin.z / ray.direction.z;
    if (!(distance >= 0) || !Number.isFinite(distance)) return -1;
    ray.at(distance, out.point);
    const { x, y } = out.point;
    if (!this.#ink().some((style) => inks(style, x, -y))) return -1;
    out.distance = distance;
    out.normal.set(0, 0, 0);
    out.uv.set(0, 0);
    out.triangleIndex = -1;
    return distance;
  }
}

function inks(style: Pixi3DShapeStyle, x: number, y: number): boolean {
  if (!style.visible) return false;
  const [a, b, c, d, e, f] = style.transform;
  const area = a * d - b * c;
  if (area === 0) return false;
  return inkContains(style, (d * (x - e) - c * (y - f)) / area, (a * (y - f) - b * (x - e)) / area);
}

/** One shape's colors and gradients, as authored: the shader takes them to the space its material shades in. */
export class ShapeInks {
  readonly #gradients = new ShapeGradients(paints);

  /** Reads a style, which may refuse its paints. Calling the result takes them over and answers the style's words. */
  read(style: Pixi3DShapeStyle): () => Float32Array {
    const paint = (part: 'fill' | 'stroke'): (() => ShapeInk) => {
      const value = style[part];
      if (isGradient<ColorSource>(value)) {
        const texels = encodeGradient(value, authored);
        return () => this.#gradients.set(part, texels);
      }
      const ink = authored(value ?? 0);
      return () => {
        this.#gradients.clear(part);
        return ink;
      };
    };
    const [fill, stroke] = [paint('fill'), paint('stroke')];
    return () => {
      const words = new Float32Array(STYLE_WORDS);
      writeStyle(words, 0, style, fill(), stroke(), style.visible, false);
      syncPaints();
      return words;
    };
  }

  dispose(): void {
    this.#gradients.dispose();
  }
}

function authored(source: ColorSource): ShapeInk {
  const [r, g, b, a] = Color.shared.setValue(source).toArray();
  return { r: r!, g: g!, b: b!, a: a! };
}
