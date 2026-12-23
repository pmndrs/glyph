/** `@pixi/react` integration: Glyph text as a component under any PixiJS 3D node. */
import '@pixi/react/3d';

import { Container3D } from '@pixi/3d';
import { extend, type PixiReactElementProps } from '@pixi/react';
import {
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
import type { FontFace, FontFaceSelection } from '../font-face.js';
import type { FormattedText, TextInput } from '../formatted-text.js';
import type { ProviderFontFaceDeclaration } from '../internal/provider-font-faces.js';
import {
  emptyFontFaces,
  namedFontFace,
  providerFontFaces,
  useImmutableProvider,
  withProviderBoundaries,
  type DeclaredFontFaces,
} from '../internal/react/provider.js';
import { Attempt } from '../internal/retry.js';
import type { GlyphFontError } from '../loader.js';

import type { Pixi3DHandle, Pixi3DRoot } from './config.js';
import { GlyphContext, defaultHandle, type GlyphReactContext } from './react/context.js';
import type {
  Pixi3DFontInput,
  Pixi3DFontRasterOf,
  Pixi3DFontSelection,
  Pixi3DText,
  Pixi3DTextOptions,
  Pixi3DTextUpdate,
} from './text.js';

export { GlyphErrorBoundary, type GlyphErrorBoundaryProps } from '../internal/react/error-boundaries.js';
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
export type Pixi3DReactTextChild<Selection extends Pixi3DFontInput = Pixi3DFontInput> =
  | PlainChild
  | FormattedText<Pixi3DFontRasterOf<Selection>>;

/** The text options as props: `undefined` reads as the prop left out. */
type TextOptionProps<Selection extends Pixi3DFontInput> = {
  readonly [Key in Exclude<keyof Pixi3DTextOptions<Selection>, 'font' | 'text'>]?:
    | Pixi3DTextOptions<Selection>[Key]
    | undefined;
};

/**
 * Props of {@link Text}. Every other prop is a `Container3D` prop of the node that holds the text: `position`,
 * `rotation`, `visible`, pointer handlers.
 */
export type Pixi3DReactTextProps<Selection extends Pixi3DFontInput = Pixi3DFontInput> = Omit<
  Container3DProps,
  keyof TextOptionProps<Selection> | 'font'
> &
  TextOptionProps<Selection> & {
    /**
     * What `root.createText()` takes: a loaded `Font` or `FontStack` (from `useFont`, say), which stays the caller's;
     * a FontFace selection, or a font stack naming faces; or a family name: an alias of the nearest
     * {@link GlyphProvider}'s `fontFaces`, else a live FontFace family. A name neither defines throws a
     * `GlyphFontError`. The component suspends until every face it names, here or in a span of its formatted text, has
     * loaded. A failed load stays failed until a boundary's `reset`, or the application's own `font.load()`.
     */
    readonly font: Selection;
    readonly children?: Pixi3DReactTextChild<Selection>;
    /** The retained text while it is shown: measure, hit-test and edit through it. */
    readonly ref?: Ref<Pixi3DText<Selection>>;
  };

/** One entry of {@link GlyphProviderProps.fontFaces}: a source, a source with its format, or a FontFace to borrow. */
export type GlyphProviderFontFace = ProviderFontFaceDeclaration;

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
  /** Render recoverable Glyph font failures. `dismiss` renders the children again and loads failed fonts once more. */
  readonly errorFallback?: ReactNode | ((error: GlyphFontError, dismiss: () => void) => ReactNode);
  readonly children?: ReactNode;
}

const declaredFontFaces: DeclaredFontFaces = new WeakMap();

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
  useImmutableProvider(handle, fontFaces);
  const root =
    handle === undefined
      ? use(defaultHandle.load())
      : typeof handle === 'string'
        ? use(defaultHandle.load())(handle)
        : handle;
  if (root.disposed) throw new Error('GlyphProvider cannot draw through a disposed PixiJS 3D handle or root');
  const [faces] = useState(() => providerFontFaces(declaredFontFaces, fontFaces));
  const context = useMemo<GlyphReactContext>(() => Object.freeze({ root, fontFaces: faces.byName }), [faces, root]);
  // Held in both phases. A Suspense boundary that hides the provider ends its layout effects and keeps its texts, and the
  // last other user can leave before this provider's passive effects run.
  useLayoutEffect(() => faces.retain(), [faces]);
  useEffect(() => faces.retain(), [faces]);

  return withProviderBoundaries(createElement(GlyphContext, { value: context }, children), {
    fontFaces,
    fallback,
    errorFallback,
  });
}

/** The face a `font` prop names: a provider alias, else a live FontFace family. */
function selectedFont(
  font: Pixi3DFontInput,
  fontFaces: ReadonlyMap<string, FontFace>,
): Exclude<Pixi3DFontInput, string> {
  if (typeof font !== 'string') return font;
  // A face of a format the handle does not draw is refused by `createText()`, naming the font.
  return namedFontFace(font, fontFaces) as Pixi3DFontSelection;
}

const fontLoads = new WeakMap<FontFaceSelection, Attempt<unknown>>();

/**
 * One promise per font face: `use` needs the same thenable on every render of a suspended component. A failed load
 * keeps it until a retry is requested.
 */
function fontLoad(font: FontFaceSelection): Promise<unknown> {
  let load = fontLoads.get(font);
  if (load === undefined || load.retryRequested) {
    load = new Attempt(font.load());
    fontLoads.set(font, load);
  }
  return load.promise;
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
function textOf(children: Pixi3DReactTextChild): TextInput<Pixi3DFontRasterOf<Pixi3DFontInput>> {
  if (isPlain(children)) return joined(children);
  return children;
}

/** The faces a text names in its font and in its spans' fonts. */
function textFontFaces<Format extends RasterFormatMetadata>(
  font: Pixi3DFontInput,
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
  <const Selection extends Pixi3DFontInput>(props: Pixi3DReactTextProps<Selection>): ReactElement | null;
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
  let refused: Pixi3DTextOptions | undefined;
  return {
    key: String(nextOwner++),
    hold(next) {
      holder = next;
    },
    sync(desired) {
      if (holder === null) return;
      if (text === undefined || applied === undefined) {
        // StrictMode runs the effect of a text shown after a suspension twice, and an error is thrown once.
        if (refused === desired) return;
        refused = desired;
        text = root.createText(desired);
        refused = undefined;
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
  const root = provided?.root ?? use(defaultHandle.load());
  const font = selectedFont(named, provided?.fontFaces ?? emptyFontFaces);
  const text = textOf(children);
  const desired = useMemo<Pixi3DTextOptions>(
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
  // React replays a suspended render from where it stopped: the replay must `use` the same loads in the same order, though
  // a face has loaded since, and may not reach a hook the first pass did not.
  const loading = useMemo(() => textFontFaces(font, text).filter((face) => !face.isLoaded()), [font, text]);
  for (const face of loading) use(fontLoad(face));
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
  readonly container: Omit<Container3DProps, keyof TextOptionProps<Pixi3DFontInput> | 'font'>;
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
