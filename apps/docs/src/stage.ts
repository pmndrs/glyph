import * as root from '@pmndrs/glyph';
import * as core from '@pmndrs/glyph/core';
import { parseSvg, path } from '@pmndrs/glyph/shape';
import type { Glyphs } from '@pmndrs/glyph/three';
import { Shape, ShapeGroup, Svg, type ShapeProperties } from '@pmndrs/glyph/three/shape';
import { _roots } from '@react-three/fiber';
import { DirectionalLight, Group, Matrix4, Object3D, Quaternion, Vector3, type Camera } from 'three/webgpu';

import { baked } from './baked.js';
import { faces, fetchFont, GOLD, handle, rare, RARE_FONTS, shape, SILVER, WHITE } from './lib.js';
import { foil, matte, wave } from './materials.js';
import { Shades } from './shade.js';
import {
  begin,
  compile,
  isElement,
  open,
  Pending,
  SnippetError,
  type Element,
  type Program,
  type Scope,
} from './snippet.js';

/** Set by a snippet that turns the page's sun. */
export const sun: { angle: number | undefined } = { angle: undefined };

type Outlined = Pick<Text, 'glyphs'>;
/** Copy the Flow and Paragraph islands set. */
const STORY = 'A city is a page somebody walks through. Streets are lines, blocks are words.';
const COPY =
  'The river turns where the rock is, and the words turn with it. Nothing is cut and nothing is hidden: each line asks how much room it has and takes exactly that. '.repeat(
    3,
  );
const LONGEST = 2000;
/** How many texts and shapes one snippet may have. */
const MOST = 3000;

/** The names a snippet can use besides the ones it makes. */
export const globals: Scope = {
  Math,
  JSON,
  Number,
  String,
  Array: {
    // Long enough for any drawing here, and no longer.
    from: (source: ArrayLike<unknown>, make?: (value: unknown, index: number) => unknown) => {
      // Only what says how long it is: something that hands out items one by one may never stop.
      const length = Number((source as { length?: unknown } | null)?.length);
      if (!(length >= 0 && length <= LONGEST)) throw new SnippetError(`a list here holds ${LONGEST} things at most`, 0);
      const counted =
        typeof source === 'string' || Array.isArray(source) || ArrayBuffer.isView(source) ? source : { length };
      return make === undefined ? Array.from(counted) : Array.from(counted, (value, index) => make(value, index));
    },
  },
  Object: { keys: Object.keys, values: Object.values, entries: Object.entries },
  core,
  txt: root.txt,
  span: root.span,
  path,
  parseSvg,
  createFontStack: (...fonts: Parameters<typeof root.createFontStack>) => {
    const stack = root.createFontStack(...fonts);
    opaque.add(stack);
    return stack;
  },
  fingerprint: root.fingerprint,
  glyphFlags: root.glyphFlags,
  TextStyle: root.TextStyle,
  ParagraphLayout: root.ParagraphLayout,
  gold: GOLD,
  silver: SILVER,
  white: WHITE,
  cyan: '#2bdcf6',
  lime: '#caf543',
  teal: '#00f7a3',
  pink: '#ff4d82',
  story: STORY,
  copy: COPY,
  wave,
  dot: path((pen) => pen.ellipse(0, 0, 0.22)),
  ring: path((pen) => pen.ellipse(7, 4.4, 4.2)),
  /** Stands for the way the view is turned; `label.quaternion.copy(camera.quaternion)` looks it up. */
  camera: Object.freeze({ quaternion: Object.freeze({}) }),
  glyph: Object.freeze({ shape: () => root.glyph.shape(), prepare: () => root.glyph.prepare() }),
  Matrix4: function () {
    return matrixOf(new Matrix4());
  },
  /** A place to work a pose out in: it is never drawn. */
  Object3D: function () {
    const pose = new Object3D();
    const held = {
      position: triple([pose], 'position'),
      rotation: triple([pose], 'rotation'),
      scale: triple([pose], 'scale'),
      matrix: matrixOf(pose.matrix),
      updateMatrix: () => pose.updateMatrix(),
    };
    return held;
  },
  bytes: (text: string) => new TextEncoder().encode(text),
  /** What a call says when it refuses, or nothing when it does not. */
  attempt(call: () => unknown): string | undefined {
    try {
      call();
      return undefined;
    } catch (error) {
      // Only what Glyph refused is an answer. Anything else is a mistake in the code on the board.
      if (!(error instanceof root.GlyphError)) throw error;
      return `${error.name}: ${error.message}`;
    }
  },
  /** One glyph of a text as a path, at the size it is set. */
  outline: (text: Outlined, index: number, size: number) =>
    path((pen) => {
      for (const contour of text.glyphs().outlineAt(index)) {
        contour.forEach(([x0, y0, cx, cy, x, y, straight], at) => {
          if (at === 0) pen.moveTo(x0 * size, y0 * size);
          if (straight) pen.lineTo(x * size, y * size);
          else pen.quadTo(cx * size, cy * size, x * size, y * size);
        });
        pen.close();
      }
    }),
};

