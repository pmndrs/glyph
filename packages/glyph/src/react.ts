import * as fiber from '@react-three/fiber';
import { extend, useStore, useThree, type ThreeElement, type ThreeElements } from '@react-three/fiber';
import {
  createElement,
  forwardRef,
  isValidElement,
  use,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
  type Ref,
} from 'react';
import { clear as clearSuspense, preload as preloadSuspense, suspend } from 'suspend-react';

import {
  isFontFaceSelection,
  type FontFaceSelection,
  type FontFaceFormat,
  type FontFaceRasterOf,
} from './font-face.js';
import { inheritTextSpans, ownTextSpans, type FormattedText, type TextInput } from './formatted-text.js';
import type { Font } from './font.js';
import type { ParagraphLayoutSummary } from './layout.js';
import type { GlyphFontError } from './loader.js';
import { type FontSelectionInput, type FontStack } from './loaded-font.js';
import { namedFontFaces } from './config/font-face-leases.js';
import { assertPropertyList, mergePropertyList } from './property-list.js';
import { applyTextGroupOptions, desiredTextUpdate, textGroupArguments } from './internal/desired-text.js';
import { joinFrameRequests } from './internal/frame-requests.js';
import type { ProviderFontFaceDeclaration } from './internal/provider-font-faces.js';
import {
  namedFontFace,
  providerFontFaces,
  useImmutableProvider,
  withProviderBoundaries,
  type DeclaredFontFaces,
} from './internal/react/provider.js';
import { neverChanges, Retention } from './internal/react/retention.js';
import { Attempt } from './internal/retry.js';
import {
  type Constraints,
  type ParagraphLayout,
  type PropertyList,
  type TextFlow,
  type TextStyle,
} from './text-properties.js';
import type { RasterFormatMetadata } from './config/raster-format.js';
import { threeHandleFonts, threeHandleRoot, threeRootHandle } from './three/internal/handle-access.js';
import {
  Text as ThreeText,
  TextGroup as ThreeTextGroup,
  type StandaloneTextProperties,
  type TextGroupOptions,
  type ThreeHandle,
  type ThreeRoot,
  type ThreeTextMaterial,
} from './three.js';
import {
  GlyphHandleContext,
  assertUsableHandle,
  assertUsableRoot,
  defaultGlyphContext,
  defaultThreeHandle,
  useSelectedGlyphContext,
  type DefaultGlyphContextResource,
  type GlyphReactContext,
  useHold,
} from './react/context.js';
import {
  assertLayoutCallback,
  assertTextProperties,
  markFrameworkScene,
  threeRootHost,
  threeTextConstructionToken,
  updateTextFromFramework,
  type TextSpan as ThreeTextSpanRecord,
  type ThreeRootHost,
} from './three/text.js';

type Object3DProps = Omit<ThreeElements['object3D'], 'children' | 'ref'>;

// Pass-through props are forwarded to a `Text`/`TextGroup` element, not a bare `Object3D`. R3F keeps method
// signatures in element props, so props typed for the base class do not satisfy the subclass element.
type TextElementProps = Omit<ThreeElement<typeof ThreeText>, 'children' | 'ref'>;
type TextGroupElementProps = Omit<ThreeElement<typeof ThreeTextGroup>, 'children' | 'ref'>;

export type R3fTextChild<Technique extends RasterFormatMetadata> =
  | string
  | number
  | null
  | false
  | ReactElement<R3fTextProps<Technique>>
  | readonly R3fTextChild<Technique>[];

type R3fFontSelection<Technique extends RasterFormatMetadata> =
  | FontSelectionInput<Technique>
  | FontFaceSelection<FontFaceFormat<Technique> | undefined>
  | (RasterFormatMetadata extends Technique ? string : never);

type FontSelectionTechnique<Selection> = Selection extends string
  ? RasterFormatMetadata
  : Selection extends Font<infer Technique>
    ? Technique
    : Selection extends FontStack<infer Technique, Font<RasterFormatMetadata> | FontFaceSelection>
      ? Technique
      : Selection extends FontFaceSelection
        ? FontFaceRasterOf<Selection>
        : never;

type InferredTextTechnique<Selection> = [Selection] extends [undefined]
  ? RasterFormatMetadata
  : FontSelectionTechnique<Selection>;

