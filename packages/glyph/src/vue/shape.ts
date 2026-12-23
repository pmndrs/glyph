/** Vue components for vector shapes and SVG drawings in TresJS. */
import { catalogue, extend, useTresContext } from '@tresjs/core';
import type { Object3D } from 'three/webgpu';
import {
  computed,
  defineComponent,
  Fragment,
  getCurrentInstance,
  h,
  inject,
  isVNode,
  nextTick,
  onMounted,
  onUpdated,
  provide,
  shallowRef,
  watch,
  type ComponentPublicInstance,
  type InjectionKey,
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
import {
  changedProperties,
  givenProperties,
  SHAPE_PROPERTY_NAMES,
  shapeArguments,
  svgArguments,
  type GivenShapeProperties,
} from '../three/shape-props.js';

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
const shapeProps = Object.fromEntries(SHAPE_PROPERTY_NAMES.map((name) => [name, any]));

/** Asks the nearest group to put its objects in the template's order. */
const ARRANGE: InjectionKey<() => void> = Symbol('@pmndrs/glyph:arrange');
const nothing = () => {};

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
    // An array written in a template is another one in every render, so equal properties stay the ones there were.
    const given = computed<GivenShapeProperties>((previous) => {
      const next = givenProperties(props);
      return previous === undefined || changedProperties(previous, next) !== undefined ? next : previous;
    });
    // A shape refused when it mounts is made from the properties that correct it.
    const args = shallowRef<ReturnType<typeof shapeArguments>>();
    let applied = given.value;
    watch(
      [given, instance],
      ([next]) => {
        if (args.value === undefined) args.value = shapeArguments(next);
        else {
          const changed = changedProperties(applied, next);
          if (instance.value === undefined || changed === undefined) return;
          instance.value.set(changed);
          invalidate();
        }
        applied = next;
      },
      { immediate: true },
    );
    watch(instance, inject(ARRANGE, nothing));
    expose({ instance });
    return () =>
      args.value &&
      h('TresPmndrsGlyphShape', { ...attrs, args: args.value, ref: keep(instance, ThreeShape) }, slots.default?.());
  },
}) as unknown as Component<VueShapeProps, ThreeShape>;

/** Draws every shape below it together, in order. */
export const ShapeGroup: Component<PassThrough, ThreeShapeGroup> = defineComponent({
  name: 'GlyphShapeGroup',
  inheritAttrs: false,
  slots: Object as DefaultSlot,
  setup(_, { slots, attrs, expose }) {
    const { invalidate } = useTresContext().renderer;
    const instance = shallowRef<ThreeShapeGroup | undefined>();
    const component = getCurrentInstance()!;
    let queued = false;
    // TresJS adds an object that appears or moves after all others, while the order of shapes is what covers what.
    const arrange = () => {
      queued = false;
      if (instance.value !== undefined && arrangeObjects(component.subTree)) invalidate();
    };
    // Once for all that a component below brings, before the next frame.
    provide(ARRANGE, () => {
      if (queued) return;
      queued = true;
      void nextTick(() => queued && arrange());
    });
    onUpdated(arrange);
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
    // The key replaces the drawing when what it is made of changes. What cannot be drawn leaves the one there is.
    const drawing = shallowRef<{ readonly key: number; readonly args: ReturnType<typeof svgArguments> }>();
    watch(
      [() => props.source, () => props.currentColor, () => props.material],
      ([source, currentColor, material]) => {
        drawing.value = { key: (drawing.value?.key ?? 0) + 1, args: svgArguments(source, currentColor, material) };
      },
      { immediate: true },
    );
    const arrange = inject(ARRANGE, nothing);
    onMounted(arrange);
    onUpdated(arrange);
    expose({ instance });
    return () =>
      drawing.value &&
      h('TresPmndrsGlyphSvg', { ...attrs, ...drawing.value, ref: keep(instance, ThreeSvg) }, slots.default?.());
  },
}) as unknown as Component<VueSvgProps, ThreeSvg>;

/** Puts the children of every object below a node in the template's order; answers whether any moved. */
function arrangeObjects(node: VNode): boolean {
  let moved = false;
  /** The objects a node puts under the object above it. */
  const objectsOf = (current: VNode): Object3D[] => {
    if (current.component !== null) return objectsOf(current.component.subTree);
    const children = Array.isArray(current.children) ? current.children.filter(isVNode).flatMap(objectsOf) : [];
    if (current.type === Fragment) return children;
    const object = current.el as unknown as Object3D | null;
    if (object?.isObject3D !== true) return [];
    if (children.length > 1) moved = arrangeChildren(object, children) || moved;
    return [object];
  };
  objectsOf(node);
  return moved;
}

/** Sorts `wanted` among the places those objects take; anything else a parent holds stays where it is. */
function arrangeChildren(parent: Object3D, wanted: readonly Object3D[]): boolean {
  const placed = wanted.filter((object) => object.parent === parent);
  const own = new Set(placed);
  let next = 0;
  let moved = false;
  for (const [index, child] of parent.children.entries()) {
    if (!own.has(child)) continue;
    const object = placed[next++]!;
    if (object === child) continue;
    parent.children[index] = object;
    moved = true;
  }
  return moved;
}

function keep<Instance>(
  target: { value: Instance | undefined },
  type: new (...arguments_: never[]) => Instance,
): (node: unknown) => void {
  return (node) => {
    target.value = node instanceof type ? node : undefined;
  };
}