type Text = ReturnType<typeof handle.createText>;
interface Mounted {
  type: string;
  key: string;
  /** What it adds to the drawing: shapes hang from one tree, type from another, each painted in its own order. */
  ink: Object3D | undefined;
  type3: Object3D | undefined;
  node: unknown;
  children: Mounted[];
  given: string;
  /** What a snippet holds of it. */
  held: object | undefined;
  /** The letters taken apart, kept while the text they came from says the same. */
  apart?: { readonly from: string; readonly letters: Glyphs } | undefined;
}
type Props = Readonly<Record<string, unknown>>;
type Frame = (time: number) => void;
type Point = (at: { readonly x: number; readonly y: number }) => void;
const TEXT_PROPS = ['style', 'layout', 'constraints', 'flow', 'pixelSnapping', 'rasterPixelRatio'] as const;
const OWN = new Set(['position', 'rotation', 'scale', 'visible', 'castShadow', 'ref', 'key', 'children']);

/** What a value comes to as text, with a number for each thing that is not plain data: to tell whether it changed. */
const plain = (value: unknown): string =>
  JSON.stringify(value, (_, one: unknown) => {
    if (one === undefined) return '\u0000';
    if (typeof one === 'function' || opaque.has(one as object)) return `#${idOf(one as object)}`;
    if (typeof one !== 'object' || one === null || Array.isArray(one)) return one;
    const kind = Object.getPrototypeOf(one) as unknown;
    return kind === Object.prototype || kind === null ? one : `#${idOf(one)}`;
  }) ?? '';
const ids = new WeakMap<object, number>();
let made = 0;
const idOf = (one: object): number => {
  if (!ids.has(one)) ids.set(one, (made += 1));
  return ids.get(one)!;
};
/** Fonts look like plain data and point at themselves. */
const opaque = new WeakSet<object>();

const place = (object: Object3D | undefined, props: Record<string, unknown>): void => {
  if (object === undefined) return;
  const [x = 0, y = 0, z = 0] = (props['position'] as number[] | undefined) ?? [];
  object.position.set(x, y, z);
  const [a = 0, b = 0, c = 0] = (props['rotation'] as number[] | undefined) ?? [];
  object.rotation.set(a, b, c);
  const scale = props['scale'] ?? 1;
  if (typeof scale === 'number') object.scale.setScalar(scale);
  else object.scale.fromArray(scale as [number, number, number]);
  object.visible = props['visible'] !== false;
};

/** Draws what a snippet makes and keeps it in step: what stays the same is left alone, what changes is only set. */
export class Stage {
  error: { readonly message: string; readonly at: number } | undefined;
  readonly #ink: Group;
  readonly #type: Group;
  readonly #scope: Scope;
  readonly #shades = new Shades();
  #program: Program | undefined;
  #mounted: Mounted[] = [];
  #waiting = false;
  /** Whether what it waited for has come, so that it can be drawn now. */
  due = false;
  #held = 0;
  /** Code that makes objects runs once, and after that only its `frame` and `onPointerMove` do. */
  #fresh = true;
  #frame: Frame | undefined;
  #point: Point | undefined;
  #pointed = '';
  readonly pointer = new Vector3(7, -4, 0);

