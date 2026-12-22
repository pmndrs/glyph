/** Vue components for vector shapes and SVG drawings in TresJS. */
import { catalogue, extend, useTresContext } from '@tresjs/core';
import {
  defineComponent,
  h,
  onUpdated,
  shallowRef,
  type ComponentPublicInstance,
  type PropType,
  type SlotsType,
  type VNode,
} from 'vue';

import type { SvgDocument } from '../shape/svg.js';
import {
  Shape as ThreeShape,
  ShapeGroup as ThreeShapeGroup,
  Svg as ThreeSvg,
  type ShapeMaterial,
  type ShapeProperties,
  type SvgOptions,
} from '../three/shape.js';

// Private catalogue tags so Tres can construct and dispose the Three classes; applications use the components.
const TAGS = { PmndrsGlyphShape: ThreeShape, PmndrsGlyphShapeGroup: ThreeShapeGroup, PmndrsGlyphSvg: ThreeSvg };
for (const [name, target] of Object.entries(TAGS)) {
  const existing = (catalogue.value as Record<string, unknown>)[name];
  if (existing !== undefined && existing !== target) {
    throw new Error(`the Tres catalogue already defines ${name} with another class`);
  }
}
extend(TAGS);

interface PassThrough {
  readonly [passThrough: string]: unknown;
}

interface Exposed<Instance> extends ComponentPublicInstance {
  readonly instance: Instance | undefined;
}

interface Component<Props, Instance> {
  new (props: Props): Exposed<Instance> & { $props: Props; $slots: { default?: () => unknown } };
}

export type VueShapeProps = ShapeProperties & PassThrough;
export interface VueSvgProps extends SvgOptions, PassThrough {
  /** The SVG's markup, or what `parseSvg` made of it. Another source makes another drawing. */
  readonly source: string | SvgDocument;
}

/** Undeclared types on purpose: Vue would coerce or reject null, which means "do not draw" here. */
const any = { type: null as unknown as PropType<never>, required: false, default: undefined } as const;
const shapeProps = {
  path: any,
  fill: any,
  fillOpacity: any,
  fillRule: any,
  stroke: any,
  strokeOpacity: any,
  strokeWidth: any,
  strokeUnits: any,
  strokeCap: any,
  strokeJoin: any,
  strokeMiterLimit: any,
  strokeDash: any,
  strokeDashOffset: any,
  strokeStart: any,
  strokeEnd: any,
  opacity: any,
  data: any,
  material: any,
} as const satisfies Record<keyof ShapeProperties, typeof any>;

type DefaultSlot = SlotsType<{ default?: () => VNode[] }>;

/** A filled and stroked path. Shapes under one {@link ShapeGroup} share a draw. */
export const Shape: Component<VueShapeProps, ThreeShape> = defineComponent({
  name: 'GlyphShape',
  inheritAttrs: false,
  props: shapeProps,
  slots: Object as DefaultSlot,
  setup(props, { slots, attrs, expose }) {
    const { invalidate } = useTresContext().renderer;
    const instance = shallowRef<ThreeShape | undefined>();
    const args = [{ ...props } as unknown as ShapeProperties];
    let applied = args[0]!;
    expose({ instance });
    onUpdated(() => {
      const next = { ...props } as unknown as ShapeProperties;
      const names = Object.keys(shapeProps) as (keyof ShapeProperties)[];
      if (instance.value === undefined || names.every((name) => applied[name] === next[name])) return;
      applied = next;
      instance.value.set(next);
      invalidate();
    });
    return () => {
      // Read here so a change to any of them renders again, which is what applies it.
      for (const name of Object.keys(shapeProps)) void props[name as keyof typeof props];
      return h('TresPmndrsGlyphShape', { ...attrs, args, ref: keep(instance, ThreeShape) }, slots.default?.());
    };
  },
}) as unknown as Component<VueShapeProps, ThreeShape>;

/** Draws every shape below it together, in order. */
export const ShapeGroup: Component<PassThrough, ThreeShapeGroup> = defineComponent({
  name: 'GlyphShapeGroup',
  inheritAttrs: false,
  slots: Object as DefaultSlot,
  setup(_, { slots, attrs, expose }) {
    const instance = shallowRef<ThreeShapeGroup | undefined>();
    expose({ instance });
    return () => h('TresPmndrsGlyphShapeGroup', { ...attrs, ref: keep(instance, ThreeShapeGroup) }, slots.default?.());
  },
}) as unknown as Component<PassThrough, ThreeShapeGroup>;

/** An SVG document as shapes in one batch. */
export const Svg: Component<VueSvgProps, ThreeSvg> = defineComponent({
  name: 'GlyphSvg',
  inheritAttrs: false,
  props: {
    source: { type: null as unknown as PropType<string | SvgDocument>, required: true },
    currentColor: { type: String, required: false, default: undefined },
    material: { type: null as unknown as PropType<ShapeMaterial>, required: false, default: undefined },
  },
  slots: Object as DefaultSlot,
  setup(props, { slots, attrs, expose }) {
    const instance = shallowRef<ThreeSvg | undefined>();
    let revision = 0;
    let made: readonly unknown[] = [];
    expose({ instance });
    return () => {
      const { source, currentColor, material } = props;
      const next = [source, currentColor, material];
      if (next.some((value, index) => value !== made[index])) revision += 1;
      made = next;
      const options = {
        ...(currentColor === undefined ? {} : { currentColor }),
        ...(material === undefined ? {} : { material }),
      };
      // The key replaces the drawing when what it is made of changes.
      return h(
        'TresPmndrsGlyphSvg',
        { ...attrs, key: revision, args: [source, options], ref: keep(instance, ThreeSvg) },
        slots.default?.(),
      );
    };
  },
}) as unknown as Component<VueSvgProps, ThreeSvg>;

function keep<Instance>(
  target: { value: Instance | undefined },
  type: new (...arguments_: never[]) => Instance,
): (node: unknown) => void {
  return (node) => {
    target.value = node instanceof type ? node : undefined;
  };
}
