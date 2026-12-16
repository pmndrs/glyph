/** `@pixi/react` integration: Glyph text as a component under any PixiJS 3D node. */
import '@pixi/react/3d';

import { Container3D } from '@pixi/3d';
import { extend, type PixiReactElementProps } from '@pixi/react';
import {
  Component,
  Suspense,
  createContext,
  createElement,
  forwardRef,
  use,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
  type Ref,
} from 'react';

import { namedFontFaces } from '../config/font-face-leases.js';
import type { RasterFormatMetadata } from '../config/raster-format.js';
import {
  resolveFontFace,
  type FontFace,
  type FontFaceConfig,
  type FontFaceSelection,
  type FontFaceSource,
} from '../font-face.js';
import type { FontSelectionInputRaster } from '../loaded-font.js';
import type { FormattedText, TextInput } from '../formatted-text.js';
import { glyph } from '../glyph.js';
import { declareProviderFontFaces, sameProviderFontFaceTable } from '../internal/provider-font-faces.js';
import { GlyphFontError } from '../loader.js';

import { Pixi3DConfig, type Pixi3DHandle, type Pixi3DRoot } from './config.js';
import type { Pixi3DFontSelection, Pixi3DText, Pixi3DTextOptions, Pixi3DTextUpdate } from './text.js';

export {
  useBitmap,
  useFont,
  useMsdf,
  useSlug,
  type UseBitmap,
  type UseFont,
  type UseMsdf,
  type UseSlug,
} from './react/fonts.js';

extend({ Container3D });

type Container3DProps = Omit<PixiReactElementProps<typeof Container3D>, 'children' | 'ref'>;

type PlainChild = string | number | null | false | undefined | readonly PlainChild[];

/** Plain content, or one formatted text from `txt`. Strings and numbers of one JSX body are joined. */
export type Pixi3DReactTextChild<Selection extends Pixi3DFontSelection = Pixi3DFontSelection> =
  | PlainChild
  | FormattedText<FontSelectionInputRaster<Selection>>;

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
     * A font face in the format to draw, a font stack naming faces, or a family name: an alias of the nearest
     * {@link GlyphProvider}'s `fontFaces`, else a live FontFace family. A name neither defines throws a
     * `GlyphFontError`. The component suspends until every face it names, here or in a span of its formatted text, has
     * loaded. A failed load stays failed until the application's own `font.load()` succeeds.
     */
    readonly font: Selection | (Pixi3DFontSelection extends Selection ? string : never);
    readonly children?: Pixi3DReactTextChild<Selection>;
    /** The retained text while it is shown: measure, hit-test and edit through it. */
    readonly ref?: Ref<Pixi3DText<Selection>>;
  };

/** One entry of {@link GlyphProviderProps.fontFaces}: a source, a source with its format, or a FontFace to borrow. */
export type GlyphProviderFontFace =
  | FontFaceSource
  | FontFace
  | Readonly<{ src: FontFaceSource; format?: FontFaceConfig['format'] }>;

export interface GlyphProviderProps {
  /**
   * The handle or root descendant texts draw through, or the name of a root of this entry's default handle. Left out,
   * they draw through the default handle, as texts with no provider do.
   */
  readonly handle?: Pixi3DHandle | Pixi3DRoot | string;
  /**
   * Family aliases a descendant `Text` names as its `font`. A source or `{ src, format }` declares a FontFace the
   * provider disposes when it unmounts; a FontFace is borrowed. An alias shadows a global family of the same name.
   */
  readonly fontFaces?: Readonly<Record<string, GlyphProviderFontFace>>;
  /** Shown while descendants suspend on a font. Given, or with `fontFaces`, the provider is a Suspense boundary. */
  readonly fallback?: ReactNode;
  /** Render recoverable Glyph font failures. Call dismiss only after repairing the underlying failure. */
  readonly errorFallback?: ReactNode | ((error: GlyphFontError, dismiss: () => void) => ReactNode);
  readonly children?: ReactNode;
}

interface GlyphReactContext {
  readonly root: Pixi3DRoot;
  readonly fontFaces: ReadonlyMap<string, FontFace>;
}

const GlyphContext = createContext<GlyphReactContext | undefined>(undefined);
const emptyFontFaces: ReadonlyMap<string, FontFace> = new Map();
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
 * Selects the handle or root that descendant {@link Text} components draw through, and the font names they may use.
 * Without a provider, or without `handle`, texts draw through a default handle with `Pixi3DConfig`, and suspend while
 * `glyph.init()` runs. The default handle and its named roots live as long as the page. `handle` and `fontFaces` are
 * immutable: remount the provider to replace them. A nested provider replaces the outer one's handle and aliases.
 */
