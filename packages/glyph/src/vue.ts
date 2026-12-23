import { catalogue, extend, useTresContext, type TresContext } from '@tresjs/core';
import {
  defineComponent,
  h,
  inject,
  onBeforeUnmount,
  onScopeDispose,
  getCurrentInstance,
  onMounted,
  onUpdated,
  provide,
  shallowRef,
  shallowReadonly,
  watch,
  type ComponentPublicInstance,
  type InjectionKey,
  type PropType,
  type ShallowRef,
  type VNode,
  type VNodeArrayChildren,
} from 'vue';
import type { ParagraphLayoutSummary } from './layout.js';

import {
  isFontFaceSelection,
  resolveFontFace,
  type FontFace,
  type FontFaceConfig,
  type FontFaceSelection,
  type FontFaceFormat,
  type FontFaceFormatInput,
  type FontFaceRasterOf,
  type FontFaceSource,
} from './font-face.js';
import { inheritTextSpans, type FormattedText } from './formatted-text.js';
import type { Font } from './font.js';
import { glyph, glyphStarted } from './glyph.js';
import { GlyphFontError } from './loader.js';
import type { FontSelectionInput, FontStack } from './loaded-font.js';
import { namedFontFaces } from './config/font-face-leases.js';
import { applyTextGroupOptions, desiredTextUpdate, sameSnapshot, textGroupArguments } from './internal/desired-text.js';
import { createDefaultHandle } from './internal/default-handle.js';
import { fontResourceKey } from './internal/font-resource-key.js';
import { joinFrameRequests } from './internal/frame-requests.js';
import { declareProviderFontFaces, sameProviderFontFaceTable } from './internal/provider-font-faces.js';
import type { Constraints, ParagraphLayout, PropertyList, TextFlow, TextStyle } from './text-properties.js';
import type { RasterFormatMetadata } from './config/raster-format.js';
import {
  acquireThreeHandleFont,
  isThreeHandleFontLoaded,
  loadThreeHandleFont,
  threeHandleRoot,
  threeRootHandle,
} from './three/internal/handle-access.js';
import {
  ThreeConfig,
  Text as ThreeText,
  TextGroup as ThreeTextGroup,
  type StandaloneTextProperties,
  type TextGroupOptions,
  type ThreeHandle,
  type ThreeRoot,
  type ThreeTextMaterial,
} from './three.js';
import {
  assertTextProperties,
  markFrameworkScene,
  threeRootHost,
  threeTextConstructionToken,
  updateTextFromFramework,
  type ThreeRootHost,
} from './three/text.js';
import {
  flattenVueText,
  type PendingFlattenedVueText,
  type VueFontSelectionInput,
} from './vue/internal/flatten-slots.js';
import { createInputAttempts } from './vue/internal/input-attempts.js';
import { snapshotReactiveProperty, snapshotReactivePropertyList } from './vue/internal/property-snapshot.js';

// Private catalogue tags so Tres can `new target(...args)` and `remove()` the retained Three classes; applications
// use the wrapper components, never the tags.
const textTag = 'PmndrsGlyphText';
const textGroupTag = 'PmndrsGlyphTextGroup';
registerCatalogue();

function registerCatalogue(): void {
  const entries = catalogue.value as Record<string, unknown>;
  for (const [name, target] of [
    [textTag, ThreeText],
    [textGroupTag, ThreeTextGroup],
  ] as const) {
    if (entries[name] !== undefined && entries[name] !== target) {
      throw new Error(`the Tres catalogue already defines ${name} with another class`);
    }
  }
  extend({ [textTag]: ThreeText, [textGroupTag]: ThreeTextGroup });
}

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

type VueFontSelection<Technique extends RasterFormatMetadata> =
  | FontSelectionInput<Technique>
  | FontFaceSelection<FontFaceFormat<Technique> | undefined>
  | (RasterFormatMetadata extends Technique ? string : never);

/** Every `Text` prop except `font`, whose type the component infers per element. */
interface VueTextSharedProps {
  readonly textStyle?: PropertyList<TextStyle>;
  /** Paragraph flow properties; nested Text spans cannot set this property. */
  readonly layout?: PropertyList<ParagraphLayout>;
  /** Bounds imposed on this root Text paragraph. */
  readonly constraints?: PropertyList<Constraints>;
  /** Explicit sequential 2D flow regions and exclusions; nested Text spans cannot set this property. */
  readonly flow?: TextFlow;
  readonly rasterPixelRatio?: number;
  readonly material?: ThreeTextMaterial;
  readonly pixelSnapping?: boolean;
  readonly [passThrough: string]: unknown;
}

export interface VueTextProps<Technique extends RasterFormatMetadata> extends VueTextSharedProps {
  readonly font?: VueFontSelection<Technique>;
}

/**
 * Props as one element writes them. `Omit` cannot remove `font` here: the pass-through index signature makes
 * `keyof` `string`, so `Omit` would discard every named prop and leave them unchecked.
 */
type VueTextElementProps<Selection> = VueTextSharedProps & {
  readonly font?: Selection & ([InferredTextTechnique<Selection>] extends [never] ? never : unknown);
};

export interface VueTextGroupProps extends TextGroupOptions {
  readonly [passThrough: string]: unknown;
}

