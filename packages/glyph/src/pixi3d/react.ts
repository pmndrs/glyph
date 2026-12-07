/** `@pixi/react` integration: Glyph text as a component under any PixiJS 3D node. */
import '@pixi/react/3d';

import { Container3D } from '@pixi/3d';
import { extend, useApplication, type PixiReactElementProps } from '@pixi/react';
import { UPDATE_PRIORITY, type Ticker } from 'pixi.js';
import {
  createContext,
  createElement,
  forwardRef,
  use,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  type ReactElement,
  type ReactNode,
  type Ref,
} from 'react';

import type { FontFaceRasterOf } from '../font-face.js';
import type { FormattedText, TextInput } from '../formatted-text.js';
import { glyph } from '../glyph.js';

import { Pixi3DConfig, type Pixi3DHandle, type Pixi3DRoot } from './config.js';
import type { Pixi3DFontSelection, Pixi3DText, Pixi3DTextOptions, Pixi3DTextUpdate } from './text.js';

extend({ Container3D });

type Container3DProps = Omit<PixiReactElementProps<typeof Container3D>, 'children' | 'ref'>;

type PlainChild = string | number | null | false | undefined | readonly PlainChild[];

/** Plain content, or one formatted text from `txt`. Strings and numbers of one JSX body are joined. */
export type Pixi3DReactTextChild<Selection extends Pixi3DFontSelection = Pixi3DFontSelection> =
  | PlainChild
  | FormattedText<FontFaceRasterOf<Selection>>;

/** The text options as props: `undefined` reads as the prop left out. */
type TextOptionProps<Selection extends Pixi3DFontSelection> = {
  readonly [Key in Exclude<keyof Pixi3DTextOptions<Selection>, 'font' | 'text'>]?:
    | Pixi3DTextOptions<Selection>[Key]
    | undefined;
};

/**
 * Props of {@link Text}. Every other prop is a `Container3D` prop of the node that holds the text: `position`,
 * `rotation`, `visible`, pointer handlers.
 */
export type Pixi3DReactTextProps<Selection extends Pixi3DFontSelection = Pixi3DFontSelection> = Omit<
  Container3DProps,
  keyof TextOptionProps<Selection> | 'font'
> &
  TextOptionProps<Selection> & {
    /**
     * A font face in the format to draw. The component suspends until it has loaded. A failed load stays failed
     * until the application's own `font.load()` succeeds.
     */
    readonly font: Selection;
    readonly children?: Pixi3DReactTextChild<Selection>;
    /** The retained text while it is shown: measure, hit-test and edit through it. */
    readonly ref?: Ref<Pixi3DText<Selection>>;
  };

export interface GlyphProviderProps {
  /** The handle or root descendant texts draw through, or the name of a root of this entry's default handle. */
  readonly handle: Pixi3DHandle | Pixi3DRoot | string;
  readonly children?: ReactNode;
}

const RootContext = createContext<Pixi3DRoot | undefined>(undefined);
const defaultHandleName = '@pmndrs/glyph/pixi3d/react:default';
let defaultHandleValue: Pixi3DHandle | undefined;
let defaultHandlePromise: Promise<Pixi3DHandle> | undefined;
let defaultHandleReady:
  | (Promise<Pixi3DHandle> & { readonly status: 'fulfilled'; readonly value: Pixi3DHandle })
  | undefined;

function initializedDefaultHandle(): Pixi3DHandle | undefined {
  if (defaultHandleValue?.disposed === true) {
    defaultHandleValue = undefined;
    defaultHandlePromise = undefined;
  }
  if (defaultHandleValue !== undefined) return defaultHandleValue;
  if (!glyph.initialized) return undefined;
  defaultHandleValue = glyph.handle(defaultHandleName, Pixi3DConfig);
  return defaultHandleValue;
}

/**
 * The default handle, after `glyph.init()`. A failed initialization keeps its promise, so every render rethrows it
 * until the application's own `glyph.init()` succeeds.
 */
function defaultHandle(): Promise<Pixi3DHandle> {
  const ready = initializedDefaultHandle();
  if (ready !== undefined) {
    // React's `use` reads a thenable already marked fulfilled synchronously, so a ready handle never suspends.
    if (defaultHandleReady?.value !== ready) {
      defaultHandleReady = Object.assign(Promise.resolve(ready), { status: 'fulfilled', value: ready } as const);
    }
    return defaultHandleReady;
  }
  if (defaultHandlePromise !== undefined) return defaultHandlePromise;
  const pending = glyph.init().then(() => {
    const initialized = initializedDefaultHandle();
    if (initialized === undefined) throw new Error('Glyph initialization completed without an engine');
    return initialized;
  });
  defaultHandlePromise = pending;
  // The replay of a render that suspended on this promise reads the same one, now fulfilled: `use` expects the
  // thenable it suspended on. Registered first, so it runs ahead of React's own reaction.
  void pending.then(
    (value) => {
      if (defaultHandlePromise === pending)
        defaultHandleReady = Object.assign(pending, { status: 'fulfilled', value } as const);
    },
    () => undefined,
  );
  return pending;
}