export type R3fTextProps<Technique extends RasterFormatMetadata> = Object3DProps & {
  readonly font?: R3fFontSelection<Technique>;
  readonly children?: R3fTextChild<Technique>;
  /** Text shaping and presentation properties inherited by nested Text spans. */
  readonly style?: PropertyList<TextStyle>;
  /** Paragraph flow properties; nested Text spans cannot set this property. */
  readonly layout?: PropertyList<ParagraphLayout>;
  /** Bounds imposed on this root Text paragraph. */
  readonly constraints?: PropertyList<Constraints>;
  /** Explicit sequential 2D flow regions and exclusions. */
  readonly flow?: TextFlow;
  readonly rasterPixelRatio?: number;
  readonly material?: ThreeTextMaterial;
  readonly pixelSnapping?: boolean;
  /**
   * Called with the Text and what its `measure()` returns, after it is first prepared and whenever that summary
   * changes, before the frame that draws it. Move other objects from it here, imperatively, and the first frame
   * is exact; `setState` from here re-renders after that frame. Writing a layout input of any Text throws.
   */
  readonly onLayout?: ((text: ThreeText<Technique>, layout: ParagraphLayoutSummary) => void) | undefined;
  readonly ref?: Ref<ThreeText<Technique>>;
};

export type R3fTextGroupProps = Object3DProps &
  TextGroupOptions & {
    readonly children?: ReactNode;
    readonly ref?: Ref<ThreeTextGroup>;
  };

type PendingTextSpan = Omit<ThreeTextSpanRecord<RasterFormatMetadata>, 'font'> &
  Readonly<{ font?: FontSelectionInput<RasterFormatMetadata> | FontFaceSelection }>;

interface PendingFlattenedText {
  readonly text: string;
  readonly spans: readonly PendingTextSpan[];
  readonly fontFaces: readonly FontFaceSelection[];
}

/** A span whose font may still be a stack naming FontFaces; the Three Text leases their Fonts when it binds. */
type BoundTextSpan<Technique extends RasterFormatMetadata> = Omit<ThreeTextSpanRecord<Technique>, 'font'> &
  Readonly<{ font?: FontSelectionInput<Technique> }>;

interface FlattenedText<Technique extends RasterFormatMetadata> {
  readonly text: string;
  readonly spans: readonly BoundTextSpan<Technique>[];
}

interface InlineProperties<Technique extends RasterFormatMetadata> {
  readonly font?: R3fFontSelection<Technique>;
  readonly style?: TextStyle;
  readonly material?: ThreeTextMaterial;
}

type DesiredR3fTextProperties<Technique extends RasterFormatMetadata> = Partial<StandaloneTextProperties<Technique>> & {
  readonly font: FontSelectionInput<Technique>;
  readonly text: TextInput<Technique>;
};

type DesiredR3fTextInput<Technique extends RasterFormatMetadata> = Omit<
  Partial<StandaloneTextProperties<Technique>>,
  'font'
> & {
  readonly font?: R3fFontSelection<Technique>;
  readonly text: TextInput<Technique>;
};

interface DesiredR3fTextSource {
  readonly constraints: PropertyList<Constraints>;
  readonly flow: TextFlow | undefined;
  readonly layout: PropertyList<ParagraphLayout>;
  readonly material: ThreeTextMaterial | undefined;
  readonly pixelSnapping: boolean | undefined;
  readonly rasterPixelRatio: number | undefined;
  readonly style: PropertyList<TextStyle>;
}

// Named hosts avoid collisions between R3F entry points' factory counters.
extend({ PmndrsGlyphText: ThreeText, PmndrsGlyphTextGroup: ThreeTextGroup });

/** The part of R3F v10's frame scheduler the adapter uses. */
interface R3fFrameScheduler {
  register(
    callback: () => void,
    options: { readonly id: string; readonly rootId: string; readonly before: string },
  ): () => void;
}
// v10 exports its scheduler; v9 has none (and its roots carry no scheduler id). A named import of a missing export
// fails to link, so the adapter reads it from the namespace, where v9 yields undefined.
const getR3fScheduler = (fiber as { readonly getScheduler?: () => R3fFrameScheduler }).getScheduler;
type R3fRootStore = ReturnType<typeof useStore>;
const rootIds = new WeakMap<ThreeRoot, number>();
const declaredFontFaces: DeclaredFontFaces = new WeakMap();
let nextHandleId = 1;