export interface VueTextInstance<Technique extends RasterFormatMetadata> extends ComponentPublicInstance {
  /** The retained Three `Text`, or `undefined` until every font selection has loaded. */
  readonly instance: ThreeText<Technique> | undefined;
}

export interface VueTextGroupInstance extends ComponentPublicInstance {
  readonly instance: ThreeTextGroup | undefined;
}

/** Generic constructor typing so `font` infers the raster technique in TSX and Volar templates. */
export interface TextComponent {
  new <const Selection extends VueFontSelection<RasterFormatMetadata> | undefined = undefined>(
    props: VueTextElementProps<Selection>,
  ): VueTextInstance<InferredTextTechnique<Selection>> & {
    $props: VueTextSharedProps & { readonly font?: Selection };
  };
}

export interface TextGroupComponent {
  new (props: VueTextGroupProps): VueTextGroupInstance & { $props: VueTextGroupProps };
}

export type GlyphProviderFontFace =
  | FontFaceSource
  | FontFace
  | Readonly<{ src: FontFaceSource; format?: FontFaceConfig['format'] }>;

export interface GlyphProviderProps {
  /** Select a Three handle/root, or a named root on the built-in default handle. */
  readonly handle?: ThreeHandle | ThreeRoot | string;
  /** Add immutable scoped family aliases from sources, source configs, or existing FontFace declarations. */
  readonly fontFaces?: Readonly<Record<string, GlyphProviderFontFace>>;
}

export interface GlyphProviderComponent {
  new (props: GlyphProviderProps): ComponentPublicInstance & { $props: GlyphProviderProps };
}

interface GlyphVueContext {
  readonly handle: ThreeHandle;
  readonly root: ThreeRoot;
  readonly fontFaces: ReadonlyMap<string, FontFace>;
}

/** Providers publish a ref because the built-in default handle may still be initializing when descendants mount. */
type GlyphContextRef = Readonly<ShallowRef<GlyphVueContext | undefined>>;

const glyphContextKey: InjectionKey<GlyphContextRef> = Symbol('pmndrs.glyph.vue.context');
const defaultThreeHandleName = '@pmndrs/glyph/vue:default';
const emptyFontFaces: ReadonlyMap<string, FontFace> = new Map();
const rootIds = new WeakMap<ThreeRoot, number>();
let nextRootId = 1;
let nextDefaultRootId = 1;
const defaultThreeHandle = createDefaultHandle(() => glyph.handle(defaultThreeHandleName, ThreeConfig));

/**
 * The default handle once Glyph is initialized. A failed initialization is thrown once, from a watcher, so it reaches
 * `onErrorCaptured` and `app.config.errorHandler` like a failed font load. Vue leaves the component mounted, so it waits
 * for whichever `glyph.init()` succeeds: the application's call is the whole retry, with no remount.
 */
function useDefaultThreeHandle(): Readonly<ShallowRef<ThreeHandle | undefined>> {
  const handle = shallowRef<ThreeHandle | undefined>(defaultThreeHandle.ready());
  if (handle.value === undefined) {
    let active = true;
    onScopeDispose(() => {
      active = false;
    });
    const failure = shallowRef<Readonly<{ error: unknown }>>();
    watch(failure, (value) => {
      if (value !== undefined) throw value.error;
    });
    const fail = (error: unknown): void => {
      if (active) failure.value ??= Object.freeze({ error });
    };
    glyphStarted()
      .then(() => {
        if (active) handle.value = defaultThreeHandle.ready();
      })
      .catch(fail);
    defaultThreeHandle.load().catch(fail);
  }
  return handle;
}

interface RetainedResource<Value> {
  readonly value: Value;
  retain(): () => void;
  dispose(): void;
}

/** Reference counting with a one-microtask grace period so sibling remounts coalesce instead of thrashing. */
function createRetainedResource<Value>(
  value: Value,
  dispose: () => void,
  disposedMessage: string,
): RetainedResource<Value> & { readonly disposed: boolean } {
  let references = 0;
  let releaseRevision = 0;
  let disposed = false;
  const resource = Object.freeze({
    value,
    get disposed(): boolean {
      return disposed;
    },
    retain(): () => void {
      if (disposed) throw new Error(disposedMessage);
      references += 1;
      releaseRevision += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        references -= 1;
        if (references !== 0) return;
        const revision = ++releaseRevision;
        queueMicrotask(() => {
          if (references === 0 && releaseRevision === revision) resource.dispose();
        });
      };
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      dispose();
    },
  });
  return resource;
}

type DefaultGlyphContextResource = RetainedResource<GlyphVueContext> & { readonly disposed: boolean };
const defaultContexts = new WeakMap<TresContext, DefaultGlyphContextResource>();
const defaultRootNames = new WeakMap<TresContext, string>();
const defaultRootFinalizer = new FinalizationRegistry<ThreeRoot>((root) => {
  try {
    root.dispose();
  } catch {
    // A finalizer is only an abandoned-canvas safety net; explicit scope disposal owns correctness.
  }
});