/**
 * Selects the handle or root that descendant {@link Text} components draw through. Without a provider, texts draw
 * through a default handle with `Pixi3DConfig`, and suspend while `glyph.init()` runs. The default handle and its
 * named roots live as long as the page.
 */
export function GlyphProvider({ handle, children }: GlyphProviderProps): ReactElement {
  const root = typeof handle === 'string' ? use(defaultHandle())(handle) : handle;
  if (root.disposed) throw new Error('GlyphProvider cannot draw through a disposed PixiJS 3D handle or root');
  return createElement(RootContext, { value: root }, children);
}

const fontLoads = new WeakMap<Pixi3DFontSelection, Promise<unknown>>();

/** One promise per font face: `use` needs the same thenable on every render of a suspended component. */
function fontLoad(font: Pixi3DFontSelection): Promise<unknown> {
  let load = fontLoads.get(font);
  if (load === undefined) {
    load = font.load();
    fontLoads.set(font, load);
  }
  return load;
}

const shapedTickers = new WeakMap<Ticker, { count: number }>();
// After `useTick` callbacks at the default priority, ahead of the Application's render at `LOW`.
const shapePriority = UPDATE_PRIORITY.LOW + 1;
const shape = (): void => {
  try {
    glyph.shape();
  } catch (error) {
    // A throw from a Ticker listener skips the frame's render and ends the frame loop. The refused text draws nothing;
    // its failure is reported uncaught, once, and the rest of the scene keeps rendering.
    if (typeof reportError === 'function') reportError(error);
    else
      queueMicrotask(() => {
        throw error;
      });
  }
};

let shapeQueued = false;

/**
 * Shapes once after the commit that destroyed a text. A destroyed text releases its meshes at the next shape, and the
 * last text of an Application takes the ticker's listener with it.
 */
function shapeAfterDestroy(): void {
  if (shapeQueued) return;
  shapeQueued = true;
  queueMicrotask(() => {
    shapeQueued = false;
    shape();
  });
}

/** Shapes once per tick of `ticker` for as long as any text mounted under its Application retains it. */
function retainShape(ticker: Ticker): () => void {
  let retained = shapedTickers.get(ticker);
  if (retained === undefined) {
    retained = { count: 0 };
    shapedTickers.set(ticker, retained);
    ticker.add(shape, undefined, shapePriority);
  }
  const entry = retained;
  entry.count += 1;
  return () => {
    entry.count -= 1;
    if (entry.count > 0) return;
    ticker.remove(shape);
    shapedTickers.delete(ticker);
  };
}

type MutableOptions = Omit<Pixi3DTextOptions, 'material' | 'pixelSnapping'>;
const mutableKeys = ['font', 'text', 'style', 'layout', 'constraints', 'flow', 'rasterPixelRatio'] as const;
function textOf(children: Pixi3DReactTextChild): TextInput<FontFaceRasterOf<Pixi3DFontSelection>> {
  if (isPlain(children)) return joined(children);
  return children;
}

function isPlain(children: Pixi3DReactTextChild): children is PlainChild {
  return typeof children !== 'object' || children === null || Array.isArray(children);
}

function joined(child: PlainChild): string {
  if (child === null || child === undefined || child === false) return '';
  if (typeof child === 'string') return child;
  if (typeof child === 'number') return String(child);
  // A formatted text inside an array has no place in the joined string, and neither has an element.
  if (!Array.isArray(child))
    throw new TypeError('PixiJS 3D Text children must be text, numbers, or one formatted text');
  return child.map(joined).join('');
}

interface TextComponent {
  <const Selection extends Pixi3DFontSelection>(props: Pixi3DReactTextProps<Selection>): ReactElement | null;
}

/**
 * One text for one root, material and snapping choice, with the options it last received. Effects drive it; a render
 * reads only `key`.
 */