export function GlyphProvider({
  handle,
  fontFaces,
  fallback,
  errorFallback,
  children,
}: GlyphProviderProps): ReactElement {
  const [initial] = useState(() => ({ handle, fontFaces }));
  if (handle !== initial.handle || !sameProviderFontFaceTable(fontFaces, initial.fontFaces)) {
    throw new Error('GlyphProvider handle and fontFaces are immutable; remount the provider to replace them');
  }
  const root =
    handle === undefined ? use(defaultHandle()) : typeof handle === 'string' ? use(defaultHandle())(handle) : handle;
  if (root.disposed) throw new Error('GlyphProvider cannot draw through a disposed PixiJS 3D handle or root');
  const [faces] = useState(() => providerFontFaces(fontFaces));
  const context = useMemo<GlyphReactContext>(() => Object.freeze({ root, fontFaces: faces.byName }), [faces, root]);
  // Passive, as a `Text` is: a Suspense boundary that hides the provider keeps the faces its texts draw.
  useEffect(() => faces.retain(), [faces]);

  let content: ReactNode = createElement(GlyphContext, { value: context }, children);
  if (fontFaces !== undefined || fallback !== undefined) {
    content = createElement(Suspense, { fallback: fallback ?? null }, content);
  }
  if (errorFallback !== undefined) {
    content = createElement(GlyphFontErrorBoundary, { fallback: errorFallback }, content);
  }
  return content as ReactElement;
}

interface ProviderFontFaces {
  readonly byName: ReadonlyMap<string, FontFace>;
  readonly disposed: boolean;
  retain(): () => void;
}

const noProviderFontFaces: ProviderFontFaces = {
  byName: emptyFontFaces,
  disposed: false,
  retain: () => () => undefined,
};
const providerFontFaceCache = new WeakMap<Readonly<Record<string, GlyphProviderFontFace>>, ProviderFontFaces>();
// A render React abandons before it commits never retains its faces; the table's collection disposes them.
const providerFontFaceFinalizer = new FinalizationRegistry<readonly FontFace[]>((owned) => {
  for (const face of owned) face.dispose();
});

/** One declaration per table object, so StrictMode's second render and a remount reuse the faces. */
function providerFontFaces(table: GlyphProviderProps['fontFaces']): ProviderFontFaces {
  if (table === undefined) return noProviderFontFaces;
  const existing = providerFontFaceCache.get(table);
  if (existing !== undefined && !existing.disposed) return existing;
  const { byName, owned } = declareProviderFontFaces(table);
  let references = 0;
  let releaseRevision = 0;
  let disposed = false;
  providerFontFaceFinalizer.register(table, owned, byName);
  const resource: ProviderFontFaces = Object.freeze({
    byName,
    get disposed(): boolean {
      return disposed;
    },
    retain(): () => void {
      if (disposed) throw new Error('GlyphProvider cannot retain disposed fontFaces');
      references += 1;
      releaseRevision += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        references -= 1;
        const revision = ++releaseRevision;
        // StrictMode's effect replay retains again before this runs.
        queueMicrotask(() => {
          if (references !== 0 || releaseRevision !== revision || disposed) return;
          disposed = true;
          providerFontFaceFinalizer.unregister(byName);
          for (const face of owned) face.dispose();
        });
      };
    },
  });
  providerFontFaceCache.set(table, resource);
  return resource;
}

interface GlyphFontErrorBoundaryProps {
  readonly fallback: ReactNode | ((error: GlyphFontError, dismiss: () => void) => ReactNode);
  readonly children?: ReactNode;
}

/** Renders `fallback` for a `GlyphFontError` below it and passes every other error on. */
class GlyphFontErrorBoundary extends Component<GlyphFontErrorBoundaryProps, { readonly error: unknown }> {
  override state: { readonly error: unknown } = { error: undefined };

  readonly #dismiss = (): void => {
    this.setState({ error: undefined });
  };

  static getDerivedStateFromError(error: unknown): { readonly error: unknown } {
    return { error };
  }

  override render(): ReactNode {
    const { error } = this.state;
    if (error === undefined) return this.props.children;
    if (!(error instanceof GlyphFontError)) throw error;
    return typeof this.props.fallback === 'function' ? this.props.fallback(error, this.#dismiss) : this.props.fallback;
  }
}

/** The face a `font` prop names: a provider alias, else a live FontFace family. */
function selectedFont(
  font: Pixi3DFontSelection | string,
  fontFaces: ReadonlyMap<string, FontFace>,
): Pixi3DFontSelection {
  if (typeof font !== 'string') return font;
  const face = fontFaces.get(font) ?? resolveFontFace(font);
  if (face === undefined) {
    throw new GlyphFontError('FONT_FACE_NOT_FOUND', `FontFace ${JSON.stringify(font)} is not defined`);
  }
  // A face of a format the handle does not draw is refused by `createText()`, naming the font.
  return face as Pixi3DFontSelection;
}

