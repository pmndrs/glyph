import type { TextEditingQueries } from '../text-editing.js';
import type { Font } from '../font.js';
import type { FontFaceRasterOf, FontFaceSelection } from '../font-face.js';
import type { BorrowedGlyphLayout, GlyphLayoutInspection, ParagraphLayoutSummary } from '../layout.js';
import type { FontSelection } from '../loaded-font.js';
import type { GlyphBindingSet, GlyphConfig as LegacyGlyphConfig } from './legacy-glyph.js';
import type { RasterFormatMetadata } from './raster-format.js';
import type { Constraints, ParagraphLayout, TextFlow, TextStyle } from '../text-properties.js';
import type { PortableResource } from './resources.js';
import type { CodecBuffer, CodecBufferId, CodecDescriptor, CodecIdFactory, CodecProgram } from './codec.js';

export type GlyphBufferDeclaration = Readonly<{ kind: 'codec'; value: CodecBuffer }> | Readonly<{ kind: 'placement' }>;

/** A value a device part made. Core disposes it exactly once, after nothing draws from it. */
export interface GlyphOwned {
  dispose(): void;
}

/** The portable data of one font resource that draws need on the host. */
export interface GlyphResourceInput {
  /** Raster format of the font, such as `pmndrs.msdf`. */
  readonly format: string;
  readonly resourceName: string;
  readonly payload: PortableResource;
  /** Every resource the same compiled font declares once, by the name its schema gives it. */
  readonly resources: ReadonlyMap<string, PortableResource>;
}

/** One lane of glyph rows, or the root's placement table, that needs a host buffer. */
export interface GlyphBufferInput {
  /** The program whose rows it holds; the placement table belongs to none. */
  readonly program: CodecProgram | undefined;
  readonly declaration: GlyphBufferDeclaration;
  readonly scalarType: 'f32' | 'u32' | 'u16';
  readonly vectorWidth: number;
  readonly capacityRecords: number;
  readonly byteLength: number;
}

/**
 * The buffers that hold a draw's rows. Draws over the same buffers get the same object until one of the buffers is
 * replaced, so a host can keep what it binds by it.
 */
export interface GlyphDrawBuffers<Buffer> {
  /** The lanes of the program's rows by the id its schema declares. */
  readonly lanes: ReadonlyMap<CodecBufferId, Buffer>;
  /** The root's table of paragraph placements, which a row's placement slot indexes. */
  readonly placements: Buffer | undefined;
}

/** One draw: consecutive rows with one program, resource and material. */
export interface GlyphDrawInput<Resource, Buffer, Material, Transform> {
  readonly program: CodecProgram;
  /** Selects a variant of the program, as its raster declares. */
  readonly variant: number;
  /** Undefined for text decorations, which are plain rectangles. */
  readonly resource: Resource | undefined;
  readonly buffers: GlyphDrawBuffers<Buffer>;
  readonly material: Material | undefined;
  /** Moves the whole draw. Undefined when the rows name their transforms through a `transformIndex` lane. */
  readonly transform: Transform | undefined;
  /** Paint layer in the text: 0 under its glyphs, 1 its glyphs, 2 over them. */
  readonly depth: number;
  readonly start: number;
  /** Rows, not glyphs: a row that is all zeros draws nothing. */
  readonly count: number;
}

/**
 * How one renderer keeps and draws glyphs. Core calls the parts with what changed, in the order they are listed, and
 * calls none when nothing did. The first argument is the `boundary` the root was created with.
 *
 * To change one part of an existing config, spread its device and replace that part, which may call the one it replaces.
 * If a part throws, core disposes everything the root holds, leaves it empty and throws. The next publication then sends
 * everything again.
 */
export interface GlyphDevice<
  Boundary,
  Resource extends GlyphOwned,
  Buffer extends GlyphOwned,
  Draw extends GlyphOwned,
  Material,
  Transform,
> {
  /** Makes a font's resource available to draws. */
  readonly resource: (boundary: Boundary, input: GlyphResourceInput) => Resource;
  /**
   * Makes a buffer. A buffer that must grow is made anew: core writes all its rows, makes the draws over it again and
   * then disposes the one before.
   */
  readonly buffer: (boundary: Boundary, input: GlyphBufferInput) => Buffer;
  /** Copies changed rows into a buffer. The bytes are borrowed and valid only during the call. */
  readonly write: (boundary: Boundary, buffer: Buffer, byteOffset: number, bytes: Uint8Array) => void;
  /**
   * Gives a transform its row in the host's transform table, which is what a `transformIndex` lane indexes, or takes it
   * away with `undefined`. Core also calls it to move a transform, through `services.syncTransforms()`.
   */
  readonly transform?: (boundary: Boundary, transform: Transform, index: number | undefined) => void;
  /** Makes a draw. One that changed is made anew, and the one before is disposed. */
  readonly draw: (boundary: Boundary, input: GlyphDrawInput<Resource, Buffer, Material, Transform>) => Draw;
  /** Receives every draw of the root in paint order, whenever that list is another one than before. */
  readonly order: (boundary: Boundary, draws: readonly Draw[]) => void;
  /** Ends a publication that called any other part. */
  readonly finish?: (boundary: Boundary) => void;
}