export { useFont, type UseFont } from './react/fonts.js';
export { GlyphErrorBoundary, type GlyphErrorBoundaryProps } from './internal/react/error-boundaries.js';

export type GlyphProviderFontFace = ProviderFontFaceDeclaration;

export interface GlyphProviderProps {
  /** Select a Three handle/root, or a named root on R3F's built-in default handle. */
  readonly handle?: ThreeHandle | ThreeRoot | string;
  /** Add immutable scoped family aliases from sources, source configs, or existing FontFace declarations. */
  readonly fontFaces?: Readonly<Record<string, GlyphProviderFontFace>>;
  readonly fallback?: ReactNode;
  /** Render recoverable Glyph font failures. `dismiss` renders the children again and loads failed fonts once more. */
  readonly errorFallback?: ReactNode | ((error: GlyphFontError, dismiss: () => void) => ReactNode);
  readonly children?: ReactNode;
}

/** Optional immutable handle override and scoped string-FontFace table for R3F descendants. */
export function GlyphProvider({
  handle,
  fontFaces,
  fallback,
  errorFallback,
  children,
}: GlyphProviderProps): ReactElement {
  const store = useStore();
  useImmutableProvider(handle, fontFaces);
  let selection: Readonly<{ handle: ThreeHandle; root: ThreeRoot }>;
  let defaultResource: DefaultGlyphContextResource | undefined;
  if (handle === undefined) {
    const defaultHandle = use(defaultThreeHandle.load());
    defaultResource = defaultGlyphContext(store, defaultHandle);
    selection = defaultResource.context;
  } else if (typeof handle === 'string') {
    const defaultHandle = use(defaultThreeHandle.load());
    selection = Object.freeze({ handle: defaultHandle, root: defaultHandle(handle) });
  } else {
    selection = selectReactRoot(handle);
  }
  assertUsableHandle(selection.handle);
  assertUsableRoot(selection.root);
  const [faces] = useState(() => providerFontFaces(declaredFontFaces, fontFaces));
  const [context] = useState<GlyphReactContext>(() =>
    Object.freeze({ handle: selection.handle, root: selection.root, fontFaces: faces.byName }),
  );
  useHold(faces.retain);
  useHold(defaultResource?.retain);

  return withProviderBoundaries(createElement(GlyphHandleContext, { value: context }, children), {
    fontFaces,
    fallback,
    errorFallback,
  });
}

function selectReactRoot(selection: ThreeHandle | ThreeRoot): Readonly<{ handle: ThreeHandle; root: ThreeRoot }> {
  if (typeof selection === 'function') return Object.freeze({ handle: selection, root: threeHandleRoot(selection) });
  return Object.freeze({ handle: threeRootHandle(selection), root: selection });
}

function rootId(root: ThreeRoot): number {
  const existing = rootIds.get(root);
  if (existing !== undefined) return existing;
  const id = nextHandleId;
  nextHandleId += 1;
  rootIds.set(root, id);
  return id;
}

interface TextComponent {
  <const Selection = undefined>(
    input: Omit<R3fTextProps<InferredTextTechnique<Selection>>, 'font'> & {
      readonly font?: Selection & ([InferredTextTechnique<Selection>] extends [never] ? never : unknown);
    },
  ): ReactElement | null;
  <Technique extends RasterFormatMetadata>(input: R3fTextProps<Technique>): ReactElement | null;
}

/** R3F paragraph component backed by one retained Three text instance. */
export const Text = forwardRef(function Text(
  properties: Omit<R3fTextProps<RasterFormatMetadata>, 'ref'>,
  forwardedRef: Ref<ThreeText<RasterFormatMetadata>>,
): ReactElement | null {
  assertNoHandleProp(properties, 'Text');
  const context = useSelectedGlyphContext();
  const handle = context.handle;
  const root = context.root;
  const selected = resolveReactTextFont(properties.font, context);
  const flattened = useMemo(() => flattenText(properties.children, context), [context, properties.children]);
  const fontFaces = useMemo(() => collectTextFontFaces(selected, flattened.fontFaces), [flattened.fontFaces, selected]);
  // The host object is published by its ref, which attaches in the commit's layout phase before this component's own
  // layout work, so the caller's ref holds it from the first commit. A remount under a new key publishes a new object.
  const [store] = useState(() => createObjectStore<ThreeText<RasterFormatMetadata>>());
  const object = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  useImperativeHandle(forwardedRef, () => object ?? store.getSnapshot()!, [object, store]);
  return createElement(ResolvedTextObject, {
    key: `${rootId(root)}:${properties.pixelSnapping === true ? 'pixel-snapped' : 'unsnapped'}`,
    handle,
    root,
    properties,
    selected,
    flattened,
    fontFaces,
    object: objectProperties(properties),
    onLayout: properties.onLayout,
    store,
  });
}) as TextComponent;