/** One default root per TresCanvas: a Glyph root may not span two Scenes, and every canvas owns one Scene. */
function defaultGlyphContext(tres: TresContext, handle: ThreeHandle): DefaultGlyphContextResource {
  assertUsableHandle(handle);
  const existing = defaultContexts.get(tres);
  if (existing !== undefined && existing.value.handle === handle && !existing.value.root.disposed) return existing;
  let rootName = defaultRootNames.get(tres);
  if (rootName === undefined) {
    rootName = `@pmndrs/glyph/vue:root:${nextDefaultRootId}`;
    nextDefaultRootId += 1;
    defaultRootNames.set(tres, rootName);
  }
  const context: GlyphVueContext = Object.freeze({ handle, root: handle(rootName), fontFaces: emptyFontFaces });
  const resource = createRetainedResource(
    context,
    () => {
      defaultRootFinalizer.unregister(resource);
      context.root.dispose();
    },
    'Vue cannot retain a disposed default Glyph root',
  );
  defaultRootFinalizer.register(tres, context.root, resource);
  defaultContexts.set(tres, resource);
  return resource;
}

function useSelectedGlyphContext(): GlyphContextRef {
  const provided = inject(glyphContextKey, undefined);
  if (provided !== undefined) return provided;
  const tres = useTresContext();
  const handle = useDefaultThreeHandle();
  const context = shallowRef<GlyphVueContext | undefined>();
  watch(
    handle,
    (value, _previous, onCleanup) => {
      if (value === undefined) return;
      const resource = defaultGlyphContext(tres, value);
      const release = resource.retain();
      context.value = resource.value;
      onCleanup(() => {
        release();
        if (context.value === resource.value) context.value = undefined;
      });
    },
    { immediate: true, flush: 'sync' },
  );
  return shallowReadonly(context);
}

function assertUsableHandle(handle: ThreeHandle): void {
  if (handle.disposed) throw new Error('Vue cannot construct Text or TextGroup from a disposed Three handle');
}

function assertUsableRoot(root: ThreeRoot): void {
  if (root.disposed) throw new Error('Vue cannot construct Text or TextGroup from a disposed Three root');
}

function selectRoot(selection: ThreeHandle | ThreeRoot): Readonly<{ handle: ThreeHandle; root: ThreeRoot }> {
  if (typeof selection === 'function') return Object.freeze({ handle: selection, root: threeHandleRoot(selection) });
  return Object.freeze({ handle: threeRootHandle(selection), root: selection });
}

function rootId(root: ThreeRoot): number {
  const existing = rootIds.get(root);
  if (existing !== undefined) return existing;
  const id = nextRootId;
  nextRootId += 1;
  rootIds.set(root, id);
  return id;
}

function assertNoHandleAttribute(attrs: Record<string, unknown>, owner: 'Text' | 'TextGroup'): void {
  if (Object.hasOwn(attrs, 'handle')) {
    throw new TypeError(`Vue ${owner} does not accept a handle prop; select custom handles with GlyphProvider`);
  }
}

interface ProviderFontFaces {
  readonly byName: ReadonlyMap<string, FontFace>;
  readonly disposed: boolean;
  retain(): () => void;
}

const emptyProviderFontFaces: ProviderFontFaces = {
  byName: emptyFontFaces,
  disposed: false,
  retain: () => () => undefined,
};
const providerFontFaceCache = new WeakMap<Readonly<Record<string, GlyphProviderFontFace>>, ProviderFontFaces>();
const providerFontFaceFinalizer = new FinalizationRegistry<readonly FontFace[]>((owned) => {
  for (const face of owned) face.dispose();
});

function providerFontFaces(table: GlyphProviderProps['fontFaces']): ProviderFontFaces {
  if (table === undefined) return emptyProviderFontFaces;
  const existing = providerFontFaceCache.get(table);
  if (existing !== undefined && !existing.disposed) return existing;
  const resource = createProviderFontFaces(table);
  providerFontFaceCache.set(table, resource);
  return resource;
}

function createProviderFontFaces(table: Readonly<Record<string, GlyphProviderFontFace>>): ProviderFontFaces {
  const { byName, owned } = declareProviderFontFaces(table);
  providerFontFaceFinalizer.register(table, owned, byName);
  const resource = createRetainedResource(
    byName,
    () => {
      providerFontFaceFinalizer.unregister(byName);
      for (const face of owned) face.dispose();
    },
    'GlyphProvider cannot retain disposed fontFaces',
  );
  return {
    byName,
    get disposed(): boolean {
      return resource.disposed;
    },
    retain: () => resource.retain(),
  };
}

