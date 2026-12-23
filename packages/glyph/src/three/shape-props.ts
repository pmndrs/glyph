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

/** The properties among `props`, with arrays and gradients copied so that a later change in place shows. */
export function givenProperties(props: Readonly<Record<string, unknown>>): GivenShapeProperties {
  return Object.fromEntries(
    SHAPE_PROPERTY_NAMES.map((name) => [name, name === 'material' ? props[name] : copied(props[name])]),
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
  const changed = SHAPE_PROPERTY_NAMES.filter((name) =>
    name === 'material' ? previous[name] !== next[name] : !sameValue(previous[name], next[name]),
  );
  return changed.length === 0 ? undefined : Object.fromEntries(changed.map((name) => [name, next[name]]));
}

function copied(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(copied);
  if (!isPlain(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([name, part]) => [name, copied(part)]));
}

/** Arrays and gradients are often written where they are used, so theirs is the same value when what they hold is. */
function sameValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!isPlain(left) || !isPlain(right)) return false;
  const [own, other] = [Object.keys(left), Object.keys(right)];
  return own.length === other.length && own.every((name) => sameValue(left[name], right[name]));
}

function isPlain(value: unknown): value is Readonly<Record<string, unknown>> {
  if (Array.isArray(value)) return true;
  return typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype;
}