  constructor(ink: Group, type: Group, scope: Scope) {
    for (const face of Object.values(faces)) opaque.add(face);
    this.#ink = ink;
    this.#type = type;
    this.#scope = { ...this.#shades.names, ...globals, ...faces, ...scope };
  }

  load(source: string): void {
    try {
      this.#program = compile(source);
      this.#fresh = true;
      this.draw(0);
    } catch (error) {
      this.#fail(error);
    }
  }

  /** How many things it has on show. */
  get drawn(): number {
    return this.#mounted.length;
  }
  get moves(): boolean {
    return this.#program?.usesTime === true;
  }

  draw(time: number): void {
    if (this.#program === undefined || this.#waiting) return;
    this.due = false;
    // Every run starts from the names it is given, so nothing leaks from one to the next.
    const scope: Scope = Object.assign(Object.create(null) as Scope, this.#scope, {
      time,
      pointer: { x: this.pointer.x, y: -this.pointer.y },
    });
    for (const name of RARE_FONTS)
      if (rare[name] === undefined) onceFetched(scope, name);
      else opaque.add((scope[name] = rare[name]!));
    // The name of the visitor's file is not for code an agent may have written.
    const { part, said, fonts, names, text } = baked();
    scope['baked'] = { part, said, fonts, names, text };
    for (const font of fonts) opaque.add(font);
    this.#shades.start();
    try {
      const program = this.#program;
      if (program.imperative) {
        if (this.#fresh) this.#build(program, scope);
        begin();
        this.#frame?.(time);
        const at = { x: this.pointer.x, y: -this.pointer.y };
        const pointed = `${at.x} ${at.y}`;
        if (pointed !== this.#pointed) this.#point?.(at);
        this.#pointed = pointed;
        this.error = undefined;
        return;
      }
      this.#mounted = this.#match(this.#mounted, (draw) => program.run(scope, draw), this.#ink, this.#type, scope);
      this.error = undefined;
    } catch (error) {
      if (error instanceof Pending) {
        this.#waiting = true;
        void error.promise.then(() => {
          this.#waiting = false;
          this.due = true;
        });
      } else this.#fail(error);
    }
  }

  #fail(error: unknown): void {
    this.error = {
      message: error instanceof Error ? error.message : String(error),
      at: error instanceof SnippetError ? error.at : 0,
    };
  }

  /** Runs code that makes its objects itself, on the ones the last run of it left. */
  #build(program: Program, scope: Scope): void {
    const spare = this.#mounted;
    const now: Mounted[] = [];
    this.#frame = this.#point = undefined;
    this.#pointed = '';
    const take = (type: string, props: Props): object => {
      const kept = settled(type, props);
      const found = spare.findIndex((one) => one.type === type && (kept === undefined || one.given === kept));
      const element: Element = { type, props, children: [] };
      const made =
        (found < 0 ? undefined : spare.splice(found, 1)[0]) ?? this.#make(element, '', this.#ink, this.#type);
      now.push(made);
      place(made.ink, {});
      place(made.type3, {});
      // Nothing shows until it is added.
      for (const object of [made.ink, made.type3, made.apart?.letters]) object?.removeFromParent();
      return this.#hold(made, props);
    };
    const given = (value: unknown): Props => {
      if (typeof value !== 'object' || value === null) throw new SnippetError('this takes an object of options', 0);
      return value as Props;
    };
    const kind = (type: string) =>
      function (options: unknown = {}): object {
        return take(type, type === 'Svg' ? { source: options } : given(options));
      };
    Object.assign(scope, {
      scene: { add: (...all: object[]) => all.forEach((one) => join(one, this.#ink, this.#type)) },
      three: {
        createText: (options: unknown) => take('Text', given(options)),
        createTextGroup: (options: unknown = {}) => take('TextGroup', given(options)),
      },
      Shape: kind('Shape'),
      ShapeGroup: kind('ShapeGroup'),
      Svg: kind('Svg'),
      Group: kind('group'),
      time: Shades.time,
      DirectionalLight: kind('directionalLight'),
    });
    try {
      program.run(scope, () => undefined);
    } finally {
      this.#mounted = [...now, ...spare];
    }
    this.#mounted = now;
    for (const one of spare) this.#drop(one);
    this.#fresh = false;
    const { frame, onPointerMove } = scope;
    if (typeof frame === 'function') this.#frame = frame as Frame;
    if (typeof onPointerMove === 'function') this.#point = onPointerMove as Point;
  }

  /** What a snippet is given of a text or a shape: what it may read, and what it may change, and nothing it hangs from. */
  #hold(made: Mounted, first: Props): object {
    let props = first;
    const write = (): void => {
      if (made.type === 'Text') this.#write(made, props, props['text']);
      else if (made.type === 'Shape') this.#style(made, props);
    };
    write();
    const objects = [made.ink, made.type3].filter((one) => one !== undefined);
    const held: Record<string, unknown> = {
      set(changes: Props) {
        props = { ...props, ...changes };
        write();
      },
      position: triple(objects, 'position'),
      rotation: triple(objects, 'rotation'),
      scale: triple(objects, 'scale'),
    };
    if (made.type === 'directionalLight')
      held['position'] = { set: (x: number, _y: number, z: number) => turnSun(x, z) };
    const flag = (name: string, set: (value: boolean) => void, value: boolean): void =>
      void Object.defineProperty(held, name, {
        enumerable: true,
        get: () => value,
        set(next: unknown) {
          value = next === true;
          set(value);
        },
      });
    flag('visible', (value) => objects.forEach((one) => (one.visible = value)), true);
    flag('castShadow', (value) => objects.forEach((one) => (one.castShadow = value)), made.type === 'Shape');
    if (made.type === 'Text') {
      const text = made.node as Text;
      text.castShadow = false;
      text.renderOrder = 0;
      Object.assign(held, reading(text), {
        split: () => [apart(made)],
        replace: (from: number, to: number, words: unknown) => {
          text.replace(from, to, words as string);
          props = { ...props, text: text.text };
          made.given = given(props, props['text']);
        },
        quaternion: { copy: () => face(text) },
      });
      Object.defineProperty(held, 'text', {
        enumerable: true,
        get: () => text.text,
        set: (value: unknown) => (held['set'] as (changes: Props) => void)({ text: value }),
      });
      for (const name of ['style', 'layout', 'constraints', 'onLayout'])
        Object.defineProperty(held, name, {
          enumerable: true,
          get: () => props[name],
          set: (value: unknown) => (held['set'] as (changes: Props) => void)({ [name]: value }),
        });
      Object.defineProperty(held, 'renderOrder', {
        enumerable: true,
        get: () => text.renderOrder,
        set: (value: unknown) => (text.renderOrder = Number(value)),
      });
    }
    if (made.type === 'ShapeGroup' || made.type === 'TextGroup' || made.type === 'group')
      held['add'] = (...all: object[]) => all.forEach((one) => join(one, made.ink!, made.type3!));
    open.add(held);
    of.set(held, made);
    return held;
  }

  /** Draws what `each` hands over, one at a time, on what is already there of the same kind, and drops the rest. */
  #match(
    before: Mounted[],
    each: (draw: (element: Element) => void) => void,
    ink: Object3D,
    type: Object3D,
    scope: Scope,
  ): Mounted[] {
    const spare = [...before];
    const now: Mounted[] = [];
    each((element) => {
      const key = String(element.props['key'] ?? now.length);
      const kept = settled(element.type, element.props);
      const found = spare.findIndex(
        (one) => one.type === element.type && one.key === key && (kept === undefined || one.given === kept),
      );
      const made = (found < 0 ? undefined : spare.splice(found, 1)[0]) ?? this.#make(element, key, ink, type);
      if (found < 0) before.push(made);
      now.push(made);
      this.#update(made, element, scope);
    });
    for (const one of spare) this.#drop(one);
    return now;
  }

  #make(element: Element, key: string, ink: Object3D, type: Object3D): Mounted {
    const { type: name, props } = element;
    if (this.#held > MOST) throw new SnippetError(`a drawing here holds ${MOST} things at most`, 0);
    this.#held += 1;
    const made: Mounted = {
      type: name,
      key,
      ink: undefined,
      type3: undefined,
      node: undefined,
      children: [],
      given: '',
      held: undefined,
    };
    if (name === 'Text') {
      const text = handle.createText({ font: fontOf(props), text: ' ', style: { color: '#fef8f4' } } as never);
      made.node = made.type3 = text;
      type.add(text);
    } else if (name === 'TextGroup') {
      const { batching, material, renderOrder } = props as never;
      const group = handle.createTextGroup({
        batching,
        renderOrder: renderOrder ?? 7,
        ...(material ? { material } : {}),
      });
      made.node = made.type3 = group;
      type.add(group);
      ink.add((made.ink = new Group()));
    } else if (name === 'Shape') {
      if (props['path'] === undefined) throw new SnippetError('<Shape> needs a path', 0);
      made.node = made.ink = shape(ink as Group, { ...shapeProps(props) });
    } else if (name === 'Svg') {
      const svg = new Svg(String(props['src'] ?? props['source']), { material: matte, currentColor: WHITE });
      svg.traverse((object) => void (object.renderOrder = orderOf(ink)));
      made.node = made.ink = svg;
      ink.add(svg);
    } else if (name === 'ShapeGroup' || name === 'group' || name === '') {
      ink.add((made.ink = name === 'ShapeGroup' ? new ShapeGroup() : new Group()));
      type.add((made.type3 = new Group()));
    } else if (name === 'primitive') {
      const object = props['object'];
      if (!(object instanceof Object3D)) throw new SnippetError('<primitive> needs an object', 0);
      made.node = made.type3 = object;
      type.add(object);
    } else if (name === 'directionalLight') made.node = new DirectionalLight();
    else throw new SnippetError(`<${name}> cannot be drawn here`, 0);
    made.given = settled(name, props) ?? '';
    return made;
  }

  #update(made: Mounted, { props, children }: Element, scope: Scope): void {
    if (typeof props['ref'] === 'string') scope[props['ref']] = made.held ??= reading(made.node as Text);
    place(made.ink, props);
    place(made.type3, props);
    if (made.type === 'directionalLight') {
      const [x = -28, , z = 60] = (props['position'] as number[] | undefined) ?? [];
      turnSun(x, z);
      return;
    }
    if (made.type === 'Text') {
      const words = children.map((child) => (child as () => unknown)()).flat();
      this.#write(
        made,
        props,
        words.length === 1 && typeof words[0] === 'object' && words[0] !== null ? words[0] : words.join(''),
      );
      (made.node as Text).castShadow = props['castShadow'] === true;
      return;
    }
    if (made.type === 'Shape') {
      this.#style(made, props);
      (made.node as Shape).castShadow = props['castShadow'] !== false;
    }
    const inner = (draw: (element: Element) => void): void => {
      for (const child of children)
        for (const one of [(child as () => unknown)()].flat(3)) if (isElement(one)) draw(one);
    };
    made.children = this.#match(made.children, inner, made.ink ?? this.#ink, made.type3 ?? this.#type, scope);
  }

  #drop(one: Mounted): void {
    this.#held -= drop(one);
  }

  #write(made: Mounted, props: Props, content: unknown): void {
    const text = made.node as Text;
    const now = given(props, content);
    if (now !== made.given) {
      made.given = now;
      const update: Record<string, unknown> = { text: content === '' || content === undefined ? ' ' : content };
      for (const name of TEXT_PROPS) if (props[name] !== undefined) update[name] = props[name];
      update['style'] = [{ color: '#fef8f4', fontSize: 1 }, props['style']];
      update['font'] = fontOf(props);
      text.set(update as never);
    }
    if (props['material'] !== undefined && text.material !== props['material'])
      text.material = props['material'] as never;
    const told = props['onLayout'];
    if (typeof told === 'function')
      text.onLayout = (_, layout) => {
        begin();
        try {
          (told as (...all: unknown[]) => void)(made.held, layout);
        } catch (error) {
          this.#fail(error);
        }
      };
    else if (text.onLayout !== undefined) text.onLayout = undefined;
  }
  #style(made: Mounted, props: Props): void {
    const given = plain(shapeProps(props));
    if (given === made.given) return;
    made.given = given;
    (made.node as Shape).set(shapeProps(props));
  }

  dispose(): void {
    sun.angle = undefined;
    for (const one of this.#mounted) this.#drop(one);
    this.#mounted = [];
  }
}