function ResolvedTextObject({
  handle,
  properties: input,
  selected,
  flattened,
  fontFaces,
  ...renderedProperties
}: {
  readonly properties: Omit<R3fTextProps<RasterFormatMetadata>, 'ref'>;
  readonly selected: FontSelectionInput<RasterFormatMetadata> | FontFaceSelection;
  readonly flattened: PendingFlattenedText;
  readonly fontFaces: readonly FontFaceSelection[];
  readonly handle: ThreeHandle;
  readonly root: ThreeRoot;
  readonly object: TextElementProps;
  readonly onLayout: ((text: ThreeText<RasterFormatMetadata>, layout: ParagraphLayoutSummary) => void) | undefined;
  readonly store: ObjectStore<ThreeText<RasterFormatMetadata>>;
}): ReactElement {
  const loadedFonts = useHandleFontFaces(handle, fontFaces);
  const { constraints, flow, layout, material, pixelSnapping, rasterPixelRatio, style } = input;
  const semanticInput = useMemo<DesiredR3fTextSource>(
    () => ({ constraints, flow, layout, material, pixelSnapping, rasterPixelRatio, style }),
    [constraints, flow, layout, material, pixelSnapping, rasterPixelRatio, style],
  );
  const desired = useMemo(
    () =>
      bindDesiredFont(
        textProperties(semanticInput, bindFlattenedTextFonts(flattened, loadedFonts)),
        loadedTextFont(selected, loadedFonts),
      ),
    [flattened, loadedFonts, selected, semanticInput],
  );
  return createElement(TextObject, { ...renderedProperties, desired });
}

function resolveReactTextFont(
  selection: R3fFontSelection<RasterFormatMetadata> | undefined,
  context: GlyphReactContext,
): FontSelectionInput<RasterFormatMetadata> | FontFaceSelection {
  if (selection === undefined) throw new TypeError('an outer R3F Text requires a font');
  if (typeof selection !== 'string') return selection;
  return namedFontFace(selection, context.fontFaces);
}

function collectTextFontFaces(
  selected: FontSelectionInput<RasterFormatMetadata> | FontFaceSelection,
  nested: readonly FontFaceSelection[],
): readonly FontFaceSelection[] {
  // A face in a stack is loaded here like any other; the Three Text leases its Font when it binds the stack.
  const outer = namedFontFaces(selected).filter((face) => !nested.includes(face));
  return internFontFaceSelections(outer.length === 0 ? nested : [...outer, ...nested]);
}

interface FontFaceSelectionListNode {
  readonly children: WeakMap<FontFaceSelection, FontFaceSelectionListNode>;
  canonical?: readonly FontFaceSelection[];
}

const emptyFontFaceSelections = Object.freeze([]) as readonly FontFaceSelection[];
// Each trie edge is weak. Although a leaf's canonical array strongly retains its selections, that leaf is reachable only
// while every FontFaceSelection key on its path is independently live; ephemeron reachability therefore does not pin
// transient resources. Module-scope faces intentionally retain the small set of orderings an application actually uses.
const fontFaceSelectionLists: FontFaceSelectionListNode = { children: new WeakMap() };

function internFontFaceSelections(selections: readonly FontFaceSelection[]): readonly FontFaceSelection[] {
  if (selections.length === 0) return emptyFontFaceSelections;
  let node = fontFaceSelectionLists;
  for (const selection of selections) {
    let child = node.children.get(selection);
    if (child === undefined) {
      child = { children: new WeakMap() };
      node.children.set(selection, child);
    }
    node = child;
  }
  return (node.canonical ??= Object.freeze([...selections]));
}

function loadedTextFont(
  selection: FontSelectionInput<RasterFormatMetadata> | FontFaceSelection,
  loaded: ReadonlyMap<FontFaceSelection, Font<RasterFormatMetadata>>,
): FontSelectionInput<RasterFormatMetadata> {
  return isFontFaceSelection(selection) ? loaded.get(selection)! : selection;
}

