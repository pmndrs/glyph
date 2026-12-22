/** What the React and Vue components share: which props are a shape's own, and which of them changed. */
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

function sameValue(left: unknown, right: unknown): boolean {
  if (!Array.isArray(left) || !Array.isArray(right)) return left === right;
  return left.length === right.length && left.every((value, index) => value === right[index]);
}