/** Optional immutable handle override and scoped string-FontFace table for Tres descendants. */
export const GlyphProvider: GlyphProviderComponent = defineComponent({
  name: 'GlyphProvider',
  props: {
    handle: { type: null as unknown as PropType<ThreeHandle | ThreeRoot | string>, required: false },
    fontFaces: {
      type: null as unknown as PropType<Readonly<Record<string, GlyphProviderFontFace>>>,
      required: false,
    },
  },
  setup(props, { slots }) {
    const initial = Object.freeze({ handle: props.handle, fontFaces: props.fontFaces });
    watch(
      () => [props.handle, props.fontFaces] as const,
      ([handle, fontFaces]) => {
        if (handle !== initial.handle || !sameProviderFontFaceTable(fontFaces, initial.fontFaces)) {
          throw new Error('GlyphProvider handle and fontFaces are immutable; remount the provider to replace them');
        }
      },
    );
    const faces = providerFontFaces(initial.fontFaces);
    onScopeDispose(faces.retain());
    const context = shallowRef<GlyphVueContext | undefined>();
    const publish = (selection: Readonly<{ handle: ThreeHandle; root: ThreeRoot }>): void => {
      assertUsableHandle(selection.handle);
      assertUsableRoot(selection.root);
      context.value = Object.freeze({ handle: selection.handle, root: selection.root, fontFaces: faces.byName });
    };
    if (initial.handle === undefined) {
      const tres = useTresContext();
      const handle = useDefaultThreeHandle();
      watch(
        handle,
        (value, _previous, onCleanup) => {
          if (value === undefined) return;
          const resource = defaultGlyphContext(tres, value);
          const release = resource.retain();
          publish(resource.value);
          onCleanup(release);
        },
        { immediate: true, flush: 'sync' },
      );
    } else if (typeof initial.handle === 'string') {
      const name = initial.handle;
      const handle = useDefaultThreeHandle();
      watch(
        handle,
        (value) => {
          if (value !== undefined) publish(Object.freeze({ handle: value, root: value(name) }));
        },
        { immediate: true, flush: 'sync' },
      );
    } else {
      publish(selectRoot(initial.handle));
    }
    provide(glyphContextKey, shallowReadonly(context));
    return () => slots.default?.() ?? null;
  },
}) as unknown as GlyphProviderComponent;

function resolveVueTextFont(
  selection: VueFontSelectionInput,
  context: GlyphVueContext,
): FontSelectionInput<RasterFormatMetadata> | FontFaceSelection {
  if (typeof selection !== 'string') return selection;
  const face = context.fontFaces.get(selection) ?? resolveFontFace(selection);
  if (face === undefined) {
    throw new GlyphFontError('FONT_FACE_NOT_FOUND', `FontFace ${JSON.stringify(selection)} is not defined`);
  }
  return face;
}

/**
 * Missing loads start together so nested fonts never form a waterfall. A load that fails is thrown once, from a
 * watcher, so it reaches `onErrorCaptured` and `app.config.errorHandler` while the component keeps rendering what
 * it rendered.
 */
function createFontLoadTracker() {
  const revision = shallowRef(0);
  const requested = new WeakSet<FontFaceSelection>();
  const failures: unknown[] = [];
  const failureRevision = shallowRef(0);
  // The face store forgets a rejected load, so an unmarked failure would refetch and rethrow on every re-render.
  let failed = new WeakSet<FontFaceSelection>();
  let failedHandle: ThreeHandle | undefined;
  let active = true;
  onScopeDispose(() => {
    active = false;
  });
  return {
    ensureLoaded(handle: ThreeHandle, selections: readonly FontFaceSelection[]): boolean {
      void revision.value;
      if (failedHandle !== handle) {
        failed = new WeakSet();
        failedHandle = handle;
      }
      const marks = failed;
      let ready = true;
      for (const selection of selections) {
        if (isThreeHandleFontLoaded(handle, selection)) continue;
        ready = false;
        if (requested.has(selection) || marks.has(selection)) continue;
        requested.add(selection);
        loadThreeHandleFont(handle, selection).then(
          () => {
            requested.delete(selection);
            if (active) revision.value += 1;
          },
          (error: unknown) => {
            requested.delete(selection);
            marks.add(selection);
            if (!active) return;
            failures.push(error);
            failureRevision.value += 1;
          },
        );
      }
      return ready;
    },
    failureRevision,
    /** Throws the loads that failed since it last ran, once. */
    throwFailures(): void {
      const found = failures.splice(0);
      if (found.length === 1) throw found[0];
      if (found.length > 1) throw new AggregateError(found, 'Glyph FontFace loads failed');
    },
  };
}

function createFontLeases() {
  const leases = new Map<FontFaceSelection, Font<RasterFormatMetadata>>();
  const release = (keep?: ReadonlySet<FontFaceSelection>): void => {
    for (const [selection, font] of leases) {
      if (keep?.has(selection) === true) continue;
      leases.delete(selection);
      font.dispose();
    }
  };
  onScopeDispose(() => release());
  return {
    acquire(handle: ThreeHandle, selection: FontFaceSelection): Font<RasterFormatMetadata> {
      const existing = leases.get(selection);
      if (existing !== undefined && !existing.disposed) return existing;
      const font = acquireThreeHandleFont(handle, selection);
      leases.set(selection, font);
      return font;
    },
    // Call only after the object applied the new state.
    prune(keep: ReadonlySet<FontFaceSelection>): void {
      release(keep);
    },
  };
}

type DesiredVueText = Omit<
  Partial<StandaloneTextProperties<RasterFormatMetadata>>,
  'constraints' | 'layout' | 'style'
> & {
  readonly font: FontSelectionInput<RasterFormatMetadata>;
  readonly text: FormattedText<RasterFormatMetadata>;
  readonly constraints: Constraints;
  readonly layout: ParagraphLayout;
  readonly style: TextStyle;
};