function bindFlattenedTextFonts(
  flattened: PendingFlattenedText,
  loaded: ReadonlyMap<FontFaceSelection, Font<RasterFormatMetadata>>,
): FlattenedText<RasterFormatMetadata> {
  const spans = flattened.spans.map((span): BoundTextSpan<RasterFormatMetadata> => {
    const { font, ...properties } = span;
    return Object.freeze({ ...properties, ...(font === undefined ? {} : { font: loadedTextFont(font, loaded) }) });
  });
  return Object.freeze({
    text: flattened.text,
    spans: inheritTextSpans(spans),
  });
}

function bindDesiredFont(
  desired: DesiredR3fTextInput<RasterFormatMetadata>,
  font: FontSelectionInput<RasterFormatMetadata>,
): DesiredR3fTextProperties<RasterFormatMetadata> {
  return Object.freeze({ ...desired, font });
}

function TextObject({
  desired,
  root,
  object: objectProps,
  onLayout,
  store,
}: {
  readonly desired: DesiredR3fTextProperties<RasterFormatMetadata>;
  readonly root: ThreeRoot;
  readonly object: TextElementProps;
  readonly onLayout: ((text: ThreeText<RasterFormatMetadata>, layout: ParagraphLayoutSummary) => void) | undefined;
  readonly store: ObjectStore<ThreeText<RasterFormatMetadata>>;
}): ReactElement {
  const [constructorArguments] = useState<
    [typeof threeTextConstructionToken, StandaloneTextProperties<RasterFormatMetadata>, ThreeRootHost]
  >(() => {
    const host = threeRootHost(root);
    assertTextProperties(host, desired);
    assertLayoutCallback(onLayout);
    return [threeTextConstructionToken, desired, host];
  });
  const object = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const frameStore = useStore();
  useLayoutEffect(() => retainGlyphFrame(frameStore, root), [frameStore, root]);
  const publishObject = useMemo(
    () => (value: ThreeText<RasterFormatMetadata> | null) => store.publish(value ?? undefined),
    [store],
  );

  useApplied(object, desired, applyText);

  return createElement<ThreeElement<typeof ThreeText>>('pmndrsGlyphText', {
    ...objectProps,
    args: constructorArguments,
    onLayout,
    ref: publishObject,
  });
}

function applyText(
  object: ThreeText<RasterFormatMetadata>,
  desired: DesiredR3fTextProperties<RasterFormatMetadata>,
): boolean {
  markFrameworkScene(object);
  return updateTextFromFramework(object, desiredTextUpdate(desired));
}

/**
 * Applies `desired` to `object` in the commit that changed either, and asks for a frame when `apply` changed something.
 * React runs a layout effect again when it shows a tree it had hidden, and the application may have written to the object
 * since: what it has already been given is not applied twice.
 */
function useApplied<Object, Desired>(
  object: Object | undefined,
  desired: Desired,
  apply: (object: Object, desired: Desired) => boolean,
): void {
  const invalidate = useThree((state) => state.invalidate);
  const applied = useRef<{ readonly object: Object; readonly desired: Desired }>(undefined);
  useLayoutEffect(() => {
    if (object === undefined || (applied.current?.object === object && applied.current.desired === desired)) return;
    if (apply(object, desired)) invalidate();
    applied.current = { object, desired };
  }, [apply, desired, invalidate, object]);
}

interface GlyphFrame {
  references: number;
  readonly release: () => void;
}

const glyphFrames = new WeakMap<R3fRootStore, Map<ThreeRoot, GlyphFrame>>();
let nextGlyphFrameJob = 1;

/**
 * Joins one Glyph root to one canvas for as long as any Text of that root is mounted in it:
 *
 * - a scheduler job before `render` prepares dirty text and runs layout callbacks, so the frame's layout phase
 *   is over before the renderer traverses the scene, whatever order the scene's children are in;
 * - a setter that leaves the root needing a frame invalidates the canvas, so `frameloop="demand"` draws an
 *   imperative `ref.current.text = …`;
 * - the root learns its Scene before the first traversal;
 * - a render reports a failure instead of throwing it into the canvas's loop.
 */
