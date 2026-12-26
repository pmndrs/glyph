import { sameConstraintSizes } from '../text-anchor.js';
import * as THREE from 'three/webgpu';

import { type FormattedText, type ParagraphSpan, type TextInput } from '../formatted-text.js';
import type { Font } from '../font.js';
import { resolveFontFace, type FontFaceSelection, type FontFaceRasterOf } from '../font-face.js';
import { createGlyphPlacements, type GlyphPlacements } from '../glyph-placement.js';
import {
  replaceInText,
  type TextCaret,
  type TextDirection,
  type TextEditingQueries,
  type TextMovement,
  type TextPosition,
  type TextRange,
  type TextUnit,
} from '../text-editing.js';
import {
  copyGlyphLayoutInspection,
  type BorrowedGlyphLayout,
  type LayoutBox,
  type LayoutPoint,
  type GlyphLayoutColumns,
  type GlyphLayoutInspection,
  type ParagraphLayoutSummary,
} from '../layout.js';
import {
  immutableFontSelectionFonts,
  type FontFaceSelectionInput,
  type FontSelection,
  type FontSelectionInput,
  type FontStack,
} from '../loaded-font.js';
import { TextFontFaceLeases } from '../config/font-face-leases.js';
import { GlyphFontError } from '../loader.js';
import { configuredTextInspection, prepareGlyphFrame, publishGlyphFrame } from '../glyph.js';
import type { RasterFormatMetadata } from '../config/raster-format.js';
import { mergePropertyList } from '../property-list.js';
import type {
  GlyphBufferCapacity,
  ParagraphBaseProperties,
  Constraints,
  ParagraphLayout,
  PropertyList,
  TextFlow,
  TextStyle,
} from '../text-properties.js';
import {
  assertConstraints,
  assertParagraphLayout,
  assertTextStyleFeatureRanges,
  normalizeGlyphBufferCapacity,
  normalizeTextFlow,
} from '../text-properties.js';
import { assertTextEffectsSupported, normalizedColumns, replacedContent } from '../engine-encoding.js';
import type { GlyphCopy, GlyphRoot, GlyphRootServices, GlyphTextController, TransformUpdate } from '../config/glyph.js';
import {
  equalTextPropertySnapshots,
  isOwnedTextPropertySnapshot,
  reuseOrCreateTextPropertySnapshot,
  reuseOrCreateTextStyleSnapshot,
} from '../config/text-property.js';
import { ThreeCommandBufferRenderer } from './command-buffer-renderer.js';
import type { ThreeRootContext, ThreeTextMaterial } from './material.js';
import type { ThreeBindings, ThreeMaterialBinding } from './schema.js';
import { setThreeBatchScope } from './internal/batch-scope.js';
import { objectShadowFlags } from './internal/shadow-flags.js';
import { cullingScopeChanged, cullingTreeChanged, registerCullingScope } from './internal/culling-scope.js';
import { trackDrawRenderer } from './internal/draw-realizer.js';
import { mapTextSpanBindings, ownTextSpanRecords } from '../config/text-span-owner.js';
import type { ThreePublicationBoundary } from './internal/publication-boundary.js';
import type { ThreeRendererResources } from './internal/renderer-resources.js';
import { measureGlyphLayout, type ThreeGlyphGeometrySource, type ThreeGlyphMeasurement } from './glyph-measurement.js';
import { createGlyphs, setGlyphDrawOrder, type Glyphs } from './glyphs.js';
import { createDecorations, decorationDraws, type Decorations } from './decorations.js';
import {
  GlyphInputError,
  glyphInputError,
  GlyphLayoutPhaseError,
  PostCommitError,
  validatingInput,
} from '../glyph-error.js';
import { changesLayoutStyle, LAYOUT_PHASE_WRITE_MESSAGE } from '../text-mutation.js';
import { layoutCallbackFailure, RenderFailures, reportUncaught } from '../render-failures.js';

/** Package-private construction capability used by the Three handle and R3F adapter. */
export const threeTextConstructionToken: unique symbol = Symbol('pmndrs.glyph.three.construct');

/** Package-private host identity carried by callable handle/root proxies. */
const threeRootIdentity: unique symbol = Symbol('pmndrs.glyph.three.root');
const threeRootHosts = new WeakMap<object, ThreeRootHost>();
const detachedQueryOrder = 0xffff_ffff;
// Box3 requires a geometry marker before consulting an Object3D boundingBox.
const textBoundsGeometry = new THREE.BufferGeometry();

/** One inline Three text run with optional font fallback and material override. */
export type TextSpan<Format extends RasterFormatMetadata> = Omit<ParagraphSpan<Format>, 'font'> &
  Readonly<{ font?: FontSelection<Format>; material?: ThreeTextMaterial }>;

// Three orders paint by the scene graph and `renderOrder`; the core paragraph `order` is derived from traversal.
// A FontFace selection in the font, alone or in a stack, resolves to a Font from this handle when the text binds.
type TextBaseProperties<Format extends RasterFormatMetadata> = Omit<ParagraphBaseProperties<Format>, 'font' | 'order'> &
  Readonly<{ font: FontSelectionInput<Format> }>;

type TextContentProperties<Format extends RasterFormatMetadata> = Readonly<{ text: TextInput<Format> }>;

/** Complete desired state for one Three text paragraph. */
export type TextProperties<Format extends RasterFormatMetadata> = TextBaseProperties<Format> &
  TextContentProperties<Format> &
  Readonly<{ material?: ThreeTextMaterial }>;

/** Standalone Three text state plus an optional pixel-snap control. */
export type StandaloneTextProperties<Format extends RasterFormatMetadata> = TextProperties<Format> &
  Readonly<{ pixelSnapping?: boolean }>;

/**
 * What {@link Text.font} reads back: the `Font`, `FontStack` or FontFace selection the text was given. A FontFace keeps
 * the format it declared, so this names it without `Format`; that keeps `Text` covariant in `Format`, and
 * `createText()` accepts it back.
 */
export type TextFont<Format extends RasterFormatMetadata> =
  | FontSelection<Format>
  | FontStack<Format, Font<Format> | FontFaceSelection>
  | FontFaceSelection;

/** Partial desired-state replacement accepted by {@link Text.set}; explicit undefined clears material or flow. */
export type TextUpdate<Format extends RasterFormatMetadata> = Partial<
  Omit<TextBaseProperties<Format>, 'flow' | 'font'>
> &
  Readonly<{
    font?: FontFaceSelectionInput<Format>;
    text?: TextInput<Format>;
    material?: ThreeTextMaterial | undefined;
    flow?: TextFlow | undefined;
  }>;

/** Publication controls owned by every anonymous or named Three root. */
export interface ThreeRootOptions {
  readonly capacity?: GlyphBufferCapacity;
}

/** Construction options for one Three scene-hierarchy parent. */
export interface TextGroupOptions {
  /** Physical draw ownership without creating another semantic root or publication stream. Defaults to `auto`. */
  readonly batching?: TextGroupBatching;
  readonly renderOrder?: number;
  readonly material?: ThreeTextMaterial;
  /** Snap Bitmap vertices to physical pixels. */
  readonly pixelSnapping?: boolean;
}

/**
 * Controls where compatible descendant draws may coalesce.
 *
 * - `auto`: a top-level authored group owns a boundary; nested automatic groups inherit it.
 * - `shared`: join the nearest authored boundary, or the implicit root pool when none exists.
 * - `group`: force this group to own a nested boundary.
 */
export type TextGroupBatching = 'auto' | 'shared' | 'group';

/**
 * Observable publication state of one Three text instance. A text whose current input is not drawn is `pending`,
 * including one the engine refused: it draws nothing until its input changes, and the render threw the refusal.
 */
export type TextCommitState =
  | Readonly<{ status: 'unbound' }>
  | Readonly<{ status: 'pending' }>
  | Readonly<{ status: 'committed'; revision: number }>;

interface DesiredTextState<Format extends RasterFormatMetadata> {
  readonly font: FontSelection<Format>;
  readonly text: string;
  readonly spans: readonly TextSpan<Format>[];
  readonly style: TextStyle;
  readonly layout: ParagraphLayout;
  readonly constraints: Constraints;
  readonly flow?: TextFlow;
  readonly rasterPixelRatio?: number;
  readonly material?: ThreeTextMaterial;
}

const emptyTextSpans: readonly never[] = Object.freeze([]);
const noIncompleteGlyphs: readonly number[] = Object.freeze([]);

/** Desired inspection columns with the origin each glyph is currently drawn at. */
interface GlyphOrigins {
  readonly layout: GlyphLayoutInspection;
  readonly drawnX: Float32Array;
  readonly drawnY: Float32Array;
  readonly incomplete: readonly number[];
}

type PublicationFailure = Readonly<{ error: unknown }>;

const unstagedUpdate = Object.freeze({ staged: false, failure: undefined });
const stagedUpdate = Object.freeze({ staged: true, failure: undefined });

interface TextReconciler {
  desired<Format extends RasterFormatMetadata>(text: Text<Format>): DesiredTextState<Format>;
  desiredRevision(text: Text<RasterFormatMetadata>): number;
  update<Format extends RasterFormatMetadata>(text: Text<Format>, update: TextUpdate<Format>): boolean;
  root(text: Text<RasterFormatMetadata>): ThreeRootHost;
  markCommitted(text: Text<RasterFormatMetadata>, revision: number): void;
  boundsRequested(text: Text<RasterFormatMetadata>): boolean;
  publishMeasurement(text: Text<RasterFormatMetadata>, measurement: ParagraphLayoutSummary): void;
  bind(text: Text<RasterFormatMetadata>, binding: ThreeRootPublication, group: TextGroup | undefined): void;
  unbindFrom(text: Text<RasterFormatMetadata>, binding: ThreeRootPublication): void;
  transformFlushed(text: THREE.Object3D): void;
  transformSynchronized(text: Text<RasterFormatMetadata>): void;
}

let reconciler!: TextReconciler;

/**
 * @internal The Font, or stack of Fonts, a text binds, with each FontFace it names resolved to the Font the text
 * leases for it. Package tests observe those leases here; `text.font` returns what the caller gave.
 */
export function boundTextFont<Format extends RasterFormatMetadata>(text: Text<Format>): FontSelection<Format> {
  return reconciler.desired(text as unknown as Text<RasterFormatMetadata>).font as FontSelection<Format>;
}

/** One registered Text or ancestor, resolved when root membership was last read. */
interface TrackedNode {
  readonly node: THREE.Object3D;
  readonly scene: THREE.Scene | undefined;
  /** Last `visible` value the transform table was synchronized against; polled only for ancestors. */
  visible: boolean;
  ancestor: boolean;
}

/**
 * The trees in which Glyph-owned matrix updates are in progress. Three caches a parent's child count before visiting its
 * children, so while one runs no root may remove its private objects from that tree; the removal waits until the
 * traversal returns.
 */
const traversedTrees: THREE.Object3D[] = [];

function duringSceneTraversal(from: THREE.Object3D, visit: () => void): void {
  traversedTrees.push(topmostAncestor(from));
  try {
    visit();
  } finally {
    traversedTrees.pop();
  }
}

function topmostAncestor(object: THREE.Object3D): THREE.Object3D {
  let current = object;
  while (current.parent !== null) current = current.parent;
  return current;
}

class ThreePublicationObject extends THREE.Object3D {
  readonly #commit: () => void;

  constructor(commit: () => void) {
    super();
    this.#commit = commit;
  }

  override updateMatrixWorld(force?: boolean): void {
    super.updateMatrixWorld(force);
    duringSceneTraversal(this, this.#commit);
  }

  updateMatrixWorldWithoutCommit(force?: boolean): void {
    super.updateMatrixWorld(force);
  }
}

/**
 * The first child of a Scene that holds Glyph text. Three visits it before any other object computes its matrix,
 * so this is where a frame prepares its dirty text and runs layout callbacks: a callback that moves another
 * object is seen by that same traversal.
 */
class ThreePrepareObject extends THREE.Object3D {
  readonly #prepare: () => void;

  constructor(prepare: () => void) {
    super();
    this.#prepare = prepare;
    this.name = '@pmndrs/glyph-prepare';
    this.matrixAutoUpdate = false;
  }

  override updateMatrixWorld(): void {
    duringSceneTraversal(this, this.#prepare);
  }
}

/** A layout callback: the Text and what its `measure()` returns. */
export type TextLayoutCallback = (text: Text<RasterFormatMetadata>, layout: ParagraphLayoutSummary) => void;

/** Public terminal root selected from a Three handle. */
export interface ThreeRoot extends GlyphRoot {
  readonly handle: import('./schema.js').ThreeHandle;
  readonly textCount: number;
  readonly gpuBytes: number;
  material: ThreeTextMaterial | undefined;
  createText<Format extends RasterFormatMetadata>(properties: StandaloneTextProperties<Format>): Text<Format>;
  createText<const Selection extends FontFaceSelection | string>(
    properties: Omit<StandaloneTextProperties<FontFaceRasterOf<Selection>>, 'font'> & { readonly font: Selection },
  ): Text<FontFaceRasterOf<Selection>>;
  /** Another text's {@link Text.font}, passed back as it was read. */
  createText<Format extends RasterFormatMetadata>(
    properties: Omit<StandaloneTextProperties<Format>, 'font'> & { readonly font: TextFont<Format> },
  ): Text<Format>;
  createTextGroup(options?: TextGroupOptions): TextGroup;
  /** Runs when a setter leaves this root needing a frame; an on-demand render loop requests one here. */
  onInvalidate: (() => void) | undefined;
  /**
   * Tells the root which Scene its text lives in before the first traversal finds out, so the first frame is
   * prepared at the front of that Scene like every later one. Optional: without it the first frame is still
   * exact, at the cost of computing the Scene's matrices twice when a layout callback runs in it.
   */
  attach(scene: THREE.Scene): void;
}

/** @internal Resolve the package-owned host behind a public root or its lifecycle proxy. */
export function threeRootHost(root: ThreeRoot): ThreeRootHost {
  const identity = Reflect.get(root, threeRootIdentity);
  const host =
    (typeof identity === 'object' && identity !== null) || typeof identity === 'function'
      ? threeRootHosts.get(identity)
      : undefined;
  if (host === undefined) throw new TypeError('root was not created by a Glyph Three handle');
  return host;
}

class ThreePublicRoot implements ThreeRoot {
  readonly #host: ThreeRootHost;

  constructor(host: ThreeRootHost) {
    this.#host = host;
  }

  get [threeRootIdentity](): object {
    return this.#host;
  }

  get name(): string | undefined {
    return this.#host.name;
  }

  get handle(): import('./schema.js').ThreeHandle {
    return this.#host.handle;
  }

  get disposed(): boolean {
    return this.#host.disposed;
  }

  dispose(): void {
    this.#host.dispose();
  }

  get onInvalidate(): (() => void) | undefined {
    return this.#host.onInvalidate;
  }

  set onInvalidate(value: (() => void) | undefined) {
    this.#host.onInvalidate = value;
  }

  attach(scene: THREE.Scene): void {
    this.#host.attach(scene);
  }

  get textCount(): number {
    return this.#host.textCount;
  }

  get gpuBytes(): number {
    return this.#host.gpuBytes;
  }

  get material(): ThreeTextMaterial | undefined {
    return this.#host.material;
  }

  set material(value: ThreeTextMaterial | undefined) {
    this.#host.material = value;
  }

  createText<Format extends RasterFormatMetadata>(properties: StandaloneTextProperties<Format>): Text<Format>;
  createText<const Selection extends FontFaceSelection | string>(
    properties: Omit<StandaloneTextProperties<FontFaceRasterOf<Selection>>, 'font'> & { readonly font: Selection },
  ): Text<FontFaceRasterOf<Selection>>;
  /** Another text's {@link Text.font}, passed back as it was read. */
  createText<Format extends RasterFormatMetadata>(
    properties: Omit<StandaloneTextProperties<Format>, 'font'> & { readonly font: TextFont<Format> },
  ): Text<Format>;
  createText<Format extends RasterFormatMetadata>(
    properties:
      | StandaloneTextProperties<Format>
      | (Omit<StandaloneTextProperties<Format>, 'font'> & { readonly font: TextFont<Format> | string }),
  ): Text<Format> {
    return this.#host.createText(properties);
  }

