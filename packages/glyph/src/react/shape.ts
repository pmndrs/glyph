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
import { changedProperties, givenProperties, type GivenShapeProperties } from '../three/shape-props.js';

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

/** Splits what the shape draws from what any Three object takes. */
function split(properties: Omit<R3fShapeProps, 'ref'>): {
  readonly shape: GivenShapeProperties;
  readonly object: Readonly<Record<string, unknown>>;
} {
  const shape = givenProperties(properties);
  return { shape, object: Object.fromEntries(Object.entries(properties).filter(([name]) => !(name in shape))) };
}

/** A filled and stroked path. Shapes under one {@link ShapeGroup} share a draw. */
export function Shape({ ref, ...properties }: R3fShapeProps): ReactElement {
  const { shape, object } = split(properties);
  const [initial] = useState<[ShapeProperties]>(() => [shape as ShapeProperties]);
  const target = useRef<ThreeShape>(null);
  const applied = useRef(shape);
  const invalidate = useThree((state) => state.invalidate);
  useImperativeHandle(ref, () => target.current!, []);
  useLayoutEffect(() => {
    const changed = changedProperties(applied.current, shape);
    if (changed === undefined) return;
    applied.current = shape;
    target.current!.set(changed);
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
  // React puts an element with another key where the old one was. With other `args` alone, React Three Fiber would add
  // the new drawing last, in front of what was painted over the old one.
  const [drawing, setDrawing] = useState({ key: 0, source, currentColor, material });
  let { key } = drawing;
  if (drawing.source !== source || drawing.currentColor !== currentColor || drawing.material !== material) {
    key += 1;
    setDrawing({ key, source, currentColor, material });
  }
  const args = useMemo(() => {
    const options = {
      ...(currentColor === undefined ? {} : { currentColor }),
      ...(material === undefined ? {} : { material }),
    };
    return [source, options] satisfies ConstructorParameters<typeof ThreeSvg>;
  }, [source, currentColor, material]);
  return createElement('pmndrsGlyphSvg', { ...properties, key, args });
}
