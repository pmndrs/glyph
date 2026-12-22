/** React components for vector shapes and SVG drawings. */
import { extend, useThree, type ThreeElement } from '@react-three/fiber';
import { createElement, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement, ReactNode, Ref } from 'react';

import type { SvgDocument } from '../shape/svg.js';
import {
  Shape as ThreeShape,
  ShapeGroup as ThreeShapeGroup,
  Svg as ThreeSvg,
  type ShapeMaterial,
  type ShapeProperties,
} from '../three/shape.js';

extend({
  PmndrsGlyphShape: ThreeShape,
  PmndrsGlyphShapeGroup: ThreeShapeGroup,
  PmndrsGlyphSvg: ThreeSvg,
});

type ObjectProps<Class extends typeof ThreeShape | typeof ThreeShapeGroup | typeof ThreeSvg> = Omit<
  ThreeElement<Class>,
  'args' | 'ref' | 'children' | keyof ShapeProperties
> & { readonly children?: ReactNode };

export type R3fShapeProps = ShapeProperties & ObjectProps<typeof ThreeShape> & { readonly ref?: Ref<ThreeShape> };
export type R3fShapeGroupProps = ObjectProps<typeof ThreeShapeGroup> & { readonly ref?: Ref<ThreeShapeGroup> };
export type R3fSvgProps = ObjectProps<typeof ThreeSvg> & {
  /** The SVG's markup, or what `parseSvg` made of it. Another source makes another drawing. */
  readonly source: string | SvgDocument;
  readonly currentColor?: string;
  readonly material?: ShapeMaterial;
  readonly ref?: Ref<ThreeSvg>;
};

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

const names = Object.keys(NAMES) as (keyof ShapeProperties)[];

/** Splits what the shape draws from what any Three object takes; a prop left out is its default again. */
function split(properties: Omit<R3fShapeProps, 'ref'>): { shape: ShapeProperties; object: Record<string, unknown> } {
  const shape: Record<string, unknown> = Object.fromEntries(names.map((name) => [name, undefined]));
  const object: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(properties)) (name in NAMES ? shape : object)[name] = value;
  return { shape: shape as unknown as ShapeProperties, object };
}

/** A filled and stroked path. Shapes under one {@link ShapeGroup} share a draw. */
export function Shape({ ref, ...properties }: R3fShapeProps): ReactElement {
  const { shape, object } = split(properties);
  const [initial] = useState<[ShapeProperties]>(() => [shape]);
  const target = useRef<ThreeShape>(null);
  const applied = useRef(initial[0]);
  const invalidate = useThree((state) => state.invalidate);
  useImperativeHandle(ref, () => target.current!, []);
  useLayoutEffect(() => {
    if (names.every((name) => applied.current[name] === shape[name])) return;
    applied.current = shape;
    target.current!.set(shape);
    invalidate();
  });
  // The rule takes a ref handed over beside spread props for one that is read here.
  // oxlint-disable-next-line react/react-compiler
  return createElement('pmndrsGlyphShape', { ...object, args: initial, ref: target });
}

/** Draws every shape below it together, in order. */
export function ShapeGroup(properties: R3fShapeGroupProps): ReactElement {
  return createElement('pmndrsGlyphShapeGroup', properties);
}

/** An SVG document as shapes in one batch. */
export function Svg({ source, currentColor, material, ...properties }: R3fSvgProps): ReactElement {
  const args = useMemo<ConstructorParameters<typeof ThreeSvg>>(
    () => [
      source,
      { ...(currentColor === undefined ? {} : { currentColor }), ...(material === undefined ? {} : { material }) },
    ],
    [source, currentColor, material],
  );
  return createElement('pmndrsGlyphSvg', { ...properties, args });
}