/** Codec selected by `GlyphConfig.encode`; codec-named values remain an internal ABI detail. */
export interface Codec {
  readonly descriptor: CodecDescriptor;
  /** Selects one descriptor capability set; omission selects the descriptor's first set. */
  readonly capabilitySet?: number;
  /** Releases encode-owned registrations after every root and font lease has stopped. */
  dispose?(): void;
}

export interface EncodeContext {
  /** Renderer integration identity used only for diagnostics. */
  readonly integration: string;
  /** Collision-checked identities supplied by the handle's engine state. */
  readonly ids: CodecIdFactory;
}

export interface ResourceLease<Value extends object> {
  readonly value: Value;
  readonly disposed: boolean;
  dispose(): void;
}

/** Renderer-defined publication root selected through one configured handle. */
export interface GlyphRoot {
  /** Stable customization label. `undefined` denotes the handle's anonymous root. */
  readonly name: string | undefined;
  /** Owning configured handle. The anonymous root returns the handle itself. */
  readonly handle: GlyphHandle;
  readonly disposed: boolean;
  dispose(): void;
}

/** Terminal named root selected from a configured handle. */
export type GlyphNamedRoot<Root extends GlyphRoot> = Root & {
  readonly name: string;
  readonly handle: GlyphHandle<Root>;
};

/** Root-owned lifecycle of one named adapter handle and its idempotent publication roots. */
export type GlyphHandle<Root extends GlyphRoot = GlyphRoot> = ((name: string) => GlyphNamedRoot<Root>) &
  Root & {
    /** Returns the idempotent named root. The handle itself fronts its anonymous default root. */
    readonly name: undefined;
    /** The anonymous root is already the handle, so ownership is reflexive here. */
    readonly handle: GlyphHandle<Root>;
    readonly disposed: boolean;
    dispose(): void;
  };

/** One adapter-authored formatted span before core interns its renderer identities. */
export interface GlyphTextSpan<Format extends RasterFormatMetadata, MaterialInput> {
  readonly start: number;
  readonly end: number;
  readonly font?: FontSelection<Format>;
  readonly material?: MaterialInput;
  readonly style?: TextStyle;
}

/** Adapter-authored formatted content accepted by a root Text controller. */
export interface GlyphFormattedText<Format extends RasterFormatMetadata, MaterialInput> {
  readonly text: string;
  readonly spans: readonly GlyphTextSpan<Format, MaterialInput>[];
}

/** Complete desired Text state; adapters own partial-update and inheritance semantics above it. */
export interface GlyphTextState<Format extends RasterFormatMetadata, MaterialInput, TransformInput> {
  readonly font: FontSelection<Format>;
  readonly text: string | GlyphFormattedText<Format, MaterialInput>;
  readonly transform: TransformInput;
  readonly material?: MaterialInput;
  readonly order?: number;
  readonly rasterPixelRatio?: number;
  readonly style?: TextStyle;
  readonly layout?: ParagraphLayout;
  readonly constraints?: Constraints;
  /** Paragraph-local 2D flow regions and exclusions. */
  readonly flow?: TextFlow;
}

/** Narrow integration controller held privately by an adapter's Text object. */
export interface GlyphTextController<Format extends RasterFormatMetadata, MaterialInput, TransformInput> {
  readonly disposed: boolean;
  update(state: GlyphTextState<Format, MaterialInput, TransformInput>): void;
  /** Changes only this paragraph's root slot and scoped rank; shaping, layout, and measurement remain reusable. */
  updateParagraphOrder(order: number, scope: object | undefined, rank: number): void;
  /**
   * The error that refused this text's last preparation, or `undefined`. A refusal is local to the text: it
   * draws nothing and its siblings are unaffected until its input changes or it is disposed.
   */
  readonly refusal: unknown;
  /** Whether every batch preparation returns this text's summary; an adapter sets it for a layout callback. */
  keepMeasured: boolean;
  /**
   * Whether this text's current value is still to be prepared. After a frame's preparation that is a text held
   * for the next frame's layout phase: its owner neither reads it nor counts it as published.
   */
  readonly awaitsPreparation: boolean;
  /** The current summary if the last preparation returned one, without preparing or entering the engine. */
  preparedMeasurement(): ParagraphLayoutSummary | undefined;
  measure(): ParagraphLayoutSummary;
  /** Returns aggregate metrics after positioning glyphs so ink bounds are authoritative. */
  measureInk(): ParagraphLayoutSummary;
  inspect(): GlyphLayoutInspection;
  /** Synchronously reads indexed glyph data and returns the callback's result. The view expires when the callback exits; repeated unchanged reads may retain one private canonical snapshot. */
  readGlyphs<Result>(read: (glyphs: BorrowedGlyphLayout) => Result): Result;
  /** Carets, hit testing, movement, unit boundaries and range rectangles over the current desired layout. */
  readonly editing: TextEditingQueries;
  dispose(): void;
}