function retainGlyphFrame(store: R3fRootStore, root: ThreeRoot): () => void {
  let frames = glyphFrames.get(store);
  if (frames === undefined) {
    frames = new Map();
    glyphFrames.set(store, frames);
  }
  let frame = frames.get(root);
  if (frame === undefined) {
    const state = store.getState();
    const leaveFrameRequests = joinFrameRequests(root, () => store.getState().invalidate());
    const host = threeRootHost(root);
    markFrameworkScene(state.scene);
    try {
      root.attach(state.scene as unknown as Parameters<ThreeRoot['attach']>[0]);
    } catch {
      // A root that already lives in another Scene keeps it; its own traversal reports the conflict.
    }
    const canvasRootId = (state as { internal?: { rootId?: string } }).internal?.rootId;
    const unregister =
      canvasRootId === undefined || getR3fScheduler === undefined
        ? undefined
        : getR3fScheduler().register(
            // The render that follows reports whatever preparation found.
            () => host.prepareFrame(),
            { id: `@pmndrs/glyph:prepare:${String(nextGlyphFrameJob++)}`, rootId: canvasRootId, before: 'render' },
          );
    const owned = frames;
    frame = {
      references: 0,
      release: () => {
        unregister?.();
        leaveFrameRequests();
        owned.delete(root);
      },
    };
    frames.set(root, frame);
  }
  const retained = frame;
  retained.references += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    retained.references -= 1;
    if (retained.references === 0) retained.release();
  };
}

/** R3F retained batching boundary for descendant Text components. */
export const TextGroup: (input: R3fTextGroupProps) => ReactElement | null = forwardRef(function TextGroup(
  properties: Omit<R3fTextGroupProps, 'ref'>,
  forwardedRef: Ref<ThreeTextGroup>,
): ReactElement | null {
  assertNoHandleProp(properties, 'TextGroup');
  const context = useSelectedGlyphContext();
  const root = context.root;
  // As for Text: the host ref publishes the group before this component's layout work in the first commit.
  const [store] = useState(() => createObjectStore<ThreeTextGroup>());
  const object = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  useImperativeHandle(forwardedRef, () => object ?? store.getSnapshot()!, [object, store]);
  return createElement(TextGroupObject, {
    key: `${rootId(root)}:${properties.pixelSnapping === true ? 'pixel-snapped' : 'unsnapped'}`,
    root,
    object: groupObjectProperties(properties),
    options: properties,
    store,
  });
}) as (input: R3fTextGroupProps) => ReactElement | null;

function TextGroupObject({
  object: objectProps,
  root,
  options,
  store,
}: {
  readonly object: TextGroupElementProps;
  readonly root: ThreeRoot;
  readonly options: Omit<R3fTextGroupProps, 'ref'>;
  readonly store: ObjectStore<ThreeTextGroup>;
}): ReactElement {
  const [constructorArguments] = useState(() => textGroupArguments(threeRootHost(root), options));
  const object = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const publishObject = useMemo(() => (value: ThreeTextGroup | null) => store.publish(value ?? undefined), [store]);
  const { batching, material, renderOrder } = options;

  // Group presentation is complete desired state owned here, not by r3f prop diffing, so a removed prop resets.
  const desired = useMemo(() => ({ batching, material, renderOrder }), [batching, material, renderOrder]);
  useApplied(object, desired, applyTextGroupOptions);

  return createElement<ThreeElement<typeof ThreeTextGroup>>(
    'pmndrsGlyphTextGroup',
    {
      ...objectProps,
      args: constructorArguments,
      ref: publishObject,
    },
    options.children,
  );
}

const fontSuspenseNamespace = '@pmndrs/glyph/react:font';
type FontSuspenseKey = [typeof fontSuspenseNamespace, ThreeHandle, FontFaceSelection];
const fontSuspenseKeys = new WeakMap<ThreeHandle, WeakMap<object, FontSuspenseKey>>();
/** The load `suspend-react` holds: it throws a failed one until a retry. */
const fontLoads = new WeakMap<FontSuspenseKey, Attempt<FontFaceSelection>>();