const fontLoads = new WeakMap<FontFaceSelection, Promise<unknown>>();

/** One promise per font face: `use` needs the same thenable on every render of a suspended component. */
function fontLoad(font: FontFaceSelection): Promise<unknown> {
  let load = fontLoads.get(font);
  if (load === undefined) {
    load = font.load();
    fontLoads.set(font, load);
  }
  return load;
}

const optionKeys = [
  'font',
  'text',
  'style',
  'layout',
  'constraints',
  'flow',
  'rasterPixelRatio',
  'material',
  'pixelSnapping',
  'cullable',
  'receiveShadow',
] as const;
function textOf(children: Pixi3DReactTextChild): TextInput<FontSelectionInputRaster<Pixi3DFontSelection>> {
  if (isPlain(children)) return joined(children);
  return children;
}

/** The faces a text names in its font and in its spans' fonts. */
function textFontFaces<Format extends RasterFormatMetadata>(
  font: Pixi3DFontSelection,
  text: TextInput<Format>,
): readonly FontFaceSelection[] {
  const faces = namedFontFaces(font);
  if (typeof text === 'string' || text.spans.every((span) => span.font === undefined)) return faces;
  return [...faces, ...text.spans.flatMap((span) => namedFontFaces(span.font))];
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

/** One text for one root, with the options it last received. Effects drive it; a render reads only `key`. */
interface TextOwner {
  /** Distinct per owner: a new owner mounts a new holder. */
  readonly key: string;
  /** Ref callback of the holder. */
  readonly hold: (holder: Container3D | null) => void;
  /** Builds the text under the holder, or writes the options that changed since the last call. */
  sync(desired: Pixi3DTextOptions): void;
  text(): Pixi3DText | null;
  destroy(): void;
}

let nextOwner = 1;

function createTextOwner(root: Pixi3DRoot): TextOwner {
  let holder: Container3D | null = null;
  let text: Pixi3DText | undefined;
  let applied: Pixi3DTextOptions | undefined;
  return {
    key: String(nextOwner++),
    hold(next) {
      holder = next;
    },
    sync(desired) {
      if (holder === null) return;
      if (text === undefined || applied === undefined) {
        text = root.createText(desired);
        applied = desired;
        holder.addChild(text);
        return;
      }
      if (text.parent !== holder) holder.addChild(text);
      if (applied === desired) return;
      const update: Partial<Record<(typeof optionKeys)[number], unknown>> = {};
      for (const key of optionKeys) {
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
    },
  };
}

/**
 * One retained `Pixi3DText` from `createText()`, held by a `Container3D` that takes every prop the text does not.
 * It suspends until its font has loaded, and is published as every `Pixi3DText` is: by the next render after a change.
 * A failed font load or refused input reaches the nearest error boundary inside the Application.
 */
export const Text: TextComponent = forwardRef(function Text(
  properties: Omit<Pixi3DReactTextProps, 'ref'>,
  forwardedRef: Ref<Pixi3DText>,
): ReactElement | null {
  const {
    font: named,
    children,
    style,
    layout,
    constraints,
    flow,
    rasterPixelRatio,
    material,
    pixelSnapping,
    cullable,
    receiveShadow,
    ...container
  } = properties;
  const provided = use(GlyphContext);
  const root = provided?.root ?? use(defaultHandle());
  const font = selectedFont(named, provided?.fontFaces ?? emptyFontFaces);
  const text = textOf(children);
  for (const face of textFontFaces(font, text)) if (!face.isLoaded()) use(fontLoad(face));
  const desired = useMemo<Pixi3DTextOptions<Pixi3DFontSelection>>(
    () => ({
      font,
      text,
      ...(style === undefined ? {} : { style }),
      ...(layout === undefined ? {} : { layout }),
      ...(constraints === undefined ? {} : { constraints }),
      ...(flow === undefined ? {} : { flow }),
      ...(rasterPixelRatio === undefined ? {} : { rasterPixelRatio }),
      ...(material === undefined ? {} : { material }),
      ...(pixelSnapping === undefined ? {} : { pixelSnapping }),
      ...(cullable === undefined ? {} : { cullable }),
      ...(receiveShadow === undefined ? {} : { receiveShadow }),
    }),
    [constraints, cullable, flow, font, layout, material, pixelSnapping, rasterPixelRatio, receiveShadow, style, text],
  );
  const owner = useMemo(() => createTextOwner(root), [root]);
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
  readonly desired: Pixi3DTextOptions;
  readonly container: Omit<Container3DProps, keyof TextOptionProps<Pixi3DFontSelection> | 'font'>;
}): ReactElement {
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