/** Optional semantic products for the next `shape()` publication. */
export interface GlyphShapeOptions {
  readonly semanticViews?: 'none' | 'measurement' | 'layout-inspection' | 'all';
}

/** Core-owned shaping/publication services scoped to exactly one anonymous or named root. */
export interface GlyphRootServices<Material, Transform> {
  /** @internal Throws before host state changes when this root owns a staged publication. */
  assertMutationAllowed(): void;
  /** @internal Whether layout callbacks are running: a host refuses a layout-input write it has not staged yet. */
  readonly layoutPhaseActive: boolean;
  /** @internal Reject lifecycle mutation while this root belongs to an active engine publication or settlement. */
  _preflightLifecycleMutation(): void;
  /** @internal Whether this root is already queued for the next engine shape transaction. */
  _isShapeQueued(): boolean;
  /** Throws when `text` holds more UTF-16 units than one text of this root accepts, so an adapter can refuse it in its own setter. */
  assertTextUnits(text: string): void;
  createText<Format extends RasterFormatMetadata>(
    state: GlyphTextState<Format, Material, Transform>,
  ): GlyphTextController<Format, Material, Transform>;
  /** Schedules root-owned semantic or presentation state for the next top-level `glyph.shape()`. */
  invalidate(): void;
  /** Moves the named transforms, or every one, without shaping: the device's `transform` part places them again. */
  syncTransforms(transforms?: Iterable<Transform>): void;
}

/** Renderer-neutral lifecycle hooks surrounding one root's contribution to `glyph.shape()`. */
export interface GlyphRootShapeHooks {
  /** Reconciles retained adapter state. Returning false defers this root until its next invalidation. */
  prepare?(): GlyphShapeOptions | false | undefined;
  /**
   * Runs after every dirty paragraph of this root is prepared and before anything is published. Reading a text
   * here enters the engine at most to serialize a summary; this is where an adapter resolves anchors.
   */
  prepared?(): void;
  /** Runs instead of `accepted` when the renderer already draws this root's desired state. */
  unchanged?(): void;
  /**
   * Runs the root's layout callbacks, after every dirty root is prepared and before any is published. The adapter
   * contains each callback's exception; while callbacks run, a write to a layout input of any text throws.
   */
  layout?(): void;
  /** Runs when a setter leaves this root needing a frame, so a host with an on-demand loop can request one. */
  invalidated?(): void;
  /** Runs after the device parts drew this root's publication. */
  accepted?(): void;
  /** Runs after this root failed. If one of its device parts threw, the root draws nothing now. */
  rejected?(error: unknown): void;
}

/** Fixed safety and capacity limits for one configured root's command publication. */
export interface GlyphCommandLimits {
  readonly maxParagraphs: number;
  readonly maxClusters: number;
  readonly maxLines: number;
  readonly maxRegions: number;
  readonly maxExclusions: number;
  readonly maxInlineObjects: number;
  readonly maxSlotsPerBand: number;
  readonly maxOutputBytes: number;
}

/** Initial capacities for one configured root's command publication. */
export interface GlyphCommandCapacity {
  readonly limits: GlyphCommandLimits;
  readonly requestBytes: number;
  readonly resultBytes: number;
  readonly textUnits: number;
  /**
   * The most UTF-16 units one text may hold. A setter that exceeds it throws, so the limit an author meets is
   * this number and not however much memory the device happens to have. Defaults to 65,536.
   */
  readonly maxTextUnits?: number;
}

/** Adapter-provided host state used to finish one core-owned publication root. */
export interface GlyphRootCreateOptions<Boundary> {
  /** What this root's device parts receive as their first argument. */
  readonly boundary: Boundary;
  readonly shape?: GlyphRootShapeHooks;
  /** Runs after core disposed everything the device parts made. */
  readonly dispose?: () => void;
}