  createTextGroup(options?: TextGroupOptions): TextGroup {
    return this.#host.createTextGroup(options);
  }
}

/**
 * The Scenes of React Three Fiber and Tres canvases a Glyph root was mounted in. Their loops call the render, and a throw
 * from it unmounts the one and stops the other, so a render of these Scenes reports failures instead of throwing them. A
 * Scene stays marked: a root whose texts are hidden or gone still takes part in its canvas's renders.
 */
const frameworkScenes = new WeakSet<object>();

/** @internal Marks the Scene `object` is, or is in: a Scene nested in a canvas's own may be rendered by itself. */
export function markFrameworkScene(object: THREE.Object3D): void {
  const scene = nearestScene(object);
  if (scene !== undefined) frameworkScenes.add(scene);
}

/** @internal Package-owned implementation behind one public Three root. */
export class ThreeRootHost {
  readonly name: string | undefined;
  readonly #fonts: import('../config/glyph.js').GlyphHandleFonts;
  readonly #services: GlyphRootServices<ThreeBindings, void, ThreePublicationBoundary>;
  readonly #resources: ThreeRendererResources;
  readonly #renderer: ThreeCommandBufferRenderer;
  readonly #texts = new Set<THREE.Object3D>();
  readonly #renderObject: ThreePublicationObject;
  readonly #prepareObject: ThreePrepareObject;
  /** A Scene named by `attach()` before any traversal discovered it. */
  #attachedScene: THREE.Scene | undefined;
  /**
   * How many `renderer.render` calls are inside one another on each counted Scene; any at all makes a traversal a nested
   * pass, and a Scene no longer counted takes its own with it.
   * A render is a synchronous call, so the count is only meaningful until the code that began it returns.
   */
  readonly #renderDepths = new Map<THREE.Scene, number>();
  #renderDepthExpires = false;
  /**
   * Runs once the call stack that began a render has unwound, when no render can still be in progress. Three
   * calls `onAfterRender` last and outside any `finally`, so a render that threw never ended the count it began.
   */
  readonly #expireRenderDepth = (): void => {
    this.#renderDepthExpires = false;
    this.#renderDepths.clear();
  };
  /** The Scenes whose renders are counted, each with what puts its hooks back. */
  readonly #countedScenes = new Map<THREE.Scene, () => void>();
  /** The private objects wait for a traversal to return before they move to the bound Scene or leave the old one. */
  #placementPending = false;
  /** A layout callback ran since the last point at which every matrix of the Scene was still to be computed. */
  #layoutCallbacksRan = false;
  /** The Scene's matrices are being recomputed after layout callbacks moved objects mid-traversal. */
  #resynchronizing = false;
  #capacityReported = false;
  /**
   * Failures found since this root's Scene last finished rendering, thrown from the end of the next render: a
   * refused paragraph, a fixed capacity exceeded, an exception from a layout callback, and whatever the engine
   * calls made by a traversal threw (a rejected publication, an engine restart).
   */
  readonly #renderFailures = new RenderFailures();
  onInvalidate: (() => void) | undefined;
  readonly #materialRootContext: ThreeRootContext;
  #publicRoot: ThreeRoot | undefined;
  #scene: THREE.Scene | undefined;
  #binding: ThreeRootPublication | undefined;
  #needsInitialTransformSync = false;
  #publicationCycleActive = false;
  #deferredTraversalFailure: PublicationFailure | undefined;
  /** Registered members currently attached to a Scene, in registration order; rebuilt only after a tree change. */
  #renderMemberCache: readonly Text<RasterFormatMetadata>[] = [];
  /** Every registered Text and each of its ancestors, with the nearest Scene resolved when membership was read. */
  #tracked = new Map<THREE.Object3D, TrackedNode>();
  /** Proper ancestors whose `visible` flag Three exposes only as a plain property. */
  #trackedAncestors: TrackedNode[] = [];
  #memberScene: THREE.Scene | undefined;
  #memberSceneConflict = false;
  /** Registration or ancestry changed since members were last read. */
  #membersDirty = true;
  /** A reconciliation input changed since the last traversal that found the binding current. */
  #reconcileDirty = true;
  readonly #dirtyTransforms: THREE.Object3D[] = [];
  #fullTransformSync = true;
  /** The publication object is not the last child of its Scene, so some Texts are traversed after it. */
  #publishesBeforeLateTexts = false;
  /** A Text of this root has stated `castShadow` or `receiveShadow`; until then nothing reads them. */
  #shadowsStated = false;
  /**
   * A Scene traversal has reached the publication object, so every member traversed before it has reported its
   * current world matrix and every member after it will; outside that window a publication recomputes each row.
   */
  #traversalPublishing = false;
  readonly #renderObjectWorld = new Float64Array(16);
  /** Texts whose preparation the engine refused, with the refusal already deferred for each. */
  readonly #refusedTexts = new Map<Text<RasterFormatMetadata>, unknown>();
  readonly #onTreeChange = (): void => {
    this.#membersDirty = true;
    this.#reconcileDirty = true;
    cullingTreeChanged();
  };
  #capacity: GlyphBufferCapacity;
  #material: ThreeTextMaterial | undefined;
  #disposed = false;