type TextConstructorArguments = readonly [
  typeof threeTextConstructionToken,
  StandaloneTextProperties<RasterFormatMetadata>,
  ThreeRootHost,
];

interface TextPublication {
  readonly key: string;
  readonly args: TextConstructorArguments;
}

const textPropDefinitions = {
  font: { type: null as unknown as PropType<VueFontSelectionInput>, required: false },
  textStyle: { type: null as unknown as PropType<PropertyList<TextStyle>>, required: false },
  layout: { type: null as unknown as PropType<PropertyList<ParagraphLayout>>, required: false },
  constraints: { type: null as unknown as PropType<PropertyList<Constraints>>, required: false },
  flow: { type: null as unknown as PropType<TextFlow>, required: false },
  rasterPixelRatio: { type: Number, required: false },
  material: { type: null as unknown as PropType<ThreeTextMaterial>, required: false },
  // A Boolean-typed prop coerces absence to `false`; an untyped prop keeps `undefined` so Three's default rules.
  pixelSnapping: { type: null as unknown as PropType<boolean>, required: false },
} as const;

interface GlyphFrame {
  references: number;
  readonly release: () => void;
}

const glyphFrames = new WeakMap<object, Map<ThreeRoot, GlyphFrame>>();

/**
 * Joins one Glyph root to one Tres canvas while any Text of that root is mounted in it: the root learns its Scene
 * before the first traversal, so every frame is prepared at the front of the Scene, and a setter that leaves
 * the root needing a frame invalidates an on-demand render loop. A render reports a failure instead of throwing it
 * into the canvas's loop.
 */