/** A font that is fetched the first time code names it. Code may still use the name for something of its own. */
const onceFetched = (scope: Scope, name: (typeof RARE_FONTS)[number]): void =>
  void Object.defineProperty(scope, name, {
    configurable: true,
    get() {
      throw new Pending(fetchFont(name).then(() => opaque.add(rare[name]!)));
    },
    set(this: object, value: unknown) {
      Object.defineProperty(this, name, { configurable: true, enumerable: true, writable: true, value });
    },
  });

const of = new WeakMap<object, Mounted>();
/** Hangs what a snippet made under the two trees it is drawn from. */
function join(one: object, ink: Object3D, type: Object3D): void {
  const made = of.get(one);
  if (made === undefined) throw new SnippetError('only what was made here can be added', 0);
  if (made.type === 'directionalLight') return;
  if (made.ink !== undefined) ink.add(made.ink);
  if (made.type3 !== undefined && made.type3 !== made.ink) type.add(made.type3);
}
/** What cannot be changed once it is made, so another needs another object. */
const settled = (type: string, props: Props): string | undefined =>
  type === 'TextGroup'
    ? plain([props['batching'], props['renderOrder'], props['material']])
    : type === 'Svg'
      ? plain(props['src'] ?? props['source'])
      : undefined;
const turnSun = (x: number, z: number): void => void (sun.angle = 90 + (Math.atan2(x, z) * 180) / Math.PI);
const triple = (objects: readonly Object3D[], which: 'position' | 'rotation' | 'scale'): object => {
  const first = objects[0]?.[which];
  const all = (x: number, y: number, z: number): void => objects.forEach((one) => void one[which].set(x, y, z));
  const made: Record<string, unknown> = {
    set: (x = 0, y = 0, z = 0) => all(Number(x), Number(y), Number(z)),
    ...(which === 'scale' ? { setScalar: (x: number) => all(Number(x), Number(x), Number(x)) } : {}),
  };
  for (const axis of ['x', 'y', 'z'] as const)
    Object.defineProperty(made, axis, {
      enumerable: true,
      get: () => first?.[axis] ?? 0,
      set: (value: unknown) => objects.forEach((one) => (one[which][axis] = Number(value))),
    });
  open.add(made);
  return made;
};
const given = (props: Props, content: unknown): string =>
  plain([content, ...TEXT_PROPS.map((name) => props[name]), plain(props['font'])]);