/** Two-phase root construction breaks the services/root/boundary cycle without exposing internals. */
export interface GlyphRootRecipeContext<Boundary, Material, Transform, CodecValue extends Codec = Codec> {
  readonly name: string | undefined;
  readonly codec: CodecValue;
  readonly fonts: GlyphHandleFonts | undefined;
  readonly services: GlyphRootServices<Material, Transform>;
  create<Extension extends object>(
    extension: Extension,
    options: GlyphRootCreateOptions<Boundary>,
  ): Extension & GlyphRoot;
}

/** Config recipe for the anonymous root and every idempotent named root. */
export interface GlyphRootRecipe<
  Root extends GlyphRoot,
  Boundary,
  Material,
  Transform,
  CodecValue extends Codec = Codec,
> {
  create(context: GlyphRootRecipeContext<Boundary, Material, Transform, CodecValue>): Root;
}

/** Runtime-owned FontFace state made available to one configured renderer handle. */
export interface GlyphHandleFonts {
  isLoaded<const Selection extends FontFaceSelection>(selection: Selection): boolean;
  load<const Selection extends FontFaceSelection>(selection: Selection): Promise<Selection>;
  acquire<const Selection extends FontFaceSelection>(selection: Selection): Font<FontFaceRasterOf<Selection>>;
  /** Borrow the store-owned immutable source. Callers must not dispose this value. */
  peek<const Selection extends FontFaceSelection>(selection: Selection): Font<FontFaceRasterOf<Selection>>;
}

type GlyphFontFormats<Formats extends object> = Readonly<{
  [Key in keyof Formats]: Formats[Key] extends RasterFormatMetadata ? Formats[Key] : never;
}>;

/** Handle-relative format keys used to resolve FontFace format declarations. */
type GlyphFontFormatKey<Formats extends object> = [keyof Formats] extends [never]
  ? string
  : Extract<keyof Formats, string>;
export interface GlyphFontConfig<Formats extends object> {
  readonly default: GlyphFontFormatKey<Formats>;
  readonly formats: GlyphFontFormats<Formats>;
}

/** Everything that makes glyph draw through one renderer, and the only place to customize it. */
export interface GlyphConfig<
  Root extends GlyphRoot,
  Boundary,
  Resource extends GlyphOwned,
  Buffer extends GlyphOwned,
  Draw extends GlyphOwned,
  Material,
  Transform,
  FontFormats extends object = object,
  CodecValue extends Codec = Codec,
> {
  readonly fonts?: GlyphFontConfig<FontFormats>;
  readonly commands?: Partial<GlyphCommandCapacity>;
  encode(context: EncodeContext): CodecValue;
  readonly device: GlyphDevice<Boundary, Resource, Buffer, Draw, Material, Transform>;
  readonly root: GlyphRootRecipe<Root, Boundary, Material, Transform, CodecValue>;
}

export type GlyphConfigHandle<Config> = Config extends {
  readonly root: { create(...args: never[]): infer Root extends GlyphRoot };
}
  ? GlyphHandle<Root>
  : never;

/** Checks a config and infers what its device parts pass to each other. */
export function defineGlyphConfig<
  Root extends GlyphRoot,
  Boundary,
  Resource extends GlyphOwned,
  Buffer extends GlyphOwned,
  Draw extends GlyphOwned,
  Material,
  Transform,
  FontFormats extends object,
  CodecValue extends Codec,
>(
  config: GlyphConfig<Root, Boundary, Resource, Buffer, Draw, Material, Transform, FontFormats, CodecValue>,
): GlyphConfig<Root, Boundary, Resource, Buffer, Draw, Material, Transform, FontFormats, CodecValue>;
/** Three and PixiJS 3D, until they have device parts. */
export function defineGlyphConfig<
  Root extends GlyphRoot,
  Bindings extends GlyphBindingSet,
  RendererResult,
  FontFormats extends object,
  Boundary,
  CodecValue extends Codec,
>(
  config: LegacyGlyphConfig<Root, Bindings, RendererResult, FontFormats, Boundary, CodecValue>,
): LegacyGlyphConfig<Root, Bindings, RendererResult, FontFormats, Boundary, CodecValue>;
export function defineGlyphConfig<Config>(config: Config): Config {
  return config;
}

/** Creates an idempotent, exactly-once resource lease. */
export function resourceLease<Value extends object>(value: Value, release: () => void): ResourceLease<Value> {
  if ((typeof value !== 'object' && typeof value !== 'function') || value === null) {
    throw new TypeError('Glyph resource lease value must be an object');
  }
  if (typeof release !== 'function') throw new TypeError('Glyph resource lease release must be a function');
  let disposed = false;
  return Object.freeze({
    value,
    get disposed(): boolean {
      return disposed;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      release();
    },
  });
}