interface TextOwner {
  /** Distinct per owner: a new owner mounts a new holder. */
  readonly key: string;
  /** Ref callback of the holder. */
  readonly hold: (holder: Container3D | null) => void;
  /** Builds the text under the holder, or writes the options that changed since the last call. */
  sync(desired: MutableOptions): void;
  text(): Pixi3DText | null;
  destroy(): void;
}

let nextOwner = 1;

function createTextOwner(
  root: Pixi3DRoot,
  material: Pixi3DTextOptions['material'] | undefined,
  pixelSnapping: boolean | undefined,
): TextOwner {
  let holder: Container3D | null = null;
  let text: Pixi3DText | undefined;
  let applied: MutableOptions | undefined;
  return {
    key: String(nextOwner++),
    hold(next) {
      holder = next;
    },
    sync(desired) {
      if (holder === null) return;
      if (text === undefined || applied === undefined) {
        text = root.createText({
          ...desired,
          ...(material === undefined ? {} : { material }),
          ...(pixelSnapping === undefined ? {} : { pixelSnapping }),
        });
        applied = desired;
        holder.addChild(text);
        return;
      }
      if (text.parent !== holder) holder.addChild(text);
      if (applied === desired) return;
      const update: Partial<Record<(typeof mutableKeys)[number], unknown>> = {};
      for (const key of mutableKeys) {
        // A prop a render removed is written as `undefined`, which restores the option's default.
        if (!Object.is(applied[key], desired[key])) update[key] = desired[key];
      }
      if (Object.keys(update).length > 0) text.update(update as Pixi3DTextUpdate);
      applied = desired;
    },
    text: () => text ?? null,
    destroy() {
      if (text === undefined) return;
      text.destroy();
      text = undefined;
      applied = undefined;
      shapeAfterDestroy();
    },
  };
}

/**
 * One retained `Pixi3DText` from `createText()`, held by a `Container3D` that takes every prop the text does not.
 * It suspends until its font has loaded and shapes on its Application's ticker ahead of each render. A failed font
 * load or refused input reaches the nearest error boundary inside the Application. `material` and `pixelSnapping` are
 * fixed at construction: changing either builds a new text.
 */
export const Text: TextComponent = forwardRef(function Text(
  properties: Omit<Pixi3DReactTextProps, 'ref'>,
  forwardedRef: Ref<Pixi3DText>,
): ReactElement | null {
  const { font, children, style, layout, constraints, flow, rasterPixelRatio, material, pixelSnapping, ...container } =
    properties;
  const provided = use(RootContext);
  const root = provided ?? use(defaultHandle());
  if (!font.isLoaded()) use(fontLoad(font));
  const text = textOf(children);
  const desired = useMemo<MutableOptions>(
    () => ({
      font,
      text,
      ...(style === undefined ? {} : { style }),
      ...(layout === undefined ? {} : { layout }),
      ...(constraints === undefined ? {} : { constraints }),
      ...(flow === undefined ? {} : { flow }),
      ...(rasterPixelRatio === undefined ? {} : { rasterPixelRatio }),
    }),
    [constraints, flow, font, layout, rasterPixelRatio, style, text],
  );
  const owner = useMemo(() => createTextOwner(root, material, pixelSnapping), [material, pixelSnapping, root]);
  // The node's layout effects build the text ahead of this one in every commit, so the caller's ref holds the text
  // from the commit that built it, and the next text from the commit that replaced it.
  useImperativeHandle<Pixi3DText | null, Pixi3DText | null>(forwardedRef, () => owner.text(), [owner]);
  return createElement(TextNode, { key: owner.key, owner, desired, container });
}) as TextComponent;

/** The holder and effects of one {@link TextOwner}. */
function TextNode({
  owner,
  desired,
  container,
}: {
  readonly owner: TextOwner;
  readonly desired: MutableOptions;
  readonly container: Omit<Container3DProps, keyof TextOptionProps<Pixi3DFontSelection> | 'font'>;
}): ReactElement {
  const { app, isInitialised } = useApplication();
  const ticker = isInitialised ? (app.ticker as Ticker | undefined) : undefined;
  useLayoutEffect(() => (ticker === undefined ? undefined : retainShape(ticker)), [ticker]);

  // Layout effects stop while a Suspense boundary hides the holder and run again when it shows: the text is kept
  // across that, with its edits and listeners, and receives the options of the render that showed it.
  useLayoutEffect(() => {
    owner.sync(desired);
  }, [desired, owner]);
  // An unmount ends the text. A hidden holder keeps its passive effects, so a Suspense fallback does not.
  useEffect(
    () => () => {
      owner.destroy();
    },
    [owner],
  );

  return createElement('pixiContainer3D', { ...container, ref: owner.hold });
}