const real = new WeakMap<object, Matrix4>();
/** What a snippet is given of a matrix: enough to say where a letter goes. */
function matrixOf(matrix: Matrix4): object {
  const other = (one: unknown): Matrix4 => {
    const found = real.get(one as object);
    if (found === undefined) throw new SnippetError('this takes a Matrix4', 0);
    return found;
  };
  const held: Record<string, unknown> = {};
  const say = (name: string, act: (...given: number[]) => unknown): void =>
    void (held[name] = (...all: unknown[]) => (act(...all.map(Number)), held));
  say('makeTranslation', (x, y, z) => matrix.makeTranslation(x!, y!, z!));
  say('makeScale', (x, y, z) => matrix.makeScale(x!, y!, z!));
  say('makeRotationX', (angle) => matrix.makeRotationX(angle!));
  say('makeRotationY', (angle) => matrix.makeRotationY(angle!));
  say('makeRotationZ', (angle) => matrix.makeRotationZ(angle!));
  say('setPosition', (x, y, z) => matrix.setPosition(x!, y!, z!));
  held['multiply'] = (one: unknown) => (matrix.multiply(other(one)), held);
  held['copy'] = (one: unknown) => (matrix.copy(other(one)), held);
  real.set(held, matrix);
  return held;
}
/** Takes a text apart into letters, and hands out what places them and nothing they hang from. */
function apart(made: Mounted): object {
  const text = made.node as Text;
  if (made.apart === undefined || made.apart.from !== made.given) {
    made.apart?.letters.dispose();
    made.apart?.letters.removeFromParent();
    const [letters, lines] = text.split();
    lines?.dispose();
    made.apart = { from: made.given, letters: letters as Glyphs };
  }
  const { letters } = made.apart;
  letters.position.copy(text.position);
  letters.rotation.copy(text.rotation);
  letters.scale.copy(text.scale);
  letters.visible = true;
  const measurements = letters.measurements.map(({ index, drawnOrigin: { x, y, z }, originalMatrix }) => {
    letters.setMatrixAt(index, originalMatrix);
    return { index, drawnOrigin: { x, y, z } };
  });
  const held: Record<string, unknown> = {
    count: letters.count,
    measurements,
    glyphAt: (index: number) => letters.glyphAt(index),
    setMatrixAt: (index: number, matrix: object) => {
      const given = real.get(matrix);
      if (given === undefined) throw new SnippetError('setMatrixAt takes a Matrix4', 0);
      letters.setMatrixAt(index, given);
    },
    position: triple([letters], 'position'),
    rotation: triple([letters], 'rotation'),
    scale: triple([letters], 'scale'),
  };
  of.set(held, { ...made, type: 'Glyphs', ink: undefined, type3: letters, node: letters });
  return held;
}
const looking = new Quaternion();
/** Turns something to face whoever looks, however the page it hangs from is turned. */
function face(object: Object3D): void {
  const [seen] = _roots.values();
  const camera = (seen?.store.getState() as { camera?: Camera } | undefined)?.camera;
  if (camera === undefined || object.parent === null) return;
  object.parent.getWorldQuaternion(looking).invert();
  object.quaternion.copy(looking.multiply(camera.quaternion));
}
/** Everything a snippet may ask of a text. */
const READS = ['glyphs', 'measure', 'caret', 'hitTest', 'move', 'boundary', 'rangeRects', 'readGlyphs'] as const;
const reading = (text: Text): Record<string, unknown> =>
  Object.fromEntries(
    READS.map((name) => [name, (...given: unknown[]) => (text[name] as (...all: unknown[]) => unknown)(...given)]),
  );

const orderOf = (object: Object3D | null): number => {
  for (let above = object; above !== null; above = above.parent)
    if (above.userData['order'] !== undefined) return above.userData['order'] as number;
  return 0;
};
const fontOf = (props: Readonly<Record<string, unknown>>): unknown => props['font'] ?? faces.inter;
const shapeProps = (props: Readonly<Record<string, unknown>>): ShapeProperties =>
  ({
    material: foil,
    ...Object.fromEntries(Object.entries(props).filter(([name]) => !OWN.has(name))),
  }) as unknown as ShapeProperties;

/** Takes it down with all below it, and says how many that was. */
function drop(one: Mounted): number {
  one.apart?.letters.removeFromParent();
  one.apart?.letters.dispose();
  const below = one.children.reduce((sum, child) => sum + drop(child), 1);
  for (const object of new Set([one.ink, one.type3])) {
    object?.removeFromParent();
    if (object instanceof Shape) object.dispose();
    else if (object instanceof Svg) object.shapes.forEach((part) => part.dispose());
    else if (one.type !== 'primitive') (object as { dispose?: () => void } | undefined)?.dispose?.();
  }
  return below;
}
