/** What the React and Vue components share: which props are a shape's own, which of them changed, and what is made. */
import type { SvgDocument } from '../shape/svg.js';
import { Shape, Svg } from './shape.js';
import type { ShapeMaterial } from './shape-material.js';
import type { ShapeProperties } from './shape-scene.js';

const NAMES = {
  path: true,
  fill: true,
  fillOpacity: true,
  fillRule: true,
  stroke: true,
  strokeOpacity: true,
  strokeWidth: true,
  strokeUnits: true,
  strokeCap: true,
  strokeJoin: true,
  strokeMiterLimit: true,
  strokeDash: true,
  strokeDashOffset: true,
  strokeStart: true,
  strokeEnd: true,
  opacity: true,
  data: true,
  material: true,
} as const satisfies Record<keyof ShapeProperties, true>;

export const SHAPE_PROPERTY_NAMES = Object.keys(NAMES) as readonly (keyof ShapeProperties)[];

/** Properties as a component was given them: a prop left out is undefined, which is its default. */
export type GivenShapeProperties = { readonly [Name in keyof ShapeProperties]: ShapeProperties[Name] | undefined };

/** The properties among `props`, with arrays copied so that a later change in place shows. */
export function givenProperties(props: Readonly<Record<string, unknown>>): GivenShapeProperties {
  return Object.fromEntries(
    SHAPE_PROPERTY_NAMES.map((name) => [name, Array.isArray(props[name]) ? [...props[name]] : props[name]]),
  ) as unknown as GivenShapeProperties;
}

/**
 * The properties that differ, or undefined where none does. Only these are set, so what an animation set on the shape
 * itself stays when another prop changes.
 */
export function changedProperties(
  previous: GivenShapeProperties,
  next: GivenShapeProperties,
): Partial<ShapeProperties> | undefined {
  const changed = SHAPE_PROPERTY_NAMES.filter((name) => !sameValue(previous[name], next[name]));
  return changed.length === 0 ? undefined : Object.fromEntries(changed.map((name) => [name, next[name]]));
}

/*
 * A framework constructs its objects while it commits, when an error boundary mounting in the same commit cannot catch
 * an error yet. The functions below construct the object once more, during the render, for the error that would throw,
 * and give the arguments for the one that is committed. The atlas keeps the outlines encoded in between.
 */

/** What a framework constructs a Shape from. */
export function shapeArguments(given: GivenShapeProperties): ConstructorParameters<typeof Shape> {
  const properties = given as ShapeProperties;
  new Shape(properties).dispose();
  return [properties];
}

/** What a framework constructs an Svg from: the document its markup was parsed into, so that it is parsed once. */
export function svgArguments(
  source: string | SvgDocument,
  currentColor: string | undefined,
  material: ShapeMaterial | undefined,
): ConstructorParameters<typeof Svg> {
  const options = {
    ...(currentColor === undefined ? {} : { currentColor }),
    ...(material === undefined ? {} : { material }),
  };
  const drawing = new Svg(source, options);
  drawing.dispose();
  return [drawing.document, options];
}

function sameValue(left: unknown, right: unknown): boolean {
  if (!Array.isArray(left) || !Array.isArray(right)) return Object.is(left, right);
  return left.length === right.length && left.every((value, index) => Object.is(value, right[index]));
}