function useHandleFontFaces(
  handle: ThreeHandle,
  selections: readonly FontFaceSelection[],
): ReadonlyMap<FontFaceSelection, Font<RasterFormatMetadata>> {
  // Every missing load starts before the first one suspends, so nested fonts never form a waterfall.
  for (const selection of selections) {
    if (threeHandleFonts(handle).isLoaded(selection)) continue;
    const key = fontSuspenseKey(handle, selection);
    const load = fontLoads.get(key);
    if (load?.retryRequested === true) clearSuspense(key);
    preloadSuspense(loadSuspenseFont, key);
  }
  for (const selection of selections) {
    if (!threeHandleFonts(handle).isLoaded(selection)) suspend(loadSuspenseFont, fontSuspenseKey(handle, selection));
  }
  const store = useMemo(() => createMountedFontStore(handle, selections), [handle, selections]);
  useHold(store.retain);
  return useSyncExternalStore(neverChanges, store.getSnapshot, store.getSnapshot);
}

function loadSuspenseFont(
  _namespace: typeof fontSuspenseNamespace,
  handle: ThreeHandle,
  selection: FontFaceSelection,
): Promise<FontFaceSelection> {
  const load = new Attempt(threeHandleFonts(handle).load(selection));
  const key = fontSuspenseKey(handle, selection);
  fontLoads.set(key, load);
  // A loaded font is read from the handle, so only a pending or failed load needs the entry, which nothing else drops.
  load.promise.then(
    () => clearSuspense(key),
    () => undefined,
  );
  return load.promise;
}

function fontSuspenseKey(handle: ThreeHandle, selection: FontFaceSelection): FontSuspenseKey {
  let selections = fontSuspenseKeys.get(handle);
  if (selections === undefined) {
    selections = new WeakMap();
    fontSuspenseKeys.set(handle, selections);
  }
  const existing = selections.get(selection);
  if (existing !== undefined) return existing;
  const key: FontSuspenseKey = [fontSuspenseNamespace, handle, selection];
  selections.set(selection, key);
  return key;
}

interface ObjectStore<Value> {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => Value | undefined;
  readonly publish: (value: Value | undefined) => void;
}

function createObjectStore<Value>(): ObjectStore<Value> {
  let current: Value | undefined;
  const listeners = new Set<() => void>();
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => current,
    publish(value) {
      if (current === value) return;
      current = value;
      for (const listener of listeners) listener();
    },
  };
}

interface MountedFontStore {
  readonly retain: () => () => void;
  readonly getSnapshot: () => ReadonlyMap<FontFaceSelection, Font<RasterFormatMetadata>>;
}

const emptyLoadedFonts: ReadonlyMap<FontFaceSelection, Font<RasterFormatMetadata>> = new Map();
const emptyMountedFontStore: MountedFontStore = {
  retain: () => () => undefined,
  getSnapshot: () => emptyLoadedFonts,
};

/** The loaded fonts, and from the mount on the component's own leases of them. */
function createMountedFontStore(handle: ThreeHandle, selections: readonly FontFaceSelection[]): MountedFontStore {
  if (selections.length === 0) return emptyMountedFontStore;
  const fonts = threeHandleFonts(handle);
  const source = new Map(selections.map((selection) => [selection, fonts.peek(selection)]));
  let mounted: Map<FontFaceSelection, Font<RasterFormatMetadata>> | undefined;
  const retention = new Retention(() => {
    for (const font of mounted!.values()) font.dispose();
    mounted = undefined;
  });
  return {
    retain() {
      mounted ??= new Map(selections.map((selection) => [selection, fonts.acquire(selection)]));
      return retention.retain();
    },
    getSnapshot: () => mounted ?? source,
  };
}