  get handle(): import('./schema.js').ThreeHandle {
    if (this.#publicRoot === undefined) throw new Error('Three root public identity has not been bound');
    return this.#publicRoot.handle;
  }

  /** Ordinary applications obtain roots by calling a Three handle. */
  constructor(
    token: typeof threeTextConstructionToken,
    name: string | undefined,
    fonts: import('../config/glyph.js').GlyphHandleFonts,
    services: GlyphRootServices<ThreeBindings, void, ThreePublicationBoundary>,
    resources: ThreeRendererResources,
    options: ThreeRootOptions,
  ) {
    if (token !== threeTextConstructionToken) {
      throw new TypeError('Three roots must be selected from a Glyph Three handle');
    }
    this.name = name;
    this.#fonts = fonts;
    this.#services = services;
    this.#resources = resources;
    this.#capacity = normalizeGlyphBufferCapacity(
      options.capacity ?? { size: 4_096, policy: 'chunk' },
      'Three root capacity',
    );
    this.#renderObject = new ThreePublicationObject(() => this.#commitTraversal(true, true));
    this.#prepareObject = new ThreePrepareObject(() => this.#prepareTraversal());
    this.#renderObject.name = name === undefined ? '@pmndrs/glyph:anonymous' : `@pmndrs/glyph:${name}`;
    this.#renderObject.matrixAutoUpdate = false;
    this.#renderObject.addEventListener('removed', this.#onTreeChange);
    const implementation = this;
    this.#materialRootContext = Object.freeze({
      name,
      get scene(): THREE.Scene | undefined {
        return implementation.#scene;
      },
      renderObject: this.#renderObject,
    });
    threeRootHosts.set(this, this);
    this.#renderer = new ThreeCommandBufferRenderer(resources, {
      renderObject: this.#renderObject,
      root: this,
      visibleObject: (object) => this.visible(object),
      anchorOffset: (object, preparing) => this.#binding?.anchorOffset(object, preparing),
      get retainsSynchronizedTransforms(): boolean {
        return implementation.#traversalPublishing;
      },
      get shadowFlags() {
        return implementation.#shadowsStated ? objectShadowFlags : undefined;
      },
    });
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  get textCount(): number {
    return this.#texts.size;
  }

  get gpuBytes(): number {
    return this.#binding?.gpuBytes ?? 0;
  }

  get material(): ThreeTextMaterial | undefined {
    return this.#material;
  }
  set material(value: ThreeTextMaterial | undefined) {
    this.setMaterial(value);
  }

  setMaterial(value: ThreeTextMaterial | undefined): void {
    this.#assertActive();
    if (this.#material === value) return;
    this.assertMutationAllowed();
    this.#material = value;
    this.invalidateMaterial();
  }

  createText<Format extends RasterFormatMetadata>(
    properties:
      | StandaloneTextProperties<Format>
      | (Omit<StandaloneTextProperties<Format>, 'font'> & { readonly font: TextFont<Format> | string }),
  ): Text<Format> {
    this.#assertActive();
    this.assertMutationAllowed();
    const font = this.#resolveFontSelection(properties.font);
    return new Text(
      threeTextConstructionToken,
      (font === properties.font ? properties : { ...properties, font }) as StandaloneTextProperties<Format>,
      this,
    );
  }

  createTextGroup(options: TextGroupOptions = {}): TextGroup {
    this.#assertActive();
    return new TextGroup(threeTextConstructionToken, options, this);
  }

  /** @internal Restrict the configured root proxy to the application-facing ThreeRoot contract. */
  publicRoot(): ThreeRoot {
    return new ThreePublicRoot(this);
  }

  /** @internal Host cleanup invoked after core stops publication for this root. */
  disposeHost(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#finishPublicationCycle();
    this.#renderFailures.clear();
    try {
      this.#binding?.dispose();
      this.#binding = undefined;
    } finally {
      threeRootHosts.delete(this);
      this.#renderObject.removeEventListener('removed', this.#onTreeChange);
      this.#untrackAll();
      this.#scene = undefined;
      this.#countRenders();
      this.#placeSceneObjects();
    }
  }

  dispose(): void {
    this.disposeHost();
  }

  /** @internal Core services and renderer used by this root recipe. */
  get services(): GlyphRootServices<ThreeBindings, void, ThreePublicationBoundary> {
    return this.#services;
  }

  /** @internal Reject host lifecycle mutation while this root belongs to an active engine settlement. */
  preflightLifecycleMutation(): void {
    this.#services._preflightLifecycleMutation();
  }

  /** @internal Built-in Three decoder installed by the root recipe. */
  get renderer(): ThreeCommandBufferRenderer {
    return this.#renderer;
  }

  /** @internal Renderer resources shared by detached copies from this handle. */
  get rendererResources(): ThreeRendererResources {
    return this.#resources;
  }

  /** @internal The handle's FontFace store, from which a text leases the Font of each face it names. */
  get fonts(): import('../config/glyph.js').GlyphHandleFonts {
    return this.#fonts;
  }

  /** @internal Acquire one mounted immutable Font from this handle's loaded FontFace cache. */
  acquireFont<const Selection extends FontFaceSelection>(selection: Selection): Font<FontFaceRasterOf<Selection>> {
    return this.#fonts.acquire(selection);
  }

  /** @internal Read readiness for React without observing or creating a Promise. */
  isFontLoaded(selection: FontFaceSelection): boolean {
    return this.#fonts.isLoaded(selection);
  }

  /** @internal Load the exact technique selected by this root's owning handle. */
  loadFont<const Selection extends FontFaceSelection>(selection: Selection): Promise<Selection> {
    return this.#fonts.load(selection);
  }

  /** @internal Config schema boundary for this publication root. */
  boundary(material: ThreeTextMaterial | undefined): ThreePublicationBoundary {
    return Object.freeze({
      renderObject: this.#renderObject,
      root: this.#materialRootContext,
      material,
    });
  }

  /** @internal Connect renderer-facing root metadata to the public lifecycle proxy. */
  bindPublicRoot(root: ThreeRoot): void {
    if (this.#publicRoot !== undefined && this.#publicRoot !== root) {
      throw new Error('Three root public identity was already bound');
    }
    this.#publicRoot = root;
  }

  /** @internal Register one retained leaf with this publication root. */
  register(text: THREE.Object3D): void {
    this.#assertActive();
    this.assertMutationAllowed();
    this.#texts.add(text);
    this.#onTreeChange();
    try {
      // Later members keep their staged order: the reconcile every publication runs first restates the whole
      // render order, so mounting stages only the entering Text instead of rescanning every member.
      if (text instanceof Text) this.#rootBinding().appendText(text, this.#texts.size - 1);
    } catch (error) {
      this.#texts.delete(text);
      if (this.#texts.size === 0) {
        this.#binding?.dispose();
        this.#binding = undefined;
      }
      throw error;
    }
  }

  /** @internal Remove one retained leaf from this publication root. */
  unregister(text: THREE.Object3D): void {
    if (!this.#disposed) this.preflightLifecycleMutation();
    if (text instanceof Text) {
      this.#binding?.removeText(text);
      this.#refusedTexts.delete(text);
    }
    this.#texts.delete(text);
    this.#onTreeChange();
    if (this.#texts.size === 0) this.#untrackAll();
    if (this.#texts.size !== 0 || this.#binding === undefined) return;
    // Keep the root publisher alive until its queued Rust removals can settle.
    // The empty adapter is reusable; root teardown remains its terminal owner.
    this.#scene = undefined;
    this.#countRenders();
    // An application may be disposing its scene from inside its own `traverse()`, which nothing here can see.
    this.#placeSceneObjects(true);
  }

  /** @internal Invalidate inherited material state after a root or TextGroup change; only setters call this. */
  invalidateMaterial(): void {
    this.#reconcileDirty = true;
    this.#binding?.invalidateMaterial();
    // A forced re-shape does not pass the planner's dirty observer, so ask the host for the frame here.
    this.notifyInvalidated();
  }

  /** @internal Reject host-side mutation while this root owns a staged publication. */
  assertMutationAllowed(): void {
    this.#assertActive();
    this.#services.assertMutationAllowed();
  }

  /** @internal Release one retiring group from presentation. */
  retireGroup(): void {
    this.preflightLifecycleMutation();
    this.invalidateMaterial();
  }

  /** @internal Measure one root member through the root-owned planner. */
  measurement(text: THREE.Object3D): ParagraphLayoutSummary {
    this.#assertMember(text);
    return this.#rootBinding().measurement(text);
  }

  /** @internal Measure one root member with authoritative positioned ink bounds. */
  measurementWithInk(text: THREE.Object3D): ParagraphLayoutSummary {
    this.#assertMember(text);
    return this.#rootBinding().measurementWithInk(text);
  }

  /** @internal Inspect one root member through the root-owned planner. */
  inspection(text: THREE.Object3D): GlyphLayoutInspection {
    this.#assertMember(text);
    return this.#rootBinding().inspection(text);
  }

  /** @internal Query desired placements without publishing renderer state. */
  glyphPlacements(text: THREE.Object3D): GlyphPlacements | undefined {
    if (this.#disposed) return undefined;
    this.#assertMember(text);
    return this.#rootBinding().glyphPlacements(text);
  }

  /** @internal Query desired columns and their drawn origins without building placement objects. */
  glyphOrigins(text: THREE.Object3D): GlyphOrigins | undefined {
    if (this.#disposed) return undefined;
    this.#assertMember(text);
    return this.#rootBinding().glyphOrigins(text);
  }

  /** @internal Borrow one root member's positioned layout for a synchronous callback. */
  readGlyphs<Result>(text: THREE.Object3D, read: (glyphs: BorrowedGlyphLayout) => Result): Result {
    this.#assertMember(text);
    return this.#rootBinding().readGlyphs(text, read);
  }

  /** @internal The editing queries of one root member. */
  editing(text: THREE.Object3D): TextEditingQueries {
    this.#assertMember(text);
    return this.#rootBinding().editing(text);
  }

  /** @internal Return the publication-facing view after authenticating root membership. */
  member(text: THREE.Object3D): Text<RasterFormatMetadata> {
    if (!(text instanceof Text) || !this.#texts.has(text)) throw new Error('Text does not belong to this Three root');
    return text;
  }

  /** @internal Cheap host-tree observation; semantic publication waits for the root draw traversal. */
  observeHostTree(text: THREE.Object3D): void {
    if (this.#disposed) return;
    const scene = nearestScene(text);
    if (scene === this.#scene && (scene === undefined || this.#renderObject.parent === scene)) return;
    duringSceneTraversal(scene ?? text, () => {
      this.#services.invalidate();
      if (this.#bindScene()) this.#commitTraversal(false);
    });
  }

  /** @internal Whether a traversed Text must re-observe its host tree before the next publication. */
  get reconcileDirty(): boolean {
    return this.#reconcileDirty;
  }

  /** @internal A reconciliation input that Three exposes only as a plain property changed. */
  markReconcileDirty(): void {
    this.#reconcileDirty = true;
  }

  /**
   * @internal A traversed Text observed its `castShadow` or `receiveShadow` change. The flags are no input of a
   * publication: the Text reports the change as it reports a move.
   */
  shadowsChanged(flags: number): void {
    if (flags !== 0) this.#shadowsStated = true;
  }

  /** @internal A Text or one of its ancestors was reparented without a registration change. */
  markTreeDirty(): void {
    this.#onTreeChange();
  }

  /** @internal A committed placement moved one Text without a renderer publication of its transform. */
  queueTransform(text: THREE.Object3D): void {
    if (this.#scene === undefined) this.#fullTransformSync = true;
    else this.#dirtyTransforms.push(text);
  }

  /** @internal One traversed Text observed a new world matrix or own visibility. */
  transformChanged(text: THREE.Object3D): void {
    if (this.#scene === undefined) {
      // No traversal will flush a list; the next bound publication synchronizes every transform.
      this.#fullTransformSync = true;
      reconciler.transformFlushed(text);
      return;
    }
    if (!this.#publishesBeforeLateTexts) {
      this.#dirtyTransforms.push(text);
      return;
    }
    // This Text may be traversed after the publication object, whose flush has then already run this frame.
    reconciler.transformFlushed(text);
    try {
      this.#binding?.syncTransforms(true, [{ transform: text }]);
    } catch {
      // The next traversal repeats the synchronization for every member and attributes its failure.
      this.#fullTransformSync = true;
    }
  }

  /** @internal Publish directly observed TextGroup presentation and synchronize its retained draw scope. */
  observeGroupPresentation(group: TextGroup): void {
    if (this.#disposed || this.#binding === undefined) return;
    const renderOrderChanged = observeTextGroupRenderOrder(group);
    if (this.#renderer.hasBatchVisibilityScope(group)) {
      const visible = this.visible(group);
      if (observeTextGroupVisibility(group, visible)) this.#renderer.synchronizeBatchVisibility(group, visible);
    }
    if (renderOrderChanged) this.#commitTraversal(true);
  }

  /** @internal Stable snapshot of every registered member used when a new Text enters this root. */
  members(): readonly Text<RasterFormatMetadata>[] {
    const members: Text<RasterFormatMetadata>[] = [];
    for (const text of this.#texts) {
      if (text instanceof Text && !text.disposed) members.push(text);
    }
    return members;
  }

  /** @internal Render-active members plus the one Text whose detached layout is being queried. */
  queryMembers(text: Text<RasterFormatMetadata>): readonly Text<RasterFormatMetadata>[] {
    // Queries may reenter from synchronous Three event listeners while a live traversal borrows the shared scratch.
    const members = [...this.#renderMembers()];
    if (nearestScene(text) === undefined) members.push(text);
    return members;
  }

  /** @internal Reconcile this root before the engine stages its contribution to `glyph.shape()`. */
  prepareShape(): import('../config/glyph.js').GlyphShapeOptions | false {
    this.#assertActive();
    this.#publicationCycleActive = true;
    this.#deferredTraversalFailure = undefined;
    const texts = this.#renderMembers();
    this.#needsInitialTransformSync ||= this.#bindScene();
    if (texts.length === 0) {
      if (this.#binding === undefined) {
        this.#finishPublicationCycle();
        return false;
      }
      if (this.#reconcileDirty) this.#binding.reconcile([]);
    } else if (this.#reconcileDirty || this.#binding === undefined) {
      // A clean root already staged every member through its setter; only a changed input needs the full pass.
      this.#rootBinding().reconcile(texts);
    }
    // The binding now restates every input this pass observed; a later change marks the root again.
    this.#reconcileDirty = false;
    const prepared = this.#binding?.prepareShape() ?? false;
    if (prepared === false) this.#finishPublicationCycle();
    const exceeded = this.#binding?.capacityExceeded;
    if (exceeded === undefined) this.#capacityReported = false;
    else if (!this.#capacityReported) {
      // A fixed capacity is a policy the author chose, not a failure of any text: say so once, at the root.
      this.#capacityReported = true;
      this.#deferRenderFailure(
        new RangeError(
          `Three root ${this.name === undefined ? '(unnamed)' : JSON.stringify(this.name)} capacity is fixed at ${String(exceeded.size)} text units and ${String(exceeded.required)} are needed; nothing new is drawn until it fits`,
        ),
      );
    }
    return prepared;
  }

  /** @internal Resolve anchors once this root's paragraphs are prepared, before its publication is staged. */
  resolvePreparedAnchors(): void {
    const binding = this.#binding;
    if (binding === undefined) return;
    binding.resolvePreparedAnchors();
    this.#reportRefusals(binding.refusals());
  }

  /**
   * Defers each refused preparation once: the text draws nothing, its siblings publish as usual, and the refusal,
   * whose message quotes the text, is thrown from the end of the render. A refusal ends when the text's input
   * changes; refused again after that, it is a new failure.
   */
  #reportRefusals(refusals: ReadonlyMap<Text<RasterFormatMetadata>, unknown>): void {
    for (const text of this.#refusedTexts.keys()) {
      if (!refusals.has(text)) this.#refusedTexts.delete(text);
    }
    for (const [text, refusal] of refusals) {
      if (Object.is(this.#refusedTexts.get(text), refusal)) continue;
      this.#refusedTexts.set(text, refusal);
      this.#deferRenderFailure(refusal);
    }
  }

  /**
   * @internal Runs each text's `onLayout` whose summary is new, after every root is prepared and before any is
   * published. Every due callback runs and the frame publishes; an exception a callback threw is the
   * application's own and is thrown from the end of the render, after the frame was drawn.
   */
  runLayoutPhase(): void {
    const binding = this.#binding;
    if (binding === undefined) return;
    for (const [text, layout] of binding.layoutsToNotify()) {
      if (text.disposed) continue;
      this.#layoutCallbacksRan = true;
      try {
        text.onLayout?.(text, layout);
      } catch (error) {
        this.#deferRenderFailure(layoutCallbackFailure(text.text, error));
      }
    }
  }

  /** @internal Makes the next frame run its layout phase although no text changed. */
  requestLayoutPhase(): void {
    try {
      this.#services.invalidate();
    } catch {
      // Inside a publication or the layout phase the root cannot be invalidated; the next change runs the phase.
    }
  }

  /** @internal A setter left this root needing a frame. */
  notifyInvalidated(): void {
    try {
      this.onInvalidate?.();
    } catch {
      // A frame request that fails must not turn a setter into a throw.
    }
  }

  /** @internal Apply adapter bookkeeping after this root's renderer accepts its command buffer. */
  acceptShape(): void {
    try {
      this.#binding?.acceptShape();
      // The failure is thrown from this settlement, so the engine call that published reports it.
      const publicationFailure = this.#renderer.takePublicationFailure() ?? this.#deferredTraversalFailure;
      if (this.#needsInitialTransformSync) {
        try {
          this.#syncTransforms(false);
          this.#needsInitialTransformSync = false;
        } catch (error) {
          if (publicationFailure === undefined) throw error;
          // Initial synchronization cannot replace the accepted publication failure thrown below.
        }
      }
      if (publicationFailure !== undefined) throw publicationFailure.error;
    } finally {
      this.#finishPublicationCycle();
    }
  }

  /** @internal Preserve the last accepted draw state after this root's rejected shape; the engine throws it. */
  rejectShape(): void {
    try {
      this.#renderer.takePublicationFailure();
      this.#binding?.rejectShape();
    } finally {
      this.#finishPublicationCycle();
    }
  }

  /** Synchronizes every retained transform; the per-frame path is {@link #flushTransforms}. */
  #syncTransforms(
    worldMatricesCurrent: boolean,
    texts: readonly Text<RasterFormatMetadata>[] = this.#renderMembers(),
  ): void {
    this.#fullTransformSync = true;
    const traversalParent = worldMatricesCurrent ? this.#renderObject.parent : null;
    const pendingBranches =
      traversalParent === null ? undefined : followingSiblingBranches(this.#renderObject, traversalParent);
    for (const text of texts) {
      if (
        !worldMatricesCurrent ||
        (traversalParent !== null &&
          pendingBranches !== undefined &&
          belongsToParentBranch(text, traversalParent, pendingBranches))
      ) {
        text.updateWorldMatrix(true, false);
      }
    }
    this.#renderObject.updateMatrixWorldWithoutCommit(true);
    this.#binding?.syncTransforms(worldMatricesCurrent);
    this.#clearDirtyTransforms();
    // Every member was just synchronized from its current world matrix, so its next visit has nothing to report.
    for (let index = 0; index < texts.length; index += 1) reconciler.transformSynchronized(texts[index]!);
    this.#fullTransformSync = false;
  }

  /** Synchronizes only what a traversal observed changing; an unchanged frame touches no Text. */
  #flushTransforms(worldMatricesCurrent: boolean, texts: readonly Text<RasterFormatMetadata>[]): void {
    const ancestorsChanged = this.#observeAncestors();
    const binding = this.#binding;
    if (worldMatricesCurrent) {
      const parent = this.#renderObject.parent;
      this.#publishesBeforeLateTexts =
        parent !== null && parent.children[parent.children.length - 1] !== this.#renderObject;
    }
    if (!worldMatricesCurrent || this.#fullTransformSync || ancestorsChanged || binding?.pollsTransforms === true) {
      this.#syncTransforms(worldMatricesCurrent, texts);
      return;
    }
    const dirty = this.#dirtyTransforms;
    if (dirty.length === 0) return;
    this.#fullTransformSync = true;
    binding?.syncTransforms(
      true,
      dirty.map((transform) => ({ transform })),
    );
    this.#clearDirtyTransforms();
    this.#fullTransformSync = false;
  }

  #clearDirtyTransforms(): void {
    const dirty = this.#dirtyTransforms;
    for (let index = 0; index < dirty.length; index += 1) reconciler.transformFlushed(dirty[index]!);
    dirty.length = 0;
  }

  /** Polls the plain-property inputs shared by every member: ancestor visibility and the publication frame. */
  #observeAncestors(): boolean {
    let changed = false;
    const ancestors = this.#trackedAncestors;
    for (let index = 0; index < ancestors.length; index += 1) {
      const tracked = ancestors[index]!;
      const visible = tracked.node.visible;
      if (tracked.visible === visible) continue;
      tracked.visible = visible;
      changed = true;
    }
    return observeMatrix(this.#renderObject.matrixWorld.elements, this.#renderObjectWorld) || changed;
  }

  #commitTraversal(worldMatricesCurrent: boolean, sceneTraversal = false): void {
    if (this.#disposed || (this.#resynchronizing && !sceneTraversal)) return;
    // Left behind in a Scene this root no longer draws into, the publication object waits to leave and publishes nothing.
    if (sceneTraversal && !this.#placedInScene()) return;
    if (sceneTraversal && (this.#countedScenes.size > 1 || this.#scene!.parent !== null)) this.#countRenders();
    const texts = this.#renderMembers();
    if (this.#reconcileDirty) {
      try {
        if (!this.#services._isShapeQueued()) {
          if (this.#binding?.needsReconcile(texts) === true) this.#services.invalidate();
          // The binding matches every observed input; later traversals skip the scan until one changes.
          else this.#reconcileDirty = this.#membersDirty;
        }
      } catch (error) {
        this.#traversalFailed(error);
        return;
      }
    }
    // A nested shadow or pass render only needs current transforms; the frame was published by the outer one.
    if (sceneTraversal && (this.#resynchronizing || this.#renderDepths.size !== 0)) {
      try {
        this.#flushTransforms(worldMatricesCurrent, texts);
      } catch (error) {
        this.#traversalFailed(error);
      }
      return;
    }
    this.#traversalPublishing = sceneTraversal;
    try {
      publishGlyphFrame();
    } catch (error) {
      // Every participating root has settled its failure; the render that published throws it.
      this.#deferRenderFailure(error);
    } finally {
      this.#traversalPublishing = false;
    }
    try {
      this.#resynchronizeAfterLayout();
      this.#flushTransforms(worldMatricesCurrent, texts);
    } catch (error) {
      this.#traversalFailed(error);
    }
  }

  /** A traversal failure inside a publication cycle is that publication's; outside one, the render throws it. */
  #traversalFailed(error: unknown): void {
    if (this.#publicationCycleActive) {
      this.#deferredTraversalFailure ??= { error };
      return;
    }
    this.#deferRenderFailure(error);
  }

  #deferRenderFailure(error: unknown): void {
    this.#renderFailures.defer(error);
  }

  #throwRenderFailures(): void {
    try {
      this.#renderFailures.throwFound();
    } catch (error) {
      for (const scene of this.#countedScenes.keys()) if (frameworkScenes.has(scene)) return reportUncaught(error);
      throw error;
    }
  }

  #finishPublicationCycle(): void {
    this.#publicationCycleActive = false;
    this.#deferredTraversalFailure = undefined;
  }

  #rootBinding(): ThreeRootPublication {
    this.#binding ??= new ThreeRootPublication(this.#capacity, this);
    return this.#binding;
  }

  /** @internal Private Three parent for renderer-owned batches. */
  get renderObject(): THREE.Object3D {
    return this.#renderObject;
  }

  /** @internal Current host scene, discovered from retained Three objects. */
  get scene(): THREE.Scene | undefined {
    return this.#scene;
  }

  /** @internal Visibility relative to the scene currently bound to this root. */
  visible(text: THREE.Object3D): boolean {
    const scene = this.#scene;
    if (scene === undefined || nearestScene(text) !== scene) return false;
    let current: THREE.Object3D | null = text;
    while (current !== null && current !== scene) {
      if (!current.visible) return false;
      current = current.parent;
    }
    return current === scene && scene.visible;
  }

  #bindScene(): boolean {
    this.#renderMembers();
    if (this.#memberSceneConflict) {
      throw new Error(
        `Three root ${JSON.stringify(this.name)} spans more than one Scene; select a different handle root for each Scene`,
      );
    }
    const scene = this.#memberScene ?? this.#attachedScene;
    if (scene === this.#scene && (scene === undefined || this.#renderObject.parent === scene)) return false;
    // Moving the private publication and preparation objects is not a member change.
    const membersDirty = this.#membersDirty;
    this.#scene = scene;
    this.#placeSceneObjects();
    this.#countRenders();
    this.#membersDirty = membersDirty;
    return scene !== undefined;
  }

  /**
   * Puts the publication and preparation objects under the bound Scene. Both are appended, which never moves a child a
   * traversal has yet to visit. Removing them shortens the list a traversal may be iterating, so during one they stay
   * where they are, hidden and inert, and leave once it has returned. Pass `traversing` when a traversal of the
   * application's own may be running.
   */
  #placeSceneObjects(traversing = false): void {
    const scene = this.#scene ?? null;
    let deferred = false;
    for (const object of [this.#renderObject, this.#prepareObject]) {
      const displaced = object.parent !== null && object.parent !== scene;
      const waits = displaced && (traversing || traversedTrees.includes(topmostAncestor(object)));
      object.visible = !waits;
      if (waits) deferred = true;
      else if (object.parent !== scene) {
        object.removeFromParent();
        scene?.add(object);
      }
    }
    if (!deferred || this.#placementPending) {
      this.#placementPending = deferred;
      return;
    }
    this.#placementPending = true;
    queueMicrotask(() => {
      if (!this.#placementPending) return;
      this.#placementPending = false;
      this.#placeSceneObjects();
    });
  }

  /** Whether the private objects sit under the bound Scene, rather than waiting to leave a Scene the root left. */
  #placedInScene(): boolean {
    return this.#scene !== undefined && this.#renderObject.parent === this.#scene;
  }

  /** @internal Names the Scene before a traversal discovers it, so the first frame is prepared at its front. */
  attach(scene: THREE.Scene): void {
    this.#assertActive();
    this.#attachedScene = scene;
    if (this.#scene === undefined) this.#bindScene();
    this.#keepPrepareObjectFirst();
  }

  /**
   * `Scene.add` appends, and sorting or re-parenting can move a child; the preparation object belongs at index 0.
   * It moves only outside a traversal or while it is the child being visited, because moving it then shifts no
   * child the traversal has yet to reach.
   */
  #keepPrepareObjectFirst(): boolean {
    const children = this.#scene?.children;
    if (children === undefined || children[0] === this.#prepareObject) return false;
    const index = children.indexOf(this.#prepareObject);
    if (index === -1) return false;
    const followedPublication = children.indexOf(this.#renderObject) < index;
    children.splice(index, 1);
    children.unshift(this.#prepareObject);
    return followedPublication;
  }

  /**
   * Counts the renders of the bound Scene and of every Scene it is nested in, as an R3F portal's is: Three calls the hooks
   * of the Scene it renders, and none of those below it.
   */
  #countRenders(): void {
    const scenes = new Set<THREE.Scene>();
    for (
      let scene = this.#scene;
      scene !== undefined;
      scene = scene.parent === null ? undefined : nearestScene(scene.parent)
    )
      scenes.add(scene);
    for (const [scene, restoreHooks] of this.#countedScenes) {
      if (scenes.has(scene)) continue;
      this.#countedScenes.delete(scene);
      restoreHooks();
    }
    for (const scene of scenes) {
      if (!this.#countedScenes.has(scene)) this.#countedScenes.set(scene, this.#countRendersOf(scene));
    }
  }

  /**
   * Counts the renders in progress on a Scene. A renderer traverses the Scene before `onBeforeRender` and runs
   * shadow and pass renders between it and `onAfterRender`, so a traversal seen at depth above zero belongs to
   * a nested render: it synchronizes transforms and neither prepares nor publishes. The outermost
   * `onAfterRender` is where this root throws what the render found: Three calls it after restoring its render
   * target and drawing the frame, where a throw from inside the traversal would leave the renderer drawing into
   * its internal output target.
   *
   * Three does not call `onAfterRender` when a render throws after `onBeforeRender` (a draw's own
   * `onBeforeRender`, a material that fails to build, another hook on this Scene), so the count is not trusted
   * past the synchronous call that raised it: the first `onBeforeRender` of a task queues a microtask that
   * returns it to zero. A microtask cannot run inside a render, so it never ends a nesting still in progress.
   *
   * `compileAsync` also calls `onBeforeRender`, after its traversal, but never `onAfterRender` and never a draw's
   * `onBeforeRender`. It is not counted, as it renders nothing a traversal could be nested in; and the compiling
   * renderer is registered as a holder of the storage of every draw in the compiled object, since compiling may
   * allocate it. That includes draws outside this root, such as a `split()` copy, which no root's draws would
   * otherwise name.
   */
  #countRendersOf(scene: THREE.Scene): () => void {
    let counted = sceneRenders.get(scene);
    if (counted === undefined || !counted.current()) sceneRenders.set(scene, (counted = countSceneRenders(scene)));
    const { counters } = counted;
    counters.add(this.#renderCounter);
    return () => {
      counters.delete(this.#renderCounter);
      this.#renderDepths.delete(scene);
      if (counters.size !== 0 || !counted.current()) return;
      counted.restore();
      sceneRenders.delete(scene);
    };
  }

  readonly #renderCounter: RenderCounter = {
    begin: (scene) => {
      this.#renderDepths.set(scene, (this.#renderDepths.get(scene) ?? 0) + 1);
      if (this.#renderDepthExpires) return;
      this.#renderDepthExpires = true;
      queueMicrotask(this.#expireRenderDepth);
    },
    end: (scene) => {
      const depth = (this.#renderDepths.get(scene) ?? 0) - 1;
      if (depth > 0) this.#renderDepths.set(scene, depth);
      else this.#renderDepths.delete(scene);
    },
    // Glyph's bookkeeping settled when each failure was found, so the next frame renders normally.
    throwFound: () => {
      if (this.#renderDepths.size === 0) this.#throwRenderFailures();
    },
  };

  /** The front of a traversal: prepare every dirty text and run layout callbacks before any matrix is computed. */
  #prepareTraversal(): void {
    if (this.#disposed || !this.#placedInScene()) return;
    // Visited after the publication object, this traversal has already prepared and published its frame.
    if (this.#keepPrepareObjectFirst() || this.#resynchronizing || this.#renderDepths.size !== 0) return;
    this.prepareFrame();
    // No matrix of this traversal is computed yet, so whatever the callbacks moved is seen as it goes.
    this.#layoutCallbacksRan = false;
  }

  /** @internal Prepares for a frame this root will render; the render throws what preparation found. */
  prepareFrame(): void {
    try {
      prepareGlyphFrame();
    } catch (error) {
      // Every participating root has settled its failure; it stays dirty and is prepared again by the next frame.
      this.#deferRenderFailure(error);
    }
  }

  /**
   * Layout callbacks that ran after the traversal began (the first frame of a Scene nobody named with `attach`,
   * or a preparation object that is not first) may have moved objects whose matrices this traversal already
   * computed. The Scene's matrices are computed once more, so the frame draws what the callbacks wrote.
   */
  #resynchronizeAfterLayout(): void {
    if (!this.#layoutCallbacksRan) return;
    this.#layoutCallbacksRan = false;
    const scene = this.#scene;
    if (scene === undefined || this.#resynchronizing) return;
    this.#resynchronizing = true;
    try {
      scene.updateMatrixWorld(true);
    } finally {
      this.#resynchronizing = false;
    }
  }

  #renderMembers(): readonly Text<RasterFormatMetadata>[] {
    if (this.#membersDirty) this.#refreshMembers();
    return this.#renderMemberCache;
  }

  /**
   * Re-reads which registered Texts sit beneath a Scene and listens on every node of their ancestor chains.
   * Three reports each reparenting as `added`/`removed` on the moved node, so a quiet tree keeps this result.
   */
  #refreshMembers(): void {
    const previous = this.#tracked;
    const tracked = new Map<THREE.Object3D, TrackedNode>();
    const ancestors: TrackedNode[] = [];
    const members: Text<RasterFormatMetadata>[] = [];
    let scene: THREE.Scene | undefined;
    let conflict = false;
    for (const text of this.#texts) {
      if (!(text instanceof Text) || text.disposed) continue;
      const memberScene = trackAncestry(text, tracked, ancestors);
      if (memberScene === undefined) continue;
      members.push(text);
      if (scene !== undefined && memberScene !== scene) conflict = true;
      scene = memberScene;
    }
    for (const node of tracked.keys()) {
      if (previous.has(node)) continue;
      node.addEventListener('added', this.#onTreeChange);
      node.addEventListener('removed', this.#onTreeChange);
    }
    for (const node of previous.keys()) {
      if (!tracked.has(node)) this.#unlisten(node);
    }
    this.#tracked = tracked;
    this.#trackedAncestors = ancestors;
    this.#renderMemberCache = members;
    this.#memberScene = scene;
    this.#memberSceneConflict = conflict;
    this.#membersDirty = false;
    // Visibility baselines restart with the new chains.
    this.#fullTransformSync = true;
  }

  #unlisten(node: THREE.Object3D): void {
    node.removeEventListener('added', this.#onTreeChange);
    node.removeEventListener('removed', this.#onTreeChange);
  }

  #untrackAll(): void {
    for (const node of this.#tracked.keys()) this.#unlisten(node);
    this.#tracked = new Map();
    this.#trackedAncestors = [];
    this.#renderMemberCache = [];
    this.#memberScene = undefined;
    this.#memberSceneConflict = false;
    this.#clearDirtyTransforms();
    this.#membersDirty = true;
  }

  #assertMember(text: THREE.Object3D): asserts text is Text<RasterFormatMetadata> {
    this.#assertActive();
    if (!(text instanceof Text) || !this.#texts.has(text)) throw new Error('Text does not belong to this Three root');
  }

  #resolveFontSelection(
    selection: FontSelectionInput<RasterFormatMetadata> | FontFaceSelection | string,
  ): FontSelectionInput<RasterFormatMetadata> | FontFaceSelection {
    if (typeof selection !== 'string') return selection;
    const face = resolveFontFace(selection);
    if (face === undefined) {
      throw new GlyphFontError('FONT_FACE_NOT_FOUND', `FontFace ${JSON.stringify(selection)} is not defined`);
    }
    return face;
  }

  #assertActive(): void {
    if (this.#disposed) throw new Error(`Three root ${JSON.stringify(this.name)} has been disposed`);
  }
}

export class Text<Format extends RasterFormatMetadata> extends THREE.Object3D {
  static {
    reconciler = {
      desired: (text) => text.#desired,
      desiredRevision: (text) => text.#desiredRevision,
      update: (text, update) => text.#applyUpdate(update, false),
      root: (text) => text.#root,
      markCommitted: (text, revision) => text.#markCommitted(revision),
      boundsRequested: (text) => text.#boundingBoxState !== 'unrequested',
      publishMeasurement: (text, measurement) => {
        // Only a Text whose bounding box was read keeps it current; measuring alone does not ask for bounds.
        if (text.#boundingBoxState !== 'unrequested') text.#setBoundingBox(measurement);
      },
      bind: (text, binding, group) => text.#bind(binding, group),
      unbindFrom: (text, binding) => text.#unbindFrom(binding),
      transformFlushed: (text) => {
        if (#transformQueued in text) text.#transformQueued = false;
      },
      transformSynchronized: (text) => {
        observeMatrix(text.matrixWorld.elements, text.#observedWorld);
        text.#observedVisible = text.visible;
      },
    };
  }

  /** Fonts leased from the root's handle for the FontFace selections this text names. */
  readonly #faces: TextFontFaceLeases;
  /**
   * The font as the caller last gave it; `#desired.font` holds what it resolved to. Stored untyped so this field does
   * not make `Text` invariant in `Format`: `font` narrows it back.
   */
  #font: unknown;
  readonly #boundingBox = new THREE.Box3();
  #desired: DesiredTextState<Format>;
  readonly #pixelSnapping: boolean;
  readonly #root: ThreeRootHost;
  #binding: ThreeRootPublication | undefined;
  #textGroup: TextGroup | undefined;
  #desiredRevision = 0;
  #committedRevision = -1;
  #boundingBoxState: 'unrequested' | 'dirty' | 'current' = 'unrequested';
  #disposed = false;
  /** World matrix, own visibility, parent and render order as of the last traversal that reported them. */
  readonly #observedWorld = new Float64Array(16);
  #observedVisible = true;
  #observedParent: THREE.Object3D | null = null;
  #observedRenderOrder = 0;
  #observedShadows = 0;
  #observedFrustumCulled = true;
  #transformQueued = false;
  #onLayout: TextLayoutCallback | undefined;

  /**
   * Called with this text and what `measure()` returns, after the text is first prepared and whenever that
   * summary changes, before the frame that draws it: position other objects from it here and the first frame is
   * exact. It runs in the frame or in `glyph.prepare()`, never from a read, and not for a change of colour or
   * transform. It may read anything and write transforms, visibility, colour, opacity and material; writing a
   * layout input of any text throws `GlyphLayoutPhaseError` from that setter.
   */
  get onLayout(): TextLayoutCallback | undefined {
    return this.#onLayout;
  }

  set onLayout(value: TextLayoutCallback | undefined) {
    assertLayoutCallback(value);
    const began = this.#onLayout === undefined && value !== undefined;
    this.#onLayout = value;
    this.#binding?.observeLayout(this.#root.member(this), value !== undefined);
    // A callback installed on text that is already drawn is told its current layout by the next frame.
    if (began && this.#binding !== undefined) this.#root.requestLayoutPhase();
  }

  /** Ordinary applications construct Text through `handle.createText()`. */
  constructor(token: typeof threeTextConstructionToken, properties: StandaloneTextProperties<Format>, root: object) {
    super();
    if (token !== threeTextConstructionToken) {
      throw new TypeError('Three Text must be created with handle.createText() or an R3F Text component');
    }
    registerCullingScope(this);
    const host = threeRootHosts.get(root);
    if (host === undefined) {
      throw new TypeError('Three Text must be created by a Glyph Three root');
    }
    host.assertMutationAllowed();
    const faces = new TextFontFaceLeases(host.fonts);
    try {
      const { desired, pixelSnapping } = initialTextState(host, faces, properties);
      this.#faces = faces;
      this.#font = properties.font;
      this.#desired = desired;
      this.#pixelSnapping = pixelSnapping;
      this.#root = host;
      host.register(this);
    } catch (error) {
      faces.dispose();
      throw error;
    }
  }

  get textGroup(): TextGroup | undefined {
    return this.#textGroup;
  }
  get pixelSnapping(): boolean {
    return this.#pixelSnapping;
  }
  get bound(): boolean {
    return this.#binding !== undefined;
  }
  get disposed(): boolean {
    return this.#disposed;
  }
  get gpuBytes(): number {
    return this.#binding?.gpuBytes ?? 0;
  }
  private get geometry(): THREE.BufferGeometry {
    return textBoundsGeometry;
  }
  /** Desired ink bounds in Text-local Three coordinates (+X right, +Y up), anchor included. */
  get boundingBox(): THREE.Box3 {
    return this.computeBoundingBox();
  }
  /**
   * The font as given: a `Font`, a `FontStack` or a FontFace selection. The Fonts this text leases for a FontFace
   * stay its own and are never handed out, so what this returns is the caller's to keep, share or dispose.
   */
  get font(): TextFont<Format> {
    return this.#font as TextFont<Format>;
  }
  set font(value: FontFaceSelectionInput<Format>) {
    this.set({ font: value });
  }
  /** The text exactly as it was assigned. A lone surrogate in it is drawn as U+FFFD. */
  get text(): string {
    return this.#desired.text;
  }
  set text(value: TextInput<Format>) {
    this.set({ text: value } as TextUpdate<Format>);
  }
  /** Text shaping and presentation properties inherited by inline spans. */
  get style(): TextStyle {
    return this.#desired.style;
  }
  set style(value: PropertyList<TextStyle>) {
    this.set({ style: value });
  }
  /** Paragraph flow properties such as wrapping, alignment, and line limits. */
  get layout(): ParagraphLayout {
    return this.#desired.layout;
  }
  set layout(value: PropertyList<ParagraphLayout>) {
    this.set({ layout: value });
  }
  get constraints(): Constraints {
    return this.#desired.constraints;
  }
  set constraints(value: PropertyList<Constraints>) {
    this.set({ constraints: value });
  }
  get flow(): TextFlow | undefined {
    return this.#desired.flow;
  }
  set flow(value: TextFlow | undefined) {
    this.set({ flow: value });
  }
  get rasterPixelRatio(): number {
    return this.#desired.rasterPixelRatio ?? 1;
  }
  set rasterPixelRatio(value: number) {
    this.set({ rasterPixelRatio: value });
  }
  get material(): ThreeTextMaterial | undefined {
    return this.#desired.material;
  }
  set material(value: ThreeTextMaterial | undefined) {
    this.set({ material: value });
  }

  set(update: TextUpdate<Format>): void {
    this.#applyUpdate(update, true);
  }

  /** Every value a setter refuses is a `GlyphInputError`; one the validators did not place names the property written. */
  #applyUpdate(update: TextUpdate<Format>, preserveExplicitPublication: boolean): boolean {
    try {
      return this.#applyValidUpdate(update, preserveExplicitPublication);
    } catch (error) {
      const keys = typeof update === 'object' && update !== null ? Object.keys(update) : [];
      throw glyphInputError(keys.length === 1 ? keys : [], error);
    }
  }

  #applyValidUpdate(update: TextUpdate<Format>, preserveExplicitPublication: boolean): boolean {
    this.#assertActive();
    if (typeof update !== 'object' || update === null || Array.isArray(update)) {
      throw new TypeError('Text update must be an object');
    }
    assertNoRawSpans(update, 'Text update');
    try {
      const applied = this.#applyResolvedUpdate(
        resolveFontFaces(this.#faces, update),
        update,
        preserveExplicitPublication,
      );
      if (Object.hasOwn(update, 'font')) this.#font = update.font;
      return applied;
    } finally {
      // A lease outlives the update only while the text still names its Font, whether the update applied or not.
      this.#faces.retain(this.#desired.font, this.#desired.spans);
    }
  }

  #applyResolvedUpdate(
    update: TextUpdate<Format>,
    authored: TextUpdate<Format>,
    preserveExplicitPublication: boolean,
  ): boolean {
    const updateKeys = Reflect.ownKeys(update);
    if (updateKeys.length === 0) return false;
    if (
      updateKeys.length === 1 &&
      updateKeys[0] === 'text' &&
      typeof update.text === 'string' &&
      this.#desired.spans.length === 0 &&
      update.text === this.#desired.text
    ) {
      return false;
    }
    this.#root.assertMutationAllowed();
    const next =
      updateKeys.length === 1 && updateKeys[0] === 'text' && typeof update.text === 'string'
        ? replaceDesiredString(this.#desired, update.text)
        : normalizeDesired(
            { ...this.#desired, ...replacedContent(update) } as ResolvedTextProperties<Format>,
            this.#desired,
          );
    if (next.text !== this.#desired.text) {
      validatingInput(['text'], () => this.#root.services.assertTextUnits(next.text));
    }
    if (
      (!preserveExplicitPublication || (!Object.hasOwn(authored, 'font') && !Object.hasOwn(authored, 'material'))) &&
      sameDesiredTextState(this.#desired, next)
    ) {
      return false;
    }
    // Refused before anything is recorded: the text keeps the value its layout callback was told about.
    if (this.#root.services.layoutPhaseActive && changesDesiredLayout(this.#desired, next)) {
      throw new GlyphLayoutPhaseError(LAYOUT_PHASE_WRITE_MESSAGE);
    }
    const nextRevision = checkedNextRevision(this.#desiredRevision);
    const staged = this.#binding?.stageUpdate(this.#root.member(this), next, nextRevision);
    const failure = staged?.failure;
    this.#desired = next;
    this.#desiredRevision = nextRevision;
    // An update its binding did not stage waits for the next reconciliation.
    if (staged?.staged !== true) this.#root.markReconcileDirty();
    this.#boundingBox.makeEmpty();
    if (this.#boundingBoxState !== 'unrequested') this.#boundingBoxState = 'dirty';
    if (failure !== undefined) throw failure.error;
    return true;
  }

  /** Measures the desired layout, preparing this paragraph first when a setter left it dirty, in unanchored paragraph-local coordinates (+X right, +Y down); `anchorOffset` is separate metadata. */
  measure(): ParagraphLayoutSummary {
    this.#assertActive();
    return this.#root.measurement(this);
  }

  /** Copies desired glyph and line columns from current preparation in unanchored paragraph-local coordinates (+X right, +Y down). */
  glyphs(): GlyphLayoutInspection {
    this.#assertActive();
    return this.#root.inspection(this);
  }

  /** Reads desired unanchored paragraph-local glyphs (+X right, +Y down) without copying the full layout. The view expires on callback return. */
  readGlyphs<Result>(read: (glyphs: BorrowedGlyphLayout) => Result): Result {
    this.#assertActive();
    return this.#root.readGlyphs(this, read);
  }

  commitState(): TextCommitState {
    if (this.#disposed || this.parent === null) return { status: 'unbound' };
    const binding = this.#binding;
    if (
      binding === undefined ||
      this.#committedRevision !== this.#desiredRevision ||
      binding.refused(this.#root.member(this))
    ) {
      return { status: 'pending' };
    }
    return { status: 'committed', revision: this.#committedRevision };
  }

  /** Returns desired ink bounds in Text-local Three coordinates (+X right, +Y up), anchor included; excludes owner/ancestor transforms. */
  computeBoundingBox(): THREE.Box3 {
    if (this.#boundingBoxState !== 'current') this.#setBoundingBox(this.#root.measurementWithInk(this));
    return this.#boundingBox;
  }

  #glyphPlacements(): GlyphPlacements | undefined {
    this.#assertActive();
    return this.#root.glyphPlacements(this);
  }

  /** Synchronously measures desired glyphs in Text-local Three coordinates (+X right, +Y up), anchor included. Uses accepted source geometry when current. */
  measureGlyphs(): readonly ThreeGlyphMeasurement[] | undefined {
    this.#assertActive();
    const origins = this.#root.glyphOrigins(this);
    if (origins === undefined) return undefined;
    const { layout } = origins;
    return measureGlyphLayout(layout, origins.drawnX, origins.drawnY, this.#glyphGeometry(layout), layout.anchorOffset);
  }

  /** Independently copies desired drawable content (excluding blanks) into the same Text-local Three frame (+X right, +Y up), anchor included once. Detached roots keep this object's local transform/pivot. */
  split(): readonly [glyphs: Glyphs, decorations: Decorations | undefined] {
    this.#assertActive();
    const placements = this.#glyphPlacements();
    if (placements === undefined) throw new Error('cannot split text before a layout is available');
    const binding = this.#binding;
    if (binding === undefined) throw new Error('cannot split an unbound text paragraph');
    const incomplete = new Set(placements.incomplete);
    const drawable = placements.glyphs.filter((placement) => !incomplete.has(placement.index));
    const stableIds = new Uint32Array(drawable.length);
    for (const [index, placement] of drawable.entries()) {
      const stableId = placements.layout.glyphStableIds[placement.index];
      if (stableId === undefined) throw new Error(`drawable glyph ${placement.index} has no stable id`);
      stableIds[index] = stableId;
    }
    if (stableIds.length === 0) throw new Error('cannot split text with no drawable glyphs');
    const source = this.#root.member(this);
    const glyphRenderOrderBase = binding.glyphRenderOrderBase(source, stableIds);
    // The copies leave the Text's draws, so they keep the flags it has now.
    const shadows = objectShadowFlags(this);
    const glyphs = createGlyphs({
      text: this.text,
      source,
      anchorOffset: placements.layout.anchorOffset,
      layout: copyGlyphLayoutInspection(placements.layout, placements.layout.outlineAt),
      resources: this.#root.rendererResources,
      renderOrderBase: glyphRenderOrderBase,
      shadows,
      copy: (renderer, boundary) => binding.copyGlyphs(source, stableIds, renderer, boundary),
    });
    let decorations: Decorations | undefined;
    try {
      decorations = createDecorations({
        source,
        anchorOffset: placements.layout.anchorOffset,
        resources: this.#root.rendererResources,
        renderOrderBase: glyphRenderOrderBase,
        shadows,
        copy: (renderer, boundary) => binding.copyDecorations(source, renderer, boundary),
      });
      if (decorations === undefined) {
        setGlyphDrawOrder(glyphs, glyphRenderOrderBase);
      } else {
        const { under, over } = decorationDraws(decorations);
        for (const [index, draw] of under.entries()) {
          draw.renderOrder = glyphRenderOrderBase - under.length + index;
        }
        const glyphDrawCount = setGlyphDrawOrder(glyphs, glyphRenderOrderBase);
        for (const [index, draw] of over.entries()) {
          draw.renderOrder = glyphRenderOrderBase + glyphDrawCount + index;
        }
      }
      return Object.freeze([glyphs, decorations] as const);
    } catch (error) {
      try {
        decorations?.dispose();
      } finally {
        glyphs.dispose();
      }
      throw error;
    }
  }

  #glyphGeometry(layout: GlyphLayoutColumns): ReadonlyMap<number, ThreeGlyphGeometrySource> {
    if (this.commitState().status !== 'committed') return new Map();
    const sourceByStableId = this.#binding?.glyphGeometry(layout.glyphStableIds);
    if (sourceByStableId === undefined || sourceByStableId.size === 0) return new Map();
    const sourceByIndex = new Map<number, ThreeGlyphGeometrySource>();
    for (let index = 0; index < layout.glyphCount; index += 1) {
      const stableId = layout.glyphStableIds[index];
      const source = stableId === undefined ? undefined : sourceByStableId.get(stableId);
      if (source !== undefined) sourceByIndex.set(index, source);
    }
    return sourceByIndex;
  }

  #editing(): TextEditingQueries {
    this.#assertActive();
    return this.#root.editing(this);
  }

  /** Where the caret of a position is drawn, in logical Text-local coordinates (+X right, +Y down), anchor included. Prepares this paragraph first when a setter left it dirty; does not publish a frame. Throws `TextOffsetError` for an offset that is not on a grapheme boundary of the text. */
  caret(position: TextPosition): TextCaret {
    return this.#editing().caret(position);
  }

  /** The caret stop nearest a point in logical Text-local coordinates; the point may be between lines or outside the text. */
  hitTest(point: LayoutPoint): TextPosition {
    return this.#editing().hitTest(point);
  }

  /** Moves a position one unit: `forward`/`backward` logically, `left`/`right` visually across bidi runs, `up`/`down` by line toward `goalX`. Pass the returned `goalX` to the next vertical move. */
  move(position: TextPosition, direction: TextDirection, unit: TextUnit, goalX?: number): TextMovement {
    return this.#editing().move(position, direction, unit, goalX);
  }

  /** The grapheme, word, sentence or line that contains a position. */
  boundary(position: TextPosition, unit: TextUnit): TextRange {
    return this.#editing().boundary(position, unit);
  }

  /** The rectangles covering `[start, end)` in logical Text-local coordinates: one per run of the range that is contiguous on its line. */
  rangeRects(start: number, end: number): readonly LayoutBox[] {
    return this.#editing().rangeRects(start, end);
  }

  /**
   * Replaces UTF-16 code units `[start, end)` of the text with `insert`. Both offsets must be grapheme
   * boundaries of the current text, or `TextOffsetError` is thrown and nothing changes. Spans follow the edit:
   * inserted text takes the style of the grapheme before it.
   */
  replace(start: number, end: number, insert: string): void {
    if (typeof insert !== 'string') throw new GlyphInputError(['insert'], 'replace() insert must be a string');
    const range = this.#editing().beginReplace(start, end, insert);
    const next = replaceInText(this.#desired.text, this.#desired.spans, range, insert);
    this.set({ text: next.spans.length === 0 ? next.text : next } as unknown as TextUpdate<Format>);
  }

  /**
   * Three visits every scene object once per frame, so this is where a Text reports what changed since its last
   * visit; an unchanged Text does a fixed number of comparisons and no tree walk.
   */
  override updateMatrixWorld(force?: boolean): void {
    super.updateMatrixWorld(force);
    if (this.#disposed) return;
    const root = this.#root;
    if (this.parent !== this.#observedParent) {
      this.#observedParent = this.parent;
      root.markTreeDirty();
    }
    if (this.renderOrder !== this.#observedRenderOrder) {
      this.#observedRenderOrder = this.renderOrder;
      root.markReconcileDirty();
    }
    if (this.frustumCulled !== this.#observedFrustumCulled) {
      this.#observedFrustumCulled = this.frustumCulled;
      cullingScopeChanged(this.frustumCulled);
    }
    // Before the host tree is observed: a Text's first visit may publish its root's first frame from there, and that
    // publication states the flags of the rows it writes only once the root knows a flag is stated.
    const shadows = objectShadowFlags(this);
    const shadowsChanged = shadows !== this.#observedShadows;
    if (shadowsChanged) {
      this.#observedShadows = shadows;
      root.shadowsChanged(shadows);
    }
    if (root.reconcileDirty) root.observeHostTree(this);
    const visible = this.visible;
    // The renderer keeps a Text's shadow flags beside its transform, so a change of either synchronizes that row.
    if (
      observeMatrix(this.matrixWorld.elements, this.#observedWorld) ||
      visible !== this.#observedVisible ||
      shadowsChanged
    ) {
      this.#observedVisible = visible;
      if (this.#transformQueued) return;
      this.#transformQueued = true;
      root.transformChanged(this);
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#root.unregister(this);
    this.#disposed = true;
    this.#faces.dispose();
  }

  #markCommitted(revision: number): void {
    this.#committedRevision = revision;
  }

  #setBoundingBox(measurement: ParagraphLayoutSummary): void {
    const bounds = measurement.inkBounds;
    if (measurement.glyphCount === 0) {
      this.#boundingBox.makeEmpty();
      this.#boundingBoxState = 'current';
      return;
    }
    if (bounds === undefined) {
      // Layout-only queries leave positioned ink unknown.
      return;
    }
    const offset = measurement.anchorOffset;
    this.#boundingBox.min.set(bounds.x + offset.x, -(bounds.y + offset.y + bounds.height), 0);
    this.#boundingBox.max.set(bounds.x + offset.x + bounds.width, -(bounds.y + offset.y), 0);
    this.#boundingBoxState = 'current';
  }

  #bind(binding: ThreeRootPublication, group: TextGroup | undefined): void {
    if (this.#binding !== binding) this.#unbind();
    this.#binding = binding;
    this.#textGroup = group;
  }

  #unbindFrom(binding: ThreeRootPublication): void {
    if (this.#binding !== binding) return;
    this.#binding = undefined;
    this.#textGroup = undefined;
  }

  #unbind(): void {
    const binding = this.#binding;
    this.#binding = undefined;
    this.#textGroup = undefined;
    binding?.removeText(this.#root.member(this));
  }

  #assertActive(): void {
    if (this.#disposed) throw new Error('Text has been disposed');
  }
}

/** What a new Text takes from its properties. The Fonts their FontFaces resolve to are leased through `faces`. */
function initialTextState<Format extends RasterFormatMetadata>(
  host: ThreeRootHost,
  faces: TextFontFaceLeases,
  properties: StandaloneTextProperties<Format>,
): Readonly<{ desired: DesiredTextState<Format>; pixelSnapping: boolean }> {
  assertNoRawSpans(properties, 'Text properties');
  const desired = validatingInput([], () =>
    normalizeDesired(resolveFontFaces(faces, properties) as ResolvedTextProperties<Format>),
  );
  validatingInput(['text'], () => host.services.assertTextUnits(desired.text));
  return { desired, pixelSnapping: normalizePixelSnapping(properties.pixelSnapping) };
}

/**
 * @internal Throws what constructing a Text from `properties` would throw for them, and keeps nothing. A framework
 * constructs its objects while it commits, when an error boundary mounting in the same commit cannot catch an error
 * yet, so its component asks here while it renders.
 */
export function assertTextProperties<Format extends RasterFormatMetadata>(
  host: ThreeRootHost,
  properties: StandaloneTextProperties<Format>,
): void {
  const faces = new TextFontFaceLeases(host.fonts);
  try {
    initialTextState(host, faces, properties);
  } finally {
    faces.dispose();
  }
}

/** @internal */
export function assertLayoutCallback(value: unknown): void {
  if (value !== undefined && typeof value !== 'function') throw new TypeError('Text onLayout must be a function');
}

/** @internal Apply framework state through Three's canonical normalization and report whether it changed. */
export function updateTextFromFramework<Format extends RasterFormatMetadata>(
  text: Text<Format>,
  update: TextUpdate<Format>,
): boolean {
  return reconciler.update(text, update);
}

interface TextGroupObservationState {
  stated: number | undefined;
  observed: number;
  visible: boolean | undefined;
}

const textGroupObservations = new WeakMap<TextGroup, TextGroupObservationState>();
const textGroupRoots = new WeakMap<TextGroup, ThreeRootHost>();
const textPresentations = new WeakMap<Text<RasterFormatMetadata>, TextPresentation>();

export class TextGroup extends THREE.Object3D {
  readonly #pixelSnapping: boolean | undefined;
  readonly #root: ThreeRootHost;
  #batching: TextGroupBatching;
  #material: ThreeTextMaterial | undefined;
  readonly #texts: Text<RasterFormatMetadata>[] = [];
  #disposed = false;
  #observedFrustumCulled = true;

  /** Ordinary applications construct TextGroup through `handle.createTextGroup()`. */
  constructor(token: typeof threeTextConstructionToken, options: TextGroupOptions, root: object) {
    super();
    if (token !== threeTextConstructionToken) {
      throw new TypeError(
        'Three TextGroup must be created with handle.createTextGroup() or an R3F TextGroup component',
      );
    }
    registerCullingScope(this);
    const host = threeRootHosts.get(root);
    if (host === undefined) {
      throw new TypeError('Three TextGroup must be created by a Glyph Three root');
    }
    if (typeof options !== 'object' || options === null || Array.isArray(options)) {
      throw new TypeError('TextGroup options must be an object');
    }
    this.#pixelSnapping =
      options.pixelSnapping === undefined ? undefined : normalizePixelSnapping(options.pixelSnapping);
    this.#root = host;
    this.#batching = normalizeTextGroupBatching(options.batching);
    this.#material = options.material;
    if (options.renderOrder !== undefined) {
      if (!Number.isFinite(options.renderOrder)) throw new RangeError('TextGroup renderOrder must be finite');
      this.renderOrder = options.renderOrder;
    }
    textGroupObservations.set(this, {
      stated: options.renderOrder,
      observed: this.renderOrder,
      visible: undefined,
    });
    textGroupRoots.set(this, host);
  }

  get textCount(): number {
    return collectTextDescendants(this, this.#texts).length;
  }
  get pixelSnapping(): boolean | undefined {
    return this.#pixelSnapping;
  }
  get batching(): TextGroupBatching {
    return this.#batching;
  }
  set batching(value: TextGroupBatching) {
    this.#assertActive();
    const batching = normalizeTextGroupBatching(value);
    if (this.#batching === batching) return;
    this.#root.assertMutationAllowed();
    this.#batching = batching;
    this.#root.invalidateMaterial();
  }
  get disposed(): boolean {
    return this.#disposed;
  }
  get gpuBytes(): number {
    return this.#root.gpuBytes;
  }
  get material(): ThreeTextMaterial | undefined {
    return this.#material;
  }
  set material(value: ThreeTextMaterial | undefined) {
    this.#assertActive();
    this.#root.assertMutationAllowed();
    this.#material = value;
    this.#root.invalidateMaterial();
  }

  override add(...children: THREE.Object3D[]): this {
    this.#assertActive();
    const existing = collectTextDescendants(this, []);
    const incoming: Text<RasterFormatMetadata>[] = [];
    for (const child of children) collectTextTree(child, incoming, true);
    this.#assertRoot(incoming);
    validateTextDomains([...existing, ...incoming]);
    return super.add(...children);
  }

  override clone(_recursive?: boolean): never {
    throw new Error('TextGroup cannot be cloned');
  }

  override copy(_source: THREE.Object3D, _recursive?: boolean): never {
    throw new Error('TextGroup cannot be copied');
  }

  override updateMatrixWorld(force?: boolean): void {
    super.updateMatrixWorld(force);
    if (this.#disposed) return;
    if (this.frustumCulled !== this.#observedFrustumCulled) {
      this.#observedFrustumCulled = this.frustumCulled;
      cullingScopeChanged(this.frustumCulled);
    }
    duringSceneTraversal(this, () => this.#root.observeGroupPresentation(this));
  }

  dispose(): void {
    if (this.#disposed) return;
    if (!this.#root.disposed) this.#root.retireGroup();
    this.#disposed = true;
    textGroupObservations.delete(this);
    textGroupRoots.delete(this);
  }

  #assertActive(): void {
    if (this.#disposed) throw new Error('TextGroup has been disposed');
  }

  #assertRoot(texts: readonly Text<RasterFormatMetadata>[]): void {
    for (const text of texts) {
      if (reconciler.root(text) !== this.#root) {
        throw new TypeError('one Three TextGroup cannot contain Text objects from different Glyph roots');
      }
    }
  }
}

interface BoundTextEntry {
  readonly handle: GlyphTextController<RasterFormatMetadata, ThreeMaterialBinding, THREE.Object3D>;
  textUnits: number;
  /** Whether the staged state carries flow regions, whose transform objects are polled rather than observed. */
  flows: boolean;
  stagedRevision: number;
  preparedRevision: number | undefined;
  stagedOrder: number;
  stagedOrderScope: TextGroup | undefined;
  stagedOrderRank: number;
  stagedPresentation: TextPresentation;
  committedRevision: number;
  committedRenderOrder: number | undefined;
  committedPresentation: TextPresentation | undefined;
  committedOrder: number | undefined;
  committedOrderScope: TextGroup | undefined;
  committedOrderRank: number | undefined;
  stagedDesired: DesiredTextState<RasterFormatMetadata>;
  stagedAnchorOffset: LayoutPoint | undefined;
  committedAnchorOffset: LayoutPoint | undefined;
  /** The summary last handed to this text's layout callback. */
  notifiedLayout: ParagraphLayoutSummary | undefined;
}

interface DetachedQueryEntry {
  readonly text: Text<RasterFormatMetadata>;
  readonly entry: BoundTextEntry;
  readonly pendingMeasurement: boolean;
}

interface TextPresentation {
  readonly group: TextGroup | undefined;
  readonly batchGroup: TextGroup | undefined;
  readonly material: ThreeTextMaterial | undefined;
  readonly pixelSnapping: boolean;
  /** Three's render order for the draw mesh, stated by the Text or its nearest TextGroup. */
  readonly renderOrder: number;
}

class ThreeRootPublication {
  readonly #services: GlyphRootServices<ThreeBindings, void, ThreePublicationBoundary>;
  readonly #root: ThreeRootHost;
  readonly #target: ThreeCommandBufferRenderer;
  readonly #entries = new Map<Text<RasterFormatMetadata>, BoundTextEntry>();
  readonly #materialBindings = new ThreeMaterialBindingCache();
  #capacity: GlyphBufferCapacity;
  #textUnits = 0;
  #rendererUpdateRejected = false;
  #capacityExceeded: { readonly required: number; readonly size: number } | undefined;
  #materialInvalidated = false;
  readonly #pendingMeasurements = new Set<Text<RasterFormatMetadata>>();
  /** Bound texts that have a layout callback. */
  readonly #layoutTexts = new Set<Text<RasterFormatMetadata>>();
  /** Entries whose flow regions bring transform objects no Text traversal observes. */
  #flowEntryCount = 0;
  #detachedQuery: Text<RasterFormatMetadata> | undefined;
  #detachedQueryCache: DetachedQueryEntry | undefined;
  #disposed = false;

  constructor(capacity: GlyphBufferCapacity, root: ThreeRootHost) {
    this.#services = root.services;
    this.#root = root;
    this.#capacity = capacity;
    this.#target = root.renderer;
  }

  anchorOffset(object: THREE.Object3D, preparing: boolean): LayoutPoint | undefined {
    if (!(object instanceof Text)) return undefined;
    const entry = this.#entries.get(object);
    return preparing ? entry?.stagedAnchorOffset : entry?.committedAnchorOffset;
  }

  get textCount(): number {
    return this.#entries.size;
  }
  get gpuBytes(): number {
    return this.#target.gpuBytes;
  }
  get capacityExceeded(): { readonly required: number; readonly size: number } | undefined {
    return this.#capacityExceeded;
  }

  invalidateMaterial(): void {
    this.#assertActive();
    this.#services.invalidate();
    this.#materialInvalidated = true;
  }

  /** Whether every retained transform must be compared each frame instead of only the Texts that reported a change. */
  get pollsTransforms(): boolean {
    return this.#flowEntryCount !== 0;
  }

  reconcile(texts: readonly Text<RasterFormatMetadata>[]): void {
    this.#assertActive();
    this.#evictDetachedQueryCache();
    this.#detachedQuery = undefined;
    this.#reconcileEntries(texts);
  }

  /** Stages one entering Text after the current members without restating their order. */
  appendText(text: Text<RasterFormatMetadata>, order: number): void {
    this.#assertActive();
    const presentation = resolveTextPresentation(text);
    const orderScope = presentation.group;
    this.#stage(
      text,
      reconciler.desired(text),
      reconciler.desiredRevision(text),
      order,
      orderScope,
      orderScope === undefined ? 0 : paragraphOrderRank(text),
      presentation,
    );
    reconciler.bind(text, this, presentation.group);
  }

  #reconcileEntries(
    texts: readonly Text<RasterFormatMetadata>[],
    desired: ReadonlySet<Text<RasterFormatMetadata>> = new Set(texts),
  ): void {
    for (const text of this.#entries.keys()) {
      if (!desired.has(text)) this.removeText(text);
    }
    for (let order = 0; order < texts.length; order += 1) {
      const text = texts[order]!;
      const presentation = resolveTextPresentation(text);
      const orderScope = presentation.group;
      const orderRank = orderScope === undefined ? 0 : paragraphOrderRank(text);
      const entry = this.#entries.get(text);
      const revision = reconciler.desiredRevision(text);
      if (
        entry === undefined ||
        entry.stagedRevision !== revision ||
        !sameTextPresentation(
          entry.stagedPresentation,
          presentation.group,
          presentation.batchGroup,
          presentation.material,
          presentation.pixelSnapping,
          presentation.renderOrder,
        ) ||
        this.#materialInvalidated
      ) {
        this.#stage(text, reconciler.desired(text), revision, order, orderScope, orderRank, presentation);
      } else if (
        entry.stagedOrder !== order ||
        entry.stagedOrderScope !== orderScope ||
        !Object.is(entry.stagedOrderRank, orderRank)
      ) {
        entry.handle.updateParagraphOrder(order, orderScope, orderRank);
        entry.stagedOrder = order;
        entry.stagedOrderScope = orderScope;
        entry.stagedOrderRank = orderRank;
      }
      reconciler.bind(text, this, presentation.group);
    }
    this.#materialInvalidated = false;
  }

  needsReconcile(texts: readonly Text<RasterFormatMetadata>[]): boolean {
    this.#assertActive();
    return this.#detachedQueryCache !== undefined || this.#needsActiveReconcile(texts);
  }

  #needsActiveReconcile(texts: readonly Text<RasterFormatMetadata>[]): boolean {
    if (this.#materialInvalidated || texts.length !== this.#entries.size) return true;
    for (let order = 0; order < texts.length; order += 1) {
      const text = texts[order]!;
      const presentation = resolveTextPresentation(text);
      const orderScope = presentation.group;
      const orderRank = orderScope === undefined ? 0 : paragraphOrderRank(text);
      const entry = this.#entries.get(text);
      if (
        entry === undefined ||
        entry.stagedRevision !== reconciler.desiredRevision(text) ||
        entry.stagedOrder !== order ||
        entry.stagedOrderScope !== orderScope ||
        !Object.is(entry.stagedOrderRank, orderRank) ||
        !sameTextPresentation(
          entry.stagedPresentation,
          presentation.group,
          presentation.batchGroup,
          presentation.material,
          presentation.pixelSnapping,
          presentation.renderOrder,
        )
      ) {
        return true;
      }
    }
    return false;
  }

  stageUpdate(
    text: Text<RasterFormatMetadata>,
    desired: DesiredTextState<RasterFormatMetadata>,
    revision: number,
  ): Readonly<{ staged: boolean; failure: { error: unknown } | undefined }> {
    this.#assertActive();
    const entry = this.#entries.get(text);
    if (entry === undefined) return unstagedUpdate;
    const presentation = resolveTextPresentation(text);
    const orderScope = presentation.group;
    const failure = this.#stage(
      text,
      desired,
      revision,
      entry.stagedOrder,
      orderScope,
      orderScope === undefined ? 0 : paragraphOrderRank(text),
      presentation,
      true,
    );
    return failure === undefined ? stagedUpdate : { staged: true, failure };
  }

  removeText(text: Text<RasterFormatMetadata>): void {
    if (this.#detachedQueryCache?.text === text) {
      this.#detachedQueryCache.entry.handle.dispose();
      if (this.#detachedQuery === text) this.#detachedQuery = undefined;
      this.#pendingMeasurements.delete(text);
      this.#detachedQueryCache = undefined;
      reconciler.unbindFrom(text, this);
      return;
    }
    const entry = this.#entries.get(text);
    if (entry === undefined) {
      if (this.#detachedQuery === text) this.#detachedQuery = undefined;
      this.#pendingMeasurements.delete(text);
      reconciler.unbindFrom(text, this);
      return;
    }
    entry.handle.dispose();
    if (this.#detachedQuery === text) this.#detachedQuery = undefined;
    this.#pendingMeasurements.delete(text);
    this.#entries.delete(text);
    this.#textUnits -= entry.textUnits;
    this.#flowEntryCount -= Number(entry.flows);
    reconciler.unbindFrom(text, this);
  }

  measurement(text: Text<RasterFormatMetadata>): ParagraphLayoutSummary {
    return this.#measureText(text, false);
  }

  measurementWithInk(text: Text<RasterFormatMetadata>): ParagraphLayoutSummary {
    return this.#measureText(text, true);
  }

  #measureText(text: Text<RasterFormatMetadata>, positionGlyphs: boolean): ParagraphLayoutSummary {
    this.#assertActive();
    const entry = this.#queryEntry(text, false);
    const measurement = positionGlyphs ? entry.handle.measureInk() : entry.handle.measure();
    this.#detachedQuery = nearestScene(text) === undefined ? text : undefined;
    reconciler.publishMeasurement(text, measurement);
    return measurement;
  }

  inspection(text: Text<RasterFormatMetadata>): GlyphLayoutInspection {
    this.#assertActive();
    const entry = this.#queryEntry(text, false);
    const inspection = entry.handle.inspect();
    this.#detachedQuery = nearestScene(text) === undefined ? text : undefined;
    reconciler.publishMeasurement(text, inspection);
    return inspection;
  }

  readGlyphs<Result>(text: Text<RasterFormatMetadata>, read: (glyphs: BorrowedGlyphLayout) => Result): Result {
    this.#assertActive();
    const entry = this.#queryEntry(text, false);
    const result = entry.handle.readGlyphs(read);
    this.#detachedQuery = nearestScene(text) === undefined ? text : undefined;
    return result;
  }

  editing(text: Text<RasterFormatMetadata>): TextEditingQueries {
    this.#assertActive();
    const entry = this.#queryEntry(text, false);
    this.#detachedQuery = nearestScene(text) === undefined ? text : undefined;
    return entry.handle.editing;
  }

  #queryEntry(text: Text<RasterFormatMetadata>, presentationRequired = true): BoundTextEntry {
    const current = this.#entries.get(text);
    if (current !== undefined && current.stagedRevision === reconciler.desiredRevision(text)) {
      // Semantic columns do not depend on renderer material or batching presentation.
      if (!presentationRequired) return current;
      const presentation = resolveTextPresentation(text);
      if (
        !this.#materialInvalidated &&
        sameTextPresentation(
          current.stagedPresentation,
          presentation.group,
          presentation.batchGroup,
          presentation.material,
          presentation.pixelSnapping,
          presentation.renderOrder,
        ) &&
        Object.is(current.stagedOrderRank, presentation.group === undefined ? 0 : paragraphOrderRank(text))
      )
        return current;
    }
    const texts = this.#root.queryMembers(text);
    if (this.#needsActiveReconcile(texts)) this.#reconcileQuery(texts, text);
    const entry = this.#entries.get(text);
    if (entry === undefined) throw new Error('Text is not retained by this batch');
    return entry;
  }

  #reconcileQuery(texts: readonly Text<RasterFormatMetadata>[], text: Text<RasterFormatMetadata>): void {
    // A query-time reconcile can retain a detached entry the next publication has to restate.
    this.#root.markReconcileDirty();
    const desired = new Set(texts);
    if (nearestScene(text) !== undefined) {
      this.#evictDetachedQueryCache();
      this.#detachedQuery = undefined;
      this.#reconcileEntries(texts, desired);
      return;
    }
    const cached = this.#detachedQueryCache;
    if (cached?.text === text && !this.#entries.has(text)) {
      this.#detachedQueryCache = undefined;
      this.#entries.set(text, cached.entry);
      this.#textUnits += cached.entry.textUnits;
      this.#flowEntryCount += Number(cached.entry.flows);
      if (cached.pendingMeasurement) this.#pendingMeasurements.add(text);
    }
    const previous = this.#detachedQuery;
    let retired = previous !== undefined && previous !== text && !desired.has(previous) ? previous : undefined;
    if (retired === undefined) {
      for (const candidate of this.#entries.keys()) {
        if (candidate === text || desired.has(candidate) || nearestScene(candidate) !== undefined) continue;
        retired = candidate;
        break;
      }
    }
    const entry = retired === undefined ? undefined : this.#entries.get(retired);
    if (retired !== undefined && entry !== undefined) {
      this.#evictDetachedQueryCache();
      entry.handle.updateParagraphOrder(detachedQueryOrder, entry.stagedOrderScope, entry.stagedOrderRank);
      entry.stagedOrder = detachedQueryOrder;
      this.#entries.delete(retired);
      this.#textUnits -= entry.textUnits;
      this.#flowEntryCount -= Number(entry.flows);
      const pendingMeasurement = this.#pendingMeasurements.delete(retired);
      reconciler.unbindFrom(retired, this);
      this.#detachedQueryCache = { text: retired, entry, pendingMeasurement };
    }
    this.#reconcileEntries(texts, desired);
  }

  #evictDetachedQueryCache(): void {
    const cached = this.#detachedQueryCache;
    if (cached === undefined) return;
    this.#detachedQueryCache = undefined;
    cached.entry.handle.dispose();
    this.#pendingMeasurements.delete(cached.text);
  }

  glyphPlacements(text: Text<RasterFormatMetadata>): GlyphPlacements {
    const { layout, drawnX, drawnY, incomplete } = this.glyphOrigins(text);
    return createGlyphPlacements(layout, text.text, drawnX, drawnY, incomplete);
  }

  glyphOrigins(text: Text<RasterFormatMetadata>): GlyphOrigins {
    const entry = this.#queryEntry(text);
    const inspection = configuredTextInspection(entry.handle);
    const layout = inspection.columns;
    const drawn =
      inspection.readyToDraw && !this.#rendererUpdateRejected
        ? this.#target.snapshotGlyphOrigins(layout.glyphStableIds, layout.x, layout.y)
        : { drawnX: layout.x, drawnY: layout.y, incomplete: noIncompleteGlyphs };
    return { layout, drawnX: drawn.drawnX, drawnY: drawn.drawnY, incomplete: drawn.incomplete };
  }

  glyphGeometry(stableIds: Uint32Array): ReadonlyMap<number, ThreeGlyphGeometrySource> {
    return this.#target.glyphGeometry(stableIds);
  }

  glyphRenderOrderBase(text: Text<RasterFormatMetadata>, stableIds: Uint32Array): number {
    this.#assertActive();
    const entry = this.#entries.get(text);
    if (entry === undefined) throw new Error('cannot inspect draw order for an unbound text paragraph');
    const acceptedOrder = this.#target.renderOrderBaseForGlyphs(stableIds);
    const offset =
      acceptedOrder === undefined || entry.committedRenderOrder === undefined
        ? 0
        : acceptedOrder - entry.committedRenderOrder;
    return entry.stagedPresentation.renderOrder + offset;
  }

  copyGlyphs(
    text: Text<RasterFormatMetadata>,
    stableIds: Uint32Array,
    renderer: ThreeCommandBufferRenderer,
    boundary: ThreePublicationBoundary,
  ): GlyphCopy<void> {
    this.#assertActive();
    const entry = this.#entries.get(text);
    if (entry === undefined) throw new Error('cannot copy an unbound text paragraph');
    return this.#services.copy(entry.handle, { kind: 'glyphs', stableIds }, { boundary, renderer });
  }

  copyDecorations(
    text: Text<RasterFormatMetadata>,
    renderer: ThreeCommandBufferRenderer,
    boundary: ThreePublicationBoundary,
  ): GlyphCopy<void> {
    this.#assertActive();
    const entry = this.#entries.get(text);
    if (entry === undefined) throw new Error('cannot copy decorations from an unbound text paragraph');
    return this.#services.copy(entry.handle, { kind: 'decorations' }, { boundary, renderer });
  }

  prepareShape(): import('../config/glyph.js').GlyphShapeOptions | false {
    this.#assertActive();
    for (const text of this.#pendingMeasurements) {
      const entry = this.#entries.get(text)!;
      entry.preparedRevision = entry.stagedRevision;
    }
    const required = this.#textUnits;
    if (this.#capacity.policy === 'fixed' && required > this.#capacity.size) {
      this.#capacityExceeded = Object.freeze({ required, size: this.#capacity.size });
      return false;
    }
    this.#capacityExceeded = undefined;
    return Object.freeze({ semanticViews: 'none' });
  }

  /**
   * Settles which texts this publication carries, and resolves the anchor of each from the layout the batch
   * just prepared.
   */
  resolvePreparedAnchors(): void {
    this.#assertActive();
    for (const text of this.#pendingMeasurements) {
      const entry = this.#entries.get(text)!;
      // A text held for the next frame's layout phase is not part of this publication, and reading it here
      // would prepare it unobserved.
      if (entry.handle.awaitsPreparation) {
        entry.preparedRevision = undefined;
        continue;
      }
      // A text the engine refused has no layout to anchor; it draws nothing until its input changes.
      if (entry.handle.refusal === undefined && entry.stagedDesired.constraints.anchor !== undefined) {
        entry.stagedAnchorOffset = entry.handle.measure().anchorOffset;
      }
    }
  }

  /** Keeps the summaries of texts with a layout callback current and remembers which callbacks are due. */
  observeLayout(text: Text<RasterFormatMetadata>, observed: boolean): void {
    const entry = this.#entries.get(text);
    if (entry === undefined) return;
    entry.handle.keepMeasured = observed;
    if (observed) this.#layoutTexts.add(text);
    else {
      this.#layoutTexts.delete(text);
      entry.notifiedLayout = undefined;
    }
  }

  /**
   * The texts whose layout callback is due, with the summary to hand it: prepared texts whose summary differs
   * from the one last handed over. Marks each as handed over.
   */
  layoutsToNotify(): readonly (readonly [Text<RasterFormatMetadata>, ParagraphLayoutSummary])[] {
    const due: (readonly [Text<RasterFormatMetadata>, ParagraphLayoutSummary])[] = [];
    for (const text of this.#layoutTexts) {
      const entry = this.#entries.get(text);
      if (entry === undefined || entry.handle.refusal !== undefined) continue;
      if (entry.stagedRevision !== reconciler.desiredRevision(text)) continue;
      const layout = entry.handle.preparedMeasurement();
      if (layout === undefined || sameLayoutSummary(entry.notifiedLayout, layout)) continue;
      entry.notifiedLayout = layout;
      due.push([text, layout]);
    }
    return due;
  }

  /** Whether the engine refused this text's last preparation, so it draws nothing until its input changes. */
  refused(text: Text<RasterFormatMetadata>): boolean {
    return this.#entries.get(text)?.handle.refusal !== undefined;
  }

  /** The error that refused each retained text's last preparation, for the texts that have one. */
  refusals(): ReadonlyMap<Text<RasterFormatMetadata>, unknown> {
    const refusals = new Map<Text<RasterFormatMetadata>, unknown>();
    for (const [text, entry] of this.#entries) {
      const refusal = entry.handle.refusal;
      if (refusal !== undefined) refusals.set(text, refusal);
    }
    return refusals;
  }

  acceptShape(): void {
    this.#assertActive();
    this.#rendererUpdateRejected = false;
    for (const text of this.#pendingMeasurements) {
      const entry = this.#entries.get(text)!;
      const acceptedRevision = entry.preparedRevision;
      entry.preparedRevision = undefined;
      if (acceptedRevision === undefined) continue;
      entry.committedRevision = acceptedRevision;
      entry.committedRenderOrder = entry.stagedPresentation.renderOrder;
      entry.committedPresentation = entry.stagedPresentation;
      entry.committedOrder = entry.stagedOrder;
      entry.committedOrderScope = entry.stagedOrderScope;
      entry.committedOrderRank = entry.stagedOrderRank;
      if (!sameAnchorOffset(entry.committedAnchorOffset, entry.stagedAnchorOffset)) this.#root.queueTransform(text);
      entry.committedAnchorOffset = entry.stagedAnchorOffset;
      reconciler.markCommitted(text, acceptedRevision);
      if (
        entry.stagedRevision === acceptedRevision &&
        this.#pendingMeasurements.delete(text) &&
        entry.handle.refusal === undefined &&
        reconciler.boundsRequested(text)
      ) {
        reconciler.publishMeasurement(text, entry.handle.measure());
      }
    }
  }

  rejectShape(): void {
    this.#assertActive();
    this.#rendererUpdateRejected = true;
    for (const text of this.#pendingMeasurements) this.#entries.get(text)!.preparedRevision = undefined;
  }

  /** Synchronizes the given Texts' transforms, or every retained transform when none are named. */
  syncTransforms(worldMatricesCurrent: boolean, updates?: readonly TransformUpdate<THREE.Object3D>[]): void {
    this.#assertActive();
    this.#target.synchronizeTransforms(worldMatricesCurrent, () => this.#services.syncTransforms(updates));
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#detachedQuery = undefined;
    let failurePresent = false;
    let failure: unknown;
    for (const [text, entry] of this.#entries) {
      try {
        entry.handle.dispose();
      } catch (error) {
        if (!failurePresent) {
          failurePresent = true;
          failure = error;
        }
      }
      reconciler.unbindFrom(text, this);
    }
    const cached = this.#detachedQueryCache;
    this.#detachedQueryCache = undefined;
    if (cached !== undefined) {
      try {
        cached.entry.handle.dispose();
      } catch (error) {
        if (!failurePresent) {
          failurePresent = true;
          failure = error;
        }
      }
    }
    this.#entries.clear();
    this.#textUnits = 0;
    this.#flowEntryCount = 0;
    this.#pendingMeasurements.clear();
    if (failurePresent) throw failure;
  }

  #stage(
    text: Text<RasterFormatMetadata>,
    desired: DesiredTextState<RasterFormatMetadata>,
    revision: number,
    order: number,
    orderScope: TextGroup | undefined,
    orderRank: number,
    presentation: TextPresentation,
    deferPostCommitFailure = false,
  ): { error: unknown } | undefined {
    const previous = this.#entries.get(text);
    let postCommitFailure: { error: unknown } | undefined;
    // Inherited presentation and scoped order can change without advancing this Text's desired revision.
    const placementOnly =
      previous !== undefined &&
      previous.stagedDesired.constraints.anchor !== desired.constraints.anchor &&
      previous.stagedRevision === previous.committedRevision &&
      !this.#pendingMeasurements.has(text) &&
      !this.#materialInvalidated &&
      !this.#rendererUpdateRejected &&
      previous.committedPresentation !== undefined &&
      sameTextPresentation(
        previous.committedPresentation,
        presentation.group,
        presentation.batchGroup,
        presentation.material,
        presentation.pixelSnapping,
        presentation.renderOrder,
      ) &&
      previous.committedOrder === order &&
      previous.committedOrderScope === orderScope &&
      Object.is(previous.committedOrderRank, orderRank) &&
      sameDesiredExceptAnchor(previous.stagedDesired, desired);
    const state = coreTextState(
      desired,
      text,
      presentation,
      order,
      (material, pixelSnapping, renderOrder, batchGroup) =>
        this.#materialBindings.get(material, pixelSnapping, renderOrder, batchGroup),
    );
    if (previous === undefined) {
      const handle = this.#services.createText(state);
      if (orderScope !== undefined) handle.updateParagraphOrder(order, orderScope, orderRank);
      this.#entries.set(text, {
        handle,
        textUnits: desired.text.length,
        flows: desired.flow !== undefined,
        stagedRevision: revision,
        preparedRevision: undefined,
        stagedOrder: order,
        stagedOrderScope: orderScope,
        stagedOrderRank: orderRank,
        stagedPresentation: presentation,
        committedRevision: -1,
        committedRenderOrder: undefined,
        committedPresentation: undefined,
        committedOrder: undefined,
        committedOrderScope: undefined,
        committedOrderRank: undefined,
        stagedDesired: desired,
        stagedAnchorOffset: undefined,
        committedAnchorOffset: undefined,
        notifiedLayout: undefined,
      });
      if (text.onLayout !== undefined) this.observeLayout(text, true);
      this.#textUnits += desired.text.length;
      this.#flowEntryCount += Number(desired.flow !== undefined);
    } else {
      const scopedOrderChanged =
        previous.stagedOrderScope !== orderScope || !Object.is(previous.stagedOrderRank, orderRank);
      let failure: { error: unknown } | undefined;
      try {
        previous.handle.update(state);
      } catch (error) {
        if (!(error instanceof PostCommitError)) throw error;
        failure = { error };
      }
      if (scopedOrderChanged) previous.handle.updateParagraphOrder(order, orderScope, orderRank);
      this.#textUnits += desired.text.length - previous.textUnits;
      previous.textUnits = desired.text.length;
      this.#flowEntryCount += Number(desired.flow !== undefined) - Number(previous.flows);
      previous.flows = desired.flow !== undefined;
      previous.stagedRevision = revision;
      previous.stagedOrder = order;
      previous.stagedOrderScope = orderScope;
      previous.stagedOrderRank = orderRank;
      previous.stagedPresentation = presentation;
      this.#pendingMeasurements.add(text);
      postCommitFailure = failure;
    }
    const entry = this.#entries.get(text)!;
    entry.stagedDesired = desired;
    // Re-anchoring published text places it at once from its prepared layout. Every other anchor is resolved
    // after the batch preparation, so a setter never lays out.
    entry.stagedAnchorOffset =
      desired.constraints.anchor === undefined || !placementOnly ? undefined : entry.handle.measure().anchorOffset;
    if (placementOnly) {
      entry.committedAnchorOffset = entry.stagedAnchorOffset;
      this.#root.queueTransform(text);
      entry.committedRevision = revision;
      reconciler.markCommitted(text, revision);
      this.#pendingMeasurements.delete(text);
      if (postCommitFailure !== undefined) {
        if (deferPostCommitFailure) return postCommitFailure;
        throw postCommitFailure.error;
      }
      return undefined;
    }
    this.#pendingMeasurements.add(text);
    if (postCommitFailure !== undefined) {
      if (deferPostCommitFailure) return postCommitFailure;
      throw postCommitFailure.error;
    }
    return undefined;
  }

  #assertActive(): void {
    if (this.#disposed) throw new Error('Three text batch has been disposed');
  }
}

function coreTextState(
  desired: DesiredTextState<RasterFormatMetadata>,
  transform: THREE.Object3D,
  presentation: TextPresentation,
  order: number,
  materialBinding: (
    material: ThreeTextMaterial | undefined,
    pixelSnapping: boolean,
    renderOrder: number,
    batchGroup: TextGroup | undefined,
  ) => ThreeMaterialBinding,
) {
  const { batchGroup, pixelSnapping, renderOrder } = presentation;
  const material = materialBinding(desired.material ?? presentation.material, pixelSnapping, renderOrder, batchGroup);
  const spans = mapTextSpanBindings(desired.spans, {
    font: (font) => font,
    material: (spanMaterial) => materialBinding(spanMaterial, pixelSnapping, renderOrder, batchGroup),
  });
  return {
    font: desired.font,
    text: spans.length === 0 ? desired.text : Object.freeze({ text: desired.text, spans }),
    transform,
    order,
    material,
    ...(desired.rasterPixelRatio === undefined ? {} : { rasterPixelRatio: desired.rasterPixelRatio }),
    style: desired.style,
    layout: desired.layout,
    constraints: desired.constraints,
    ...(desired.flow === undefined ? {} : { flow: desired.flow }),
  };
}

interface ThreeMaterialBindingVariants {
  readonly default: Map<string, ThreeMaterialBinding>;
  readonly custom: WeakMap<ThreeTextMaterial, Map<string, ThreeMaterialBinding>>;
}

class ThreeMaterialBindingCache {
  readonly #shared = createMaterialBindingVariants();
  readonly #scoped = new WeakMap<TextGroup, ThreeMaterialBindingVariants>();
  // Reconciliation stages sibling Texts contiguously; retain the hot variants without retaining their group.
  #recentGroup: WeakRef<TextGroup> | undefined;
  #recentScoped: ThreeMaterialBindingVariants | undefined;

  get(
    material: ThreeTextMaterial | undefined,
    pixelSnapping: boolean,
    renderOrder: number,
    batchGroup: TextGroup | undefined,
  ): ThreeMaterialBinding {
    let bindings = this.#shared;
    if (batchGroup !== undefined) {
      const recent = this.#recentScoped;
      if (recent !== undefined && this.#recentGroup?.deref() === batchGroup) {
        bindings = recent;
      } else {
        bindings = this.#scoped.get(batchGroup) ?? createMaterialBindingVariants();
        this.#scoped.set(batchGroup, bindings);
        this.#recentGroup = new WeakRef(batchGroup);
        this.#recentScoped = bindings;
      }
    }
    let variants: Map<string, ThreeMaterialBinding>;
    if (material === undefined) {
      variants = bindings.default;
    } else {
      variants = bindings.custom.get(material) ?? new Map();
      bindings.custom.set(material, variants);
    }
    const key = `${pixelSnapping ? 1 : 0}:${String(renderOrder)}`;
    let binding = variants.get(key);
    if (binding === undefined) {
      binding = Object.freeze({ material, pixelSnapping, renderOrder });
      setThreeBatchScope(binding, batchGroup);
      variants.set(key, binding);
    }
    return binding;
  }
}

/**
 * Resolves the FontFace selections a text's properties or update name, alone, in a stack, or in a span, to Fonts
 * leased from the text's handle. Properties that name none are returned as given.
 */
function resolveFontFaces<Properties extends { readonly font?: unknown; readonly text?: unknown }>(
  faces: TextFontFaceLeases,
  properties: Properties,
): Properties {
  let resolved = properties;
  const font = properties.font as FontFaceSelectionInput<RasterFormatMetadata> | undefined;
  if (font !== undefined) {
    const next = faces.font(font);
    if (next !== font) resolved = { ...resolved, font: next };
  }
  const text = properties.text;
  if (typeof text === 'object' && text !== null) {
    const next = faces.text(text as FormattedText<RasterFormatMetadata>);
    if (next !== text) resolved = { ...resolved, text: next };
  }
  return resolved;
}

function createMaterialBindingVariants(): ThreeMaterialBindingVariants {
  return {
    default: new Map(),
    custom: new WeakMap(),
  };
}

/** Text properties once every FontFace they name is resolved to a Font from the text's handle. */
type ResolvedTextProperties<Format extends RasterFormatMetadata> = Omit<TextProperties<Format>, 'font'> &
  Readonly<{ font: FontSelection<Format> }>;

function normalizeDesired<Format extends RasterFormatMetadata>(
  properties: ResolvedTextProperties<Format>,
  previous?: DesiredTextState<Format>,
): DesiredTextState<Format> {
  if (typeof properties !== 'object' || properties === null || Array.isArray(properties)) {
    throw new TypeError('Text properties are required');
  }
  const styleReused = previous !== undefined && properties.style === previous.style;
  const layoutReused = previous !== undefined && properties.layout === previous.layout;
  const constraintsReused = previous !== undefined && properties.constraints === previous.constraints;
  const flowReused = previous !== undefined && properties.flow === previous.flow;
  const style = styleReused
    ? previous.style
    : validatingInput(['style'], () =>
        reuseOrCreateTextStyleSnapshot(
          previous?.style,
          isOwnedTextPropertySnapshot(properties.style)
            ? (properties.style as TextStyle)
            : mergePropertyList(properties.style, 'Text style'),
          'Text style',
        ),
      );
  const layout = layoutReused
    ? previous.layout
    : validatingInput(['layout'], () => {
        const merged = isOwnedTextPropertySnapshot(properties.layout)
          ? (properties.layout as ParagraphLayout)
          : mergePropertyList(properties.layout, 'Text layout');
        assertParagraphLayout(merged, 'Text layout');
        return merged;
      });
  const constraints = constraintsReused
    ? previous.constraints
    : validatingInput(['constraints'], () => {
        const merged = isOwnedTextPropertySnapshot(properties.constraints)
          ? (properties.constraints as Constraints)
          : mergePropertyList(properties.constraints, 'Text constraints');
        assertConstraints(merged, 'Text constraints');
        return merged;
      });
  const normalizedFlow = flowReused
    ? previous.flow
    : properties.flow === undefined
      ? undefined
      : validatingInput(['flow'], () => normalizeTextFlow(properties.flow!, 'Text flow'));
  const flow =
    !flowReused && previous?.flow !== undefined && normalizedFlow !== undefined
      ? equalTextPropertySnapshots(previous.flow, normalizedFlow)
        ? previous.flow
        : normalizedFlow
      : normalizedFlow;
  if (!layoutReused || !constraintsReused) {
    validatingInput(layoutReused ? ['constraints'] : ['layout'], () => normalizedColumns(layout, constraints));
  }
  const formatted = typeof properties.text === 'string' ? undefined : properties.text;
  const text = validatingInput(['text'], () => {
    if (formatted !== undefined && !isFormattedText(formatted)) throw new TypeError('Text content is invalid');
    const content = formatted?.text ?? (properties.text as string);
    if (typeof content !== 'string') throw new TypeError('Text content must be a string or formatted text');
    return content;
  });
  if (style !== previous?.style || text.length !== previous.text.length) {
    validatingInput(['style'], () => assertTextStyleFeatureRanges(style, 0, text.length, 'Text style'));
  }
  const stated =
    (formatted?.spans as readonly TextSpan<Format>[] | undefined) ??
    (properties as DesiredTextState<Format>).spans ??
    [];
  let spans: readonly TextSpan<Format>[];
  if (previous !== undefined && previous.text === text && previous.spans === stated) {
    spans = stated;
  } else {
    spans = validatingInput(['text', 'spans'], () =>
      ownTextSpanRecords(previous?.spans, assertSpanRanges(text, stated), { kind: 'three' }),
    );
  }
  // A font disposed while a text still names it fails here, on the next setter, whatever that setter wrote.
  const rootTechniques = validatingInput(['font'], () =>
    immutableFontSelectionFonts(properties.font).map((font) => font.raster),
  );
  const inheritedTechniques = [
    ...rootTechniques,
    ...spans.flatMap((span) =>
      span.font === undefined ? [] : immutableFontSelectionFonts(span.font).map((font) => font.raster),
    ),
  ];
  validatingInput(['style'], () => assertTextEffectsSupported(style, inheritedTechniques, 'Text style'));
  for (const [index, span] of spans.entries()) {
    const spanStyle = span.style;
    if (spanStyle === undefined) continue;
    validatingInput(['text', 'spans', index, 'style'], () =>
      assertTextEffectsSupported(
        spanStyle,
        span.font === undefined ? rootTechniques : immutableFontSelectionFonts(span.font).map((font) => font.raster),
        `Text span ${index} style`,
      ),
    );
  }
  const rasterPixelRatio = properties.rasterPixelRatio;
  if (rasterPixelRatio !== undefined && (!Number.isFinite(rasterPixelRatio) || rasterPixelRatio <= 0)) {
    throw new GlyphInputError(['rasterPixelRatio'], 'Text rasterPixelRatio must be positive and finite');
  }
  return desiredTextState(
    properties.font,
    text,
    spans,
    style,
    layoutReused ? layout : reuseOrCreateTextPropertySnapshot(previous?.layout, layout, 'Text layout'),
    constraintsReused
      ? constraints
      : reuseOrCreateTextPropertySnapshot(previous?.constraints, constraints, 'Text constraints'),
    flow,
    rasterPixelRatio,
    properties.material,
  );
}

/**
 * The only place a desired state is built, so the state a text setter restates shares the hidden class of the one
 * normalization produced. A second site would give its states a class of their own, and the engine deoptimizes
 * each function specialised on a class once its last state is released. An absent property stays absent.
 */
function desiredTextState<Format extends RasterFormatMetadata>(
  font: FontSelection<Format>,
  text: string,
  spans: readonly TextSpan<Format>[],
  style: TextStyle,
  layout: ParagraphLayout,
  constraints: Constraints,
  flow: TextFlow | undefined,
  rasterPixelRatio: number | undefined,
  material: ThreeTextMaterial | undefined,
): DesiredTextState<Format> {
  const desired: { -readonly [Key in keyof DesiredTextState<Format>]: DesiredTextState<Format>[Key] } = {
    font,
    text,
    spans,
    style,
    layout,
    constraints,
  };
  if (flow !== undefined) desired.flow = flow;
  if (rasterPixelRatio !== undefined) desired.rasterPixelRatio = rasterPixelRatio;
  if (material !== undefined) desired.material = material;
  return Object.freeze(desired);
}

function replaceDesiredString<Format extends RasterFormatMetadata>(
  previous: DesiredTextState<Format>,
  text: string,
): DesiredTextState<Format> {
  if (text.length !== previous.text.length) {
    validatingInput(['style'], () => assertTextStyleFeatureRanges(previous.style, 0, text.length, 'Text style'));
  }
  return desiredTextState(
    previous.font,
    text,
    emptyTextSpans,
    previous.style,
    previous.layout,
    previous.constraints,
    previous.flow,
    previous.rasterPixelRatio,
    previous.material,
  );
}

function sameDesiredTextState<Format extends RasterFormatMetadata>(
  previous: DesiredTextState<Format>,
  next: DesiredTextState<Format>,
): boolean {
  return (
    previous.font === next.font &&
    previous.text === next.text &&
    previous.spans === next.spans &&
    previous.style === next.style &&
    previous.layout === next.layout &&
    previous.constraints === next.constraints &&
    previous.flow === next.flow &&
    Object.is(previous.rasterPixelRatio ?? 1, next.rasterPixelRatio ?? 1) &&
    previous.material === next.material
  );
}

/** Whether `next` differs in a layout input: anything but colour, opacity and material. */
function changesDesiredLayout<Format extends RasterFormatMetadata>(
  previous: DesiredTextState<Format>,
  next: DesiredTextState<Format>,
): boolean {
  if (
    previous.font !== next.font ||
    previous.text !== next.text ||
    previous.layout !== next.layout ||
    previous.constraints !== next.constraints ||
    previous.flow !== next.flow ||
    !Object.is(previous.rasterPixelRatio ?? 1, next.rasterPixelRatio ?? 1) ||
    changesLayoutStyle(previous.style, next.style)
  ) {
    return true;
  }
  if (previous.spans === next.spans) return false;
  return (
    previous.spans.length !== next.spans.length ||
    previous.spans.some((span, index) => {
      const other = next.spans[index]!;
      return (
        span.start !== other.start ||
        span.end !== other.end ||
        span.font !== other.font ||
        changesLayoutStyle(span.style, other.style)
      );
    })
  );
}

function assertNoRawSpans(value: object, subject: string): void {
  if (Object.hasOwn(value, 'spans')) {
    throw new TypeError(`${subject} cannot declare raw spans; compose formatted text with txt and span`);
  }
}

function isFormattedText(value: unknown): value is FormattedText<RasterFormatMetadata> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as { text?: unknown }).text === 'string' &&
    Array.isArray((value as { spans?: unknown }).spans)
  );
}

function assertSpanRanges<Format extends RasterFormatMetadata>(
  text: string,
  spans: readonly TextSpan<Format>[],
): readonly TextSpan<Format>[] {
  for (const [index, span] of spans.entries()) {
    if (typeof span !== 'object' || span === null || Array.isArray(span)) {
      throw new TypeError(`Text span ${index} must be an object`);
    }
    assertRange(`span ${index}`, span.start, span.end, text.length);
  }
  assertSpansNest(spans);
  return spans;
}

function assertRange(subject: string, start: number, end: number, length: number): void {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
    throw new RangeError(`${subject} offsets must be integers, received (${start}, ${end})`);
  }
  if (start > end) throw new RangeError(`${subject} is inverted: start ${start} is after end ${end}`);
  if (start < 0 || end > length) {
    throw new RangeError(`${subject} covers [${start}, ${end}) outside text of length ${length}`);
  }
}

function assertSpansNest<Format extends RasterFormatMetadata>(spans: readonly TextSpan<Format>[]): void {
  if (spans.length < 2) return;

  let canonical = true;
  let previousIndex = -1;
  for (let index = 0; index < spans.length; index++) {
    const span = spans[index]!;
    if (span.start === span.end) continue;
    if (previousIndex !== -1) {
      const previous = spans[previousIndex]!;
      if (span.start < previous.start || (span.start === previous.start && span.end > previous.end)) {
        canonical = false;
        break;
      }
    }
    previousIndex = index;
  }

  let order: number[] | undefined;
  if (!canonical) {
    order = spans.map((_, index) => index);
    order.sort((left, right) => spans[left]!.start - spans[right]!.start || spans[right]!.end - spans[left]!.end);
  }

  const open: number[] = [];
  let previousOrderedIndex = -1;
  let duplicateFirstIndex = -1;
  let duplicateSecondIndex = -1;
  const count = order?.length ?? spans.length;
  for (let position = 0; position < count; position++) {
    const index = order?.[position] ?? position;
    const span = spans[index]!;
    if (span.start === span.end) continue;

    while (open.length !== 0 && span.start >= spans[open[open.length - 1]!]!.end) open.pop();
    const enclosingIndex = open[open.length - 1];
    if (enclosingIndex !== undefined && span.end > spans[enclosingIndex]!.end) {
      throw new RangeError(
        `span ${index} [${span.start}, ${span.end}) partially overlaps span ${enclosingIndex}; spans must nest or be disjoint`,
      );
    }

    if (previousOrderedIndex !== -1) {
      const previous = spans[previousOrderedIndex]!;
      // Defer duplicate rejection so crossing errors retain precedence.
      if (
        span.start === previous.start &&
        span.end === previous.end &&
        (duplicateSecondIndex === -1 || index < duplicateSecondIndex)
      ) {
        duplicateFirstIndex = previousOrderedIndex;
        duplicateSecondIndex = index;
      }
    }
    open.push(index);
    previousOrderedIndex = index;
  }

  if (duplicateSecondIndex !== -1) {
    const span = spans[duplicateSecondIndex]!;
    throw new RangeError(
      `span ${duplicateSecondIndex} duplicates span ${duplicateFirstIndex} over [${span.start}:${span.end})`,
    );
  }
}

function normalizePixelSnapping(value: boolean | undefined): boolean {
  if (value === undefined || value === false) return false;
  if (value === true) return true;
  throw new TypeError('pixelSnapping must be a boolean');
}

function normalizeTextGroupBatching(value: TextGroupBatching | undefined): TextGroupBatching {
  if (value === undefined || value === 'auto') return 'auto';
  if (value === 'shared' || value === 'group') return value;
  throw new TypeError('TextGroup batching must be "auto", "shared", or "group"');
}

/** Records every untracked node from a Text to its tree root and returns the Text's nearest Scene. */
function trackAncestry(
  text: THREE.Object3D,
  tracked: Map<THREE.Object3D, TrackedNode>,
  ancestors: TrackedNode[],
): THREE.Scene | undefined {
  const path: THREE.Object3D[] = [];
  let node: THREE.Object3D | null = text;
  let resolved: TrackedNode | undefined;
  while (node !== null) {
    resolved = tracked.get(node);
    if (resolved !== undefined) break;
    path.push(node);
    node = node.parent;
  }
  if (resolved !== undefined && !resolved.ancestor && path.length !== 0) {
    resolved.ancestor = true;
    ancestors.push(resolved);
  }
  let scene = resolved?.scene;
  for (let index = path.length - 1; index >= 0; index -= 1) {
    const current = path[index]!;
    if ((current as THREE.Scene).isScene === true) scene = current as THREE.Scene;
    const record: TrackedNode = { node: current, scene, visible: current.visible, ancestor: index !== 0 };
    tracked.set(current, record);
    if (index !== 0) ancestors.push(record);
  }
  return scene;
}

/** Copies `elements` into `observed` and reports whether any of the sixteen values differed. */
function observeMatrix(elements: ArrayLike<number>, observed: Float64Array): boolean {
  let changed = false;
  for (let index = 0; index < 16; index += 1) {
    const value = elements[index]!;
    if (observed[index] === value) continue;
    observed[index] = value;
    changed = true;
  }
  return changed;
}

function nearestScene(object: THREE.Object3D): THREE.Scene | undefined {
  let current: THREE.Object3D | null = object;
  while (current !== null) {
    if ((current as THREE.Scene).isScene === true) return current as THREE.Scene;
    current = current.parent;
  }
  return undefined;
}

function followingSiblingBranches(
  reference: THREE.Object3D,
  parent: THREE.Object3D,
): ReadonlySet<THREE.Object3D> | undefined {
  const referenceIndex = parent.children.indexOf(reference);
  if (referenceIndex === -1 || referenceIndex === parent.children.length - 1) return undefined;
  const branches = new Set<THREE.Object3D>();
  for (let index = referenceIndex + 1; index < parent.children.length; index += 1) {
    branches.add(parent.children[index]!);
  }
  return branches;
}

/** Whether an object belongs to a top-level subtree that Three has not visited in the current parent traversal. */
function belongsToParentBranch(
  object: THREE.Object3D,
  parent: THREE.Object3D,
  branches: ReadonlySet<THREE.Object3D>,
): boolean {
  let branch = object;
  while (branch.parent !== parent) {
    if (branch.parent === null) return false;
    branch = branch.parent;
  }
  return branches.has(branch);
}

function collectTextDescendants(group: TextGroup, result: Text<RasterFormatMetadata>[]): Text<RasterFormatMetadata>[] {
  result.length = 0;
  for (const child of group.children) collectTextTree(child, result, false);
  return result;
}

function collectTextTree(object: THREE.Object3D, result: Text<RasterFormatMetadata>[], includeDisposed: boolean): void {
  if (object instanceof Text && (includeDisposed || !object.disposed)) {
    result.push(object);
  }
  for (const child of object.children) collectTextTree(child, result, includeDisposed);
}

function paragraphOrderRank(text: Text<RasterFormatMetadata>): number {
  if (!Number.isFinite(text.renderOrder)) throw new RangeError('Text renderOrder must be finite');
  return text.renderOrder === 0 ? 0 : text.renderOrder;
}

function resolveTextPresentation(text: Text<RasterFormatMetadata>): TextPresentation {
  const root = reconciler.root(text);
  let group: TextGroup | undefined;
  let explicitBatchGroup: TextGroup | undefined;
  let outermostGroup: TextGroup | undefined;
  let material: ThreeTextMaterial | undefined;
  let pixelSnapping: boolean | undefined;
  let renderOrder: number | undefined;
  let parent = text.parent;
  while (parent !== null) {
    if (parent instanceof TextGroup) {
      if (parent.disposed) {
        parent = parent.parent;
        continue;
      }
      if (textGroupRoots.get(parent) !== root) {
        throw new TypeError('one Three TextGroup cannot contain Text objects from different Glyph roots');
      }
      group ??= parent;
      explicitBatchGroup ??= parent.batching === 'group' ? parent : undefined;
      outermostGroup = parent;
      material ??= parent.material;
      pixelSnapping ??= parent.pixelSnapping;
      renderOrder ??= statedTextGroupRenderOrder(parent);
    }
    parent = parent.parent;
  }
  const batchGroup = explicitBatchGroup ?? (outermostGroup?.batching === 'auto' ? outermostGroup : undefined);
  const resolvedMaterial = material ?? root.material;
  const resolvedPixelSnapping = pixelSnapping ?? text.pixelSnapping;
  // Inside a group the child's renderOrder is a Rust paragraph rank, never a
  // Three material/draw key. An entirely unstated group shares Three's default 0.
  const resolvedRenderOrder = renderOrder ?? (group === undefined ? text.renderOrder : 0);
  if (!Number.isFinite(resolvedRenderOrder)) throw new RangeError('Text renderOrder must be finite');
  const cached = textPresentations.get(text);
  if (
    cached !== undefined &&
    sameTextPresentation(cached, group, batchGroup, resolvedMaterial, resolvedPixelSnapping, resolvedRenderOrder)
  )
    return cached;
  const presentation: TextPresentation = Object.freeze({
    group,
    batchGroup,
    material: resolvedMaterial,
    pixelSnapping: resolvedPixelSnapping,
    renderOrder: resolvedRenderOrder,
  });
  textPresentations.set(text, presentation);
  return presentation;
}

function statedTextGroupRenderOrder(group: TextGroup): number | undefined {
  const state = textGroupObservations.get(group);
  if (state === undefined) throw new Error('TextGroup render-order state is unavailable');
  observeTextGroupRenderOrder(group, state);
  return state.stated;
}

function observeTextGroupRenderOrder(
  group: TextGroup,
  state: TextGroupObservationState | undefined = textGroupObservations.get(group),
): boolean {
  if (state === undefined) throw new Error('TextGroup render-order state is unavailable');
  if (state.observed === group.renderOrder) return false;
  if (!Number.isFinite(group.renderOrder)) throw new RangeError('TextGroup renderOrder must be finite');
  state.observed = group.renderOrder;
  state.stated = group.renderOrder;
  // Whichever reader observes the change first, the next publication must restate the group's members.
  textGroupRoots.get(group)?.markReconcileDirty();
  return true;
}

function observeTextGroupVisibility(group: TextGroup, visible: boolean): boolean {
  const state = textGroupObservations.get(group);
  if (state === undefined) throw new Error('TextGroup observation state is unavailable');
  if (state.visible === visible) return false;
  state.visible = visible;
  return true;
}

function sameTextPresentation(
  left: TextPresentation,
  group: TextPresentation['group'],
  batchGroup: TextPresentation['batchGroup'],
  material: TextPresentation['material'],
  pixelSnapping: TextPresentation['pixelSnapping'],
  renderOrder: TextPresentation['renderOrder'],
): boolean {
  return (
    left.group === group &&
    left.batchGroup === batchGroup &&
    left.material === material &&
    left.pixelSnapping === pixelSnapping &&
    left.renderOrder === renderOrder
  );
}

function validateTextDomains(texts: readonly Text<RasterFormatMetadata>[]): void {
  let root: ThreeRootHost | undefined;
  for (const text of texts) {
    if (text.disposed) throw new TypeError('disposed Text cannot be attached');
    const candidate = reconciler.root(text);
    if (root !== undefined && candidate !== root) {
      throw new TypeError('one TextGroup cannot span different Glyph roots');
    }
    root = candidate;
  }
}

/** Whether a summary says the same as the one a layout callback last received. */
function sameLayoutSummary(previous: ParagraphLayoutSummary | undefined, next: ParagraphLayoutSummary): boolean {
  return (
    previous !== undefined &&
    (previous === next ||
      (previous.width === next.width &&
        previous.height === next.height &&
        previous.lineCount === next.lineCount &&
        previous.glyphCount === next.glyphCount &&
        previous.anchorOffset.x === next.anchorOffset.x &&
        previous.anchorOffset.y === next.anchorOffset.y))
  );
}

function sameAnchorOffset(left: LayoutPoint | undefined, right: LayoutPoint | undefined): boolean {
  return left === right || (left !== undefined && right !== undefined && left.x === right.x && left.y === right.y);
}

function checkedNextRevision(current: number): number {
  const next = current + 1;
  if (!Number.isSafeInteger(next)) throw new RangeError('Text revisions are exhausted');
  return next;
}

function sameDesiredExceptAnchor(
  previous: DesiredTextState<RasterFormatMetadata>,
  next: DesiredTextState<RasterFormatMetadata>,
): boolean {
  const beforeAnchor = previous.constraints?.anchor;
  const afterAnchor = next.constraints?.anchor;
  if (beforeAnchor === afterAnchor) return false;

  return (
    previous.font === next.font &&
    previous.text === next.text &&
    previous.spans === next.spans &&
    previous.style === next.style &&
    previous.layout === next.layout &&
    previous.flow === next.flow &&
    previous.material === next.material &&
    Object.is(previous.rasterPixelRatio ?? 1, next.rasterPixelRatio ?? 1) &&
    sameConstraintSizes(previous.constraints, next.constraints)
  );
}

/** What one root learns of the renders of a Scene it counts. */
interface RenderCounter {
  readonly begin: (scene: THREE.Scene) => void;
  readonly end: (scene: THREE.Scene) => void;
  readonly throwFound: () => void;
}

interface CountedSceneRenders {
  readonly counters: Set<RenderCounter>;
  /** Whether the Scene still has these hooks: an application may have replaced or wrapped them since. */
  readonly current: () => boolean;
  readonly restore: () => void;
}

/** One pair of hooks for each Scene, whichever roots count it: roots come and go in any order. */
const sceneRenders = new WeakMap<THREE.Scene, CountedSceneRenders>();

function countSceneRenders(scene: THREE.Scene): CountedSceneRenders {
  const before = scene.onBeforeRender;
  const after = scene.onAfterRender;
  const counters = new Set<RenderCounter>();
  const onBeforeRender = function (this: THREE.Scene, ...parameters: Parameters<THREE.Scene['onBeforeRender']>): void {
    const [renderer, compiled] = parameters;
    if (compiling(renderer)) {
      if (counters.size !== 0) compiled.traverse((object) => trackDrawRenderer(object, renderer));
    } else {
      for (const counter of counters) counter.begin(scene);
    }
    before.apply(this, parameters);
  };
  const onAfterRender = function (this: THREE.Scene, ...parameters: Parameters<THREE.Scene['onAfterRender']>): void {
    for (const counter of counters) counter.end(scene);
    after.apply(this, parameters);
    for (const counter of counters) counter.throwFound();
  };
  scene.onBeforeRender = onBeforeRender;
  scene.onAfterRender = onAfterRender;
  return {
    counters,
    current: () => scene.onBeforeRender === onBeforeRender && scene.onAfterRender === onAfterRender,
    restore: () => {
      scene.onBeforeRender = before;
      scene.onAfterRender = after;
    },
  };
}

/**
 * Whether `renderer` is inside `compileAsync`. Three r185/r186 hold the pending compilations in
 * `_compilationPromises` only for that call; a render leaves it `null`.
 */
function compiling(renderer: unknown): boolean {
  return (
    typeof renderer === 'object' &&
    renderer !== null &&
    Array.isArray((renderer as { readonly _compilationPromises?: unknown })._compilationPromises)
  );
}