function retainGlyphFrame(
  root: ThreeRoot,
  scene: Parameters<ThreeRoot['attach']>[0],
  invalidate: () => void,
): () => void {
  let frames = glyphFrames.get(scene);
  if (frames === undefined) {
    frames = new Map();
    glyphFrames.set(scene, frames);
  }
  let frame = frames.get(root);
  if (frame === undefined) {
    // One function for each canvas: they may share `invalidate`.
    const leaveFrameRequests = joinFrameRequests(root, () => invalidate());
    markFrameworkScene(scene);
    try {
      root.attach(scene);
    } catch {
      // A root that already lives in another Scene keeps it; its own traversal reports the conflict.
    }
    const owned = frames;
    frame = {
      references: 0,
      release: () => {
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

/** Vue paragraph component backed by one retained Three text instance. Nested `Text` children are inline runs. */
export const Text: TextComponent = defineComponent({
  name: 'GlyphText',
  inheritAttrs: false,
  props: textPropDefinitions,
  emits: {
    /**
     * The text and what its `measure()` returns, after it is first prepared and whenever that summary changes,
     * before the frame that draws it. A handler may move other objects; writing a layout input of any text throws.
     */
    layout: (_text: ThreeText<RasterFormatMetadata>, _layout: ParagraphLayoutSummary) => true,
  },
  setup(props, { slots, attrs, emit, expose }) {
    const context = useSelectedGlyphContext();
    const tres = useTresContext();
    const { invalidate } = tres.renderer;
    const instance = shallowRef<ThreeText<RasterFormatMetadata> | undefined>();
    const reportLayout = (text: ThreeText<RasterFormatMetadata>, layout: ParagraphLayoutSummary): void =>
      emit('layout', text, layout);
    // Only a text someone listens to keeps its summary current and waits for its handler before it is drawn.
    const component = getCurrentInstance();
    const observesLayout = (): boolean => component?.vnode.props?.['onLayout'] !== undefined;
    let releaseFrame: (() => void) | undefined;
    const joinCanvas = (): void => {
      releaseFrame?.();
      const root = context.value?.root;
      releaseFrame =
        root === undefined
          ? undefined
          : retainGlyphFrame(root, tres.scene.value as unknown as Parameters<ThreeRoot['attach']>[0], invalidate);
    };
    onMounted(joinCanvas);
    // A Text mounted while `glyph.init()` was pending or failed has no root until a later attempt succeeds.
    watch(() => context.value?.root, joinCanvas, { flush: 'post' });
    onBeforeUnmount(() => releaseFrame?.());
    const loads = createFontLoadTracker();
    watch(loads.failureRevision, loads.throwFailures);
    const leases = createFontLeases();
    let publication: TextPublication | undefined;
    let desired: DesiredVueText | undefined;
    const attempt = createInputAttempts();
    let desiredSelections: ReadonlySet<FontFaceSelection> = new Set();
    expose({ instance });

    const apply = (): void => {
      const object = instance.value;
      if (object === undefined || publication === undefined || desired === undefined) return;
      markFrameworkScene(object);
      object.onLayout = observesLayout() ? reportLayout : undefined;
      // An invalid prop throws to an `onErrorCaptured` inside the canvas; the text keeps its previous value.
      const update = desired;
      const applied = attempt([context.value?.root, update], () => {
        if (updateTextFromFramework(object, desiredTextUpdate(update))) invalidate();
      });
      if (applied) leases.prune(desiredSelections);
    };
    onMounted(apply);
    onUpdated(apply);

    return (): VNode | null => {
      assertNoHandleAttribute(attrs, 'Text');
      const selected = context.value;
      if (selected === undefined) return null;
      const { handle, root } = selected;
      assertUsableHandle(handle);
      assertUsableRoot(root);
      if (props.font === undefined) throw new TypeError('an outer Vue Text requires a font');
      const outerFont = resolveVueTextFont(props.font, selected);
      const flattened = flattenVueText(slots.default?.() as VNodeArrayChildren | undefined, {
        isText: (type) => type === Text,
        resolveFont: (selection) => resolveVueTextFont(selection, selected),
        namedFontFaces,
      });
      const selections = collectFontFaceSelections(outerFont, flattened.fontFaces);
      if (loads.ensureLoaded(handle, selections)) {
        const loaded = new Map<FontFaceSelection, Font<RasterFormatMetadata>>();
        for (const selection of selections) loaded.set(selection, leases.acquire(handle, selection));
        desiredSelections = new Set(selections);
        const next = desiredText(props, outerFont, flattened, loaded, desired);
        if (desired === undefined || !sameDesiredText(desired, next)) desired = next;
        const accepted = desired;

        const key = `${rootId(root)}:${props.pixelSnapping === true ? 'pixel-snapped' : 'unsnapped'}`;
        if (publication?.key !== key) {
          // Keep args stable while mounted. Pending fonts retain this publication and its host object.
          const tried = attempt([root, accepted], () => {
            const host = threeRootHost(root);
            assertTextProperties(host, accepted);
            publication = { key, args: [threeTextConstructionToken, accepted, host] };
          });
          if (!tried) return null;
        }
      }
      if (publication === undefined) return null;
      const { key: _key, ref: _ref, ...passThrough } = attrs;
      return h(`Tres${textTag}`, {
        ...passThrough,
        key: publication.key,
        args: publication.args,
        ref: (node: unknown) => {
          instance.value = node instanceof ThreeText ? (node as ThreeText<RasterFormatMetadata>) : undefined;
        },
      });
    };
  },
}) as unknown as TextComponent;

function collectFontFaceSelections(
  outer: FontSelectionInput<RasterFormatMetadata> | FontFaceSelection,
  nested: readonly FontFaceSelection[],
): readonly FontFaceSelection[] {
  // A face in a stack is loaded here like any other; the Three Text leases its Font when it binds the stack.
  const faces = namedFontFaces(outer).filter((face) => !nested.includes(face));
  if (faces.length === 0) return nested;
  return Object.freeze([...faces, ...nested]);
}

function loadedFont(
  selection: FontSelectionInput<RasterFormatMetadata> | FontFaceSelection,
  loaded: ReadonlyMap<FontFaceSelection, Font<RasterFormatMetadata>>,
): FontSelectionInput<RasterFormatMetadata> {
  return isFontFaceSelection(selection) ? loaded.get(selection)! : selection;
}

function desiredText(
  props: Readonly<{
    textStyle?: PropertyList<TextStyle> | undefined;
    layout?: PropertyList<ParagraphLayout> | undefined;
    constraints?: PropertyList<Constraints> | undefined;
    flow?: TextFlow | undefined;
    rasterPixelRatio?: number | undefined;
    material?: ThreeTextMaterial | undefined;
    pixelSnapping?: boolean | undefined;
  }>,
  outerFont: FontSelectionInput<RasterFormatMetadata> | FontFaceSelection,
  flattened: PendingFlattenedVueText,
  loaded: ReadonlyMap<FontFaceSelection, Font<RasterFormatMetadata>>,
  previous?: DesiredVueText,
): DesiredVueText {
  // A stack naming FontFaces stays one here; the Three Text leases their Fonts when it binds the stack.
  const spans = flattened.spans.map((span) => {
    const { font, ...properties } = span;
    return Object.freeze({ ...properties, ...(font === undefined ? {} : { font: loadedFont(font, loaded) }) });
  });
  return Object.freeze({
    font: loadedFont(outerFont, loaded),
    text: Object.freeze({
      text: flattened.text,
      spans: inheritTextSpans(spans),
    }) as FormattedText<RasterFormatMetadata>,
    style: snapshotReactivePropertyList(props.textStyle, 'Text style', previous?.style),
    layout: snapshotReactivePropertyList(props.layout, 'Text layout', previous?.layout),
    constraints: snapshotReactivePropertyList(props.constraints, 'Text constraints', previous?.constraints),
    ...(props.flow === undefined ? {} : { flow: snapshotReactiveProperty(props.flow, previous?.flow) }),
    ...(props.rasterPixelRatio === undefined ? {} : { rasterPixelRatio: props.rasterPixelRatio }),
    ...(props.material === undefined ? {} : { material: props.material }),
    ...(props.pixelSnapping === undefined ? {} : { pixelSnapping: props.pixelSnapping }),
  });
}

/** Whether two renders describe the same text. What `desiredText` snapshots keeps its identity while it is equal. */
function sameDesiredText(left: DesiredVueText, right: DesiredVueText): boolean {
  return (
    left.font === right.font &&
    left.style === right.style &&
    left.layout === right.layout &&
    left.constraints === right.constraints &&
    left.flow === right.flow &&
    Object.is(left.rasterPixelRatio, right.rasterPixelRatio) &&
    left.material === right.material &&
    left.pixelSnapping === right.pixelSnapping &&
    left.text.text === right.text.text &&
    left.text.spans.length === right.text.spans.length &&
    left.text.spans.every((span, index) => {
      const { font, material, ...style } = span as typeof span & { readonly material?: unknown };
      const other = right.text.spans[index]! as typeof span & { readonly material?: unknown };
      const { font: otherFont, material: otherMaterial, ...otherStyle } = other;
      return font === otherFont && material === otherMaterial && sameSnapshot(style, otherStyle);
    })
  );
}

/** Vue retained batching boundary for descendant Text components. */
export const TextGroup: TextGroupComponent = defineComponent({
  name: 'GlyphTextGroup',
  inheritAttrs: false,
  props: {
    batching: { type: String as PropType<TextGroupOptions['batching']>, required: false },
    renderOrder: { type: Number, required: false },
    material: { type: null as unknown as PropType<ThreeTextMaterial>, required: false },
    pixelSnapping: { type: null as unknown as PropType<boolean>, required: false },
  },
  setup(props, { slots, attrs, expose }) {
    const context = useSelectedGlyphContext();
    const { invalidate } = useTresContext().renderer;
    const instance = shallowRef<ThreeTextGroup | undefined>();
    expose({ instance });
    // Constructed again for another root or `pixelSnapping`, which a mounted group cannot change.
    const publication = shallowRef<{
      readonly key: string;
      readonly args: ConstructorParameters<typeof ThreeTextGroup>;
    }>();
    watch(
      [
        () => context.value?.root,
        () => props.pixelSnapping,
        () => props.batching,
        () => props.material,
        () => props.renderOrder,
        instance,
      ],
      ([root]) => {
        if (root === undefined) return;
        assertUsableRoot(root);
        const key = `${rootId(root)}:${props.pixelSnapping === true ? 'pixel-snapped' : 'unsnapped'}`;
        if (publication.value?.key !== key) {
          publication.value = { key, args: textGroupArguments(threeRootHost(root), props) };
        } else if (instance.value !== undefined && applyTextGroupOptions(instance.value, props)) invalidate();
      },
      { immediate: true },
    );

    return (): VNode | null => {
      assertNoHandleAttribute(attrs, 'TextGroup');
      const selected = context.value;
      if (selected === undefined) return null;
      assertUsableHandle(selected.handle);
      assertUsableRoot(selected.root);
      if (publication.value === undefined) return null;
      const { key: _key, ref: _ref, ...passThrough } = attrs;
      return h(
        `Tres${textGroupTag}`,
        {
          ...passThrough,
          ...publication.value,
          ref: (node: unknown) => {
            instance.value = node instanceof ThreeTextGroup ? node : undefined;
          },
        },
        slots.default?.(),
      );
    };
  },
}) as unknown as TextGroupComponent;

type SelectedHookFontConfig<Format> = Readonly<{ format: FontFaceFormatInput<Format> }>;
type DefaultHookFontConfig = Readonly<{ format?: FontFaceFormat }>;

type TechniqueOfHookFormat<Format> = Format extends RasterFormatMetadata
  ? Format
  : Format extends { readonly raster: infer Technique extends RasterFormatMetadata }
    ? Technique
    : RasterFormatMetadata;

export interface UseFontResult<Technique extends RasterFormatMetadata> {
  readonly font: Readonly<ShallowRef<Font<Technique> | undefined>>;
  readonly error: Readonly<ShallowRef<unknown>>;
  /**
   * Resolves with the mounted lease; `await` it in an async setup to integrate with `<Suspense>`. It rejects with a
   * failed font load. A failed `glyph.init()` is thrown to `onErrorCaptured` instead, and `ready` keeps waiting for the
   * one that succeeds.
   */
  readonly ready: Promise<Font<Technique>>;
}

interface VueFontFaceResource {
  readonly handle: ThreeHandle;
  readonly face: FontFace;
  readonly ready: Promise<void>;
  readonly status: 'pending' | 'fulfilled' | 'rejected';
  pinPreload(): void;
  retain(): () => void;
  clear(): void;
}

interface DefaultFontPreload {
  promise: Promise<void>;
  resource: VueFontFaceResource | undefined;
}

const vueFontFaces = new WeakMap<ThreeHandle, Map<string, VueFontFaceResource>>();
const defaultFontPreloads = new Map<string, DefaultFontPreload>();

/** Load and retain one immutable mounted Font lease through the selected handle for the component scope. */
export function useFont(input: FontFaceSource): UseFontResult<RasterFormatMetadata>;
export function useFont<const Format>(
  input: FontFaceSource,
  config: SelectedHookFontConfig<Format>,
): UseFontResult<TechniqueOfHookFormat<Format>>;
export function useFont(
  input: FontFaceSource,
  config: DefaultHookFontConfig = {},
): UseFontResult<RasterFormatMetadata> {
  const context = useSelectedGlyphContext();
  const font = shallowRef<Font<RasterFormatMetadata> | undefined>();
  const error = shallowRef<unknown>();
  const settled = Promise.withResolvers<Font<RasterFormatMetadata>>();
  // A consumer that never awaits `ready` must not surface an unhandled rejection; `error` still carries it.
  settled.promise.catch(() => undefined);
  watch(
    () => context.value?.handle,
    (handle, _previous, onCleanup) => {
      if (handle === undefined) return;
      const resource = vueFontFaceResource(handle, input, config);
      const releaseResource = resource.retain();
      let mounted: Font<RasterFormatMetadata> | undefined;
      let active = true;
      resource.ready.then(
        () => {
          if (!active) return;
          mounted = acquireThreeHandleFont(handle, resource.face);
          font.value = mounted;
          settled.resolve(mounted);
        },
        (failure: unknown) => {
          if (!active) return;
          error.value = failure;
          settled.reject(failure);
        },
      );
      onCleanup(() => {
        active = false;
        font.value = undefined;
        mounted?.dispose();
        mounted = undefined;
        releaseResource();
      });
    },
    { immediate: true, flush: 'sync' },
  );
  return Object.freeze({ font: shallowReadonly(font), error: shallowReadonly(error), ready: settled.promise });
}

/** Start the same default-handle load before a component requests it. */
export function preloadFont(input: FontFaceSource): Promise<void>;
export function preloadFont<const Format>(input: FontFaceSource, config: SelectedHookFontConfig<Format>): Promise<void>;
export function preloadFont(input: FontFaceSource, config: DefaultHookFontConfig = {}): Promise<void> {
  const key = fontResourceKey(input, config.format);
  const existing = defaultFontPreloads.get(key);
  if (existing !== undefined) return existing.promise;
  const preload: DefaultFontPreload = { promise: Promise.resolve(), resource: undefined };
  preload.promise = defaultThreeHandle
    .load()
    .then((handle) => {
      if (defaultFontPreloads.get(key) !== preload) return;
      const rejected = vueFontFaces.get(handle)?.get(key);
      if (rejected?.status === 'rejected') rejected.clear();
      const resource = vueFontFaceResource(handle, input, config);
      preload.resource = resource;
      resource.pinPreload();
      return resource.ready;
    })
    .catch((error: unknown) => {
      if (defaultFontPreloads.get(key) === preload) defaultFontPreloads.delete(key);
      throw error;
    });
  defaultFontPreloads.set(key, preload);
  return preload.promise;
}

/** Release a preloaded default-handle resource without invalidating mounted Font leases. */
export function clearFont(input: FontFaceSource): void;
export function clearFont<const Format>(input: FontFaceSource, config: SelectedHookFontConfig<Format>): void;
export function clearFont(input: FontFaceSource, config: DefaultHookFontConfig = {}): void {
  const key = fontResourceKey(input, config.format);
  const preload = defaultFontPreloads.get(key);
  defaultFontPreloads.delete(key);
  preload?.resource?.clear();
  const handle = defaultThreeHandle.ready();
  if (handle !== undefined) vueFontFaces.get(handle)?.get(key)?.clear();
}

function vueFontFaceResource(
  handle: ThreeHandle,
  input: FontFaceSource,
  config: DefaultHookFontConfig,
): VueFontFaceResource {
  let cache = vueFontFaces.get(handle);
  if (cache === undefined) {
    cache = new Map();
    vueFontFaces.set(handle, cache);
  }
  const key = fontResourceKey(input, config.format);
  const existing = cache.get(key);
  // The face of a failed load is disposed, so a component mounted after it loads the font again.
  if (existing !== undefined && !existing.face.disposed) return existing;
  const face = config.format === undefined ? glyph.fontFace(input) : glyph.fontFace(input, { format: config.format });
  let references = 0;
  let releaseRevision = 0;
  let preloadPinned = false;
  let disposed = false;
  let status: VueFontFaceResource['status'] = 'pending';
  const releaseFace = (): void => {
    if (!face.disposed) face.dispose();
  };
  const ready = loadThreeHandleFont(handle, face).then(
    () => {
      status = 'fulfilled';
    },
    (error: unknown) => {
      status = 'rejected';
      preloadPinned = false;
      const preload = defaultFontPreloads.get(key);
      if (preload?.resource?.face === face) defaultFontPreloads.delete(key);
      releaseFace();
      throw error;
    },
  );
  const disposeIfUnused = (): void => {
    if (references !== 0 || preloadPinned || disposed) return;
    disposed = true;
    if (cache.get(key)?.face === face) cache.delete(key);
    releaseFace();
  };
  const resource: VueFontFaceResource = Object.freeze({
    handle,
    face,
    ready,
    get status(): VueFontFaceResource['status'] {
      return status;
    },
    pinPreload(): void {
      preloadPinned = true;
    },
    retain(): () => void {
      if (disposed) throw new Error('Vue cannot retain a disposed font resource');
      references += 1;
      releaseRevision += 1;
      preloadPinned = false;
      const preload = defaultFontPreloads.get(key);
      if (preload?.resource === resource) defaultFontPreloads.delete(key);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        references -= 1;
        const revision = ++releaseRevision;
        queueMicrotask(() => {
          if (references === 0 && releaseRevision === revision) disposeIfUnused();
        });
      };
    },
    clear(): void {
      preloadPinned = false;
      if (cache.get(key)?.face === face) cache.delete(key);
      disposeIfUnused();
    },
  });
  cache.set(key, resource);
  return resource;
}