/** Boundaries are JOIN offsets in the concatenated text; when a JOIN fuses a grapheme cluster across children, the shared cluster alignment gives the fused cluster the earlier child's style. */
function flattenText(
  children: R3fTextChild<RasterFormatMetadata> | undefined,
  context: GlyphReactContext,
): PendingFlattenedText {
  const chunks: string[] = [];
  const spans: PendingTextSpan[] = [];
  const fontFaces: FontFaceSelection[] = [];
  let length = 0;

  const append = (
    child: R3fTextChild<RasterFormatMetadata>,
    inherited: InlineProperties<RasterFormatMetadata>,
  ): void => {
    if (child === null || child === false) return;
    if (typeof child === 'string' || typeof child === 'number') {
      const value = String(child);
      chunks.push(value);
      length += value.length;
      return;
    }
    if (Array.isArray(child)) {
      for (const nested of child) append(nested, inherited);
      return;
    }
    if (!isValidElement<R3fTextProps<RasterFormatMetadata>>(child) || child.type !== Text)
      throw new TypeError('R3F Text children must be text, numbers, arrays, or nested Text elements');
    assertInlineTextProperties(child.props);
    const inline = inlineProperties(child.props, inherited);
    const start = length;
    const spanIndex = spans.length;
    append(child.props.children ?? null, inline);
    if (start < length && Object.keys(inline).length !== 0)
      spans.splice(spanIndex, 0, Object.freeze({ start, end: length, ...pendingInlineProperties(inline) }));
  };

  const pendingInlineProperties = (
    properties: InlineProperties<RasterFormatMetadata>,
  ): Readonly<{
    font?: FontSelectionInput<RasterFormatMetadata> | FontFaceSelection;
    style?: TextStyle;
    material?: ThreeTextMaterial;
  }> => {
    const { font, ...rest } = properties;
    if (font === undefined) return rest;
    const resolved = resolveReactTextFont(font, context);
    for (const face of namedFontFaces(resolved)) if (!fontFaces.includes(face)) fontFaces.push(face);
    return { ...rest, font: resolved };
  };

  append(children ?? null, {});
  const text = chunks.join('');
  return Object.freeze({
    text,
    spans: ownTextSpans(spans),
    fontFaces: Object.freeze(fontFaces),
  });
}

function inlineProperties<Technique extends RasterFormatMetadata>(
  properties: R3fTextProps<Technique>,
  inherited: InlineProperties<Technique>,
): InlineProperties<Technique> {
  const statedStyle = mergePropertyList(properties.style, 'nested Text style');
  const style =
    Object.keys(statedStyle).length === 0 ? inherited.style : Object.freeze({ ...inherited.style, ...statedStyle });
  return Object.freeze({
    ...((properties.font ?? inherited.font) === undefined ? {} : { font: properties.font ?? inherited.font }),
    ...(style === undefined ? {} : { style }),
    ...((properties.material ?? inherited.material) === undefined
      ? {}
      : { material: properties.material ?? inherited.material }),
  });
}

const INLINE_TEXT_PROPERTIES = new Set(['children', 'font', 'material', 'style']);

function assertInlineTextProperties<Technique extends RasterFormatMetadata>(properties: R3fTextProps<Technique>): void {
  for (const key of Object.keys(properties)) {
    if (!INLINE_TEXT_PROPERTIES.has(key)) throw new TypeError(`nested R3F Text cannot use the box property ${key}`);
  }
}

function textProperties<Technique extends RasterFormatMetadata>(
  properties: DesiredR3fTextSource,
  flattened: FlattenedText<Technique>,
): DesiredR3fTextInput<Technique> {
  assertPropertyList(properties.style, 'Text style');
  assertPropertyList(properties.layout, 'Text layout');
  assertPropertyList(properties.constraints, 'Text constraints');
  return Object.freeze({
    text: Object.freeze({
      text: flattened.text,
      spans: flattened.spans,
    }) as FormattedText<Technique>,
    style: properties.style,
    layout: properties.layout,
    constraints: properties.constraints,
    ...(properties.flow === undefined ? {} : { flow: properties.flow }),
    ...(properties.rasterPixelRatio === undefined ? {} : { rasterPixelRatio: properties.rasterPixelRatio }),
    ...(properties.material === undefined ? {} : { material: properties.material }),
    ...(properties.pixelSnapping === undefined ? {} : { pixelSnapping: properties.pixelSnapping }),
  });
}

function objectProperties<Technique extends RasterFormatMetadata>(
  properties: R3fTextProps<Technique>,
): TextElementProps {
  const object = { ...properties } as Record<string, unknown>;
  for (const key of [
    'font',
    'children',
    'style',
    'layout',
    'constraints',
    'flow',
    'rasterPixelRatio',
    'material',
    'pixelSnapping',
    'onLayout',
    'ref',
  ])
    delete object[key];
  return object as TextElementProps;
}

function groupObjectProperties(properties: R3fTextGroupProps): TextGroupElementProps {
  const object = { ...properties } as Record<string, unknown>;
  for (const key of ['batching', 'material', 'renderOrder', 'pixelSnapping', 'children', 'ref']) delete object[key];
  return object as TextGroupElementProps;
}

function assertNoHandleProp(properties: object, owner: 'Text' | 'TextGroup'): void {
  if (Object.hasOwn(properties, 'handle')) {
    throw new TypeError(`R3F ${owner} does not accept a handle prop; select custom handles with GlyphProvider`);
  }
}
