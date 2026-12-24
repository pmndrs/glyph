import { textShaperAbi } from '../generated/text-shaper-abi.js';
import { GlyphEngineStatusError, setGlyphEngineStatusErrorDetails, type GlyphEngineFault } from '../engine-error.js';
import type { Font } from '../font.js';
import type { GlyphOutlineStore, GlyphOutlineView } from '../glyph-outline.js';
import type { FontHandle } from '../identity.js';
import { immutableFontResources, immutableFontStackFonts, type FontStack } from '../loaded-font.js';
import type { BakedLayoutFeatureGaps } from './baked-layout-features.js';
import { registeredFontLayoutFeatures } from './registered-font.js';
import type { RasterFormatMetadata } from '../config/raster-format.js';
import {
  settleRuntimeShaperTrap,
  onRuntimeShaperRestart,
  runtimeShaperEngineExports,
  type RuntimeShaper,
} from '../shaper.js';
import { compileRasterFont, type CompiledRasterFont } from '../config/raster.js';
import type { PortableResource } from '../config/resources.js';
import {
  createRenderPlanner,
  restartRenderPlanner,
  type RenderPlanner,
  type RenderPlannerOptions,
} from './render-planner.js';
import { compileCodec, type CodecDescriptor, type CodecIdFactory } from '../config/codec.js';
import { CodecIdScope } from './render-id.js';
import { resolveRasterCodecInternal } from './raster-codec-registry.js';
import {
  clearPlannerFrameScratch,
  createPlannerFrameScratch,
  preparePlannerFrameUpdate,
  type PlannerFrameUpdate,
  writePreparedPlannerFrameUpdate,
} from './frame-wire.js';
import {
  assertGlyphId,
  createHandleIdFactory,
  GlyphIdScope,
  type CodecHandle,
  type FontBindingHandle,
  type FontStackHandle,
  type HandleIdFactory,
  type ParagraphId,
  type PlannerHandle,
  type StyleId,
} from './glyph-id.js';

const MAX_U32 = 0xffff_ffff;

/** @internal Raw wire transport construction used only by the render-planner implementation. */
interface PlanTransportOptions {
  readonly handle: PlannerHandle;
  readonly requestCapacity: number;
  readonly resultCapacity: number;
  readonly textCapacity?: number;
}

/** Names one renderer integration handle state. */
export interface GlyphHandleStateOptions {
  /** Stable diagnostic namespace; never a wire ID or lookup key. */
  readonly integration: string;
}

/** A counted handle-local render-codec installation. */
export interface CodecRegistration {
  readonly [codecRegistrationBrand]: true;
  readonly disposed: boolean;
  dispose(): void;
}

/** Builds one codec descriptor using the handle's collision-checked wire identities. */
export type CodecFactory = (ids: CodecIdFactory) => CodecDescriptor;

/** A counted handle-local binding of one immutable font. */
export interface HandleFontBinding<Format extends RasterFormatMetadata = RasterFormatMetadata> {
  readonly kind: 'font-binding';
  readonly raster: Format;
  readonly disposed: boolean;
  dispose(): void;
}

/** A counted handle-local ordered font-stack binding. */
export interface HandleFontStackBinding {
  readonly [handleFontStackBindingBrand]: true;
  readonly disposed: boolean;
  dispose(): void;
}

/** A handle-local renderer material identity. */
export interface HandleMaterialBinding {
  readonly [handleMaterialBindingBrand]: true;
  readonly disposed: boolean;
  dispose(): void;
}

/** A handle-local renderer resource identity. */
export interface HandleResourceBinding {
  readonly [handleResourceBindingBrand]: true;
  readonly disposed: boolean;
  dispose(): void;
}

/** A handle-local renderer transform identity. */
export interface HandleTransformBinding {
  readonly [handleTransformBindingBrand]: true;
  readonly disposed: boolean;
  dispose(): void;
}

declare const codecRegistrationBrand: unique symbol;
declare const handleFontStackBindingBrand: unique symbol;
declare const handleMaterialBindingBrand: unique symbol;
declare const handleResourceBindingBrand: unique symbol;
declare const handleTransformBindingBrand: unique symbol;

/** @internal Runtime-owned shaping registration supplied only by GlyphEngine. */
export interface HandleEngineFontBinding<Format extends RasterFormatMetadata = RasterFormatMetadata> {
  readonly raster: Format;
  readonly handle: FontHandle;
  readonly identity: object;
  readonly disposed: boolean;
  dispose(): void;
}

/** @internal Engine callback installed when it constructs handle state. */
export type HandleEngineFontBinder = <Format extends RasterFormatMetadata>(
  font: Font<Format>,
) => HandleEngineFontBinding<Format>;

/** One borrowed render-plan publication. Its Wasm bytes expire on the transport's next call. */
export interface PlanPublication {
  readonly bytes: Uint8Array;
  readonly memoryBuffer: ArrayBuffer;
  readonly memoryGrew: boolean;
  readonly engineRevision: number;
  readonly revision: number;
  readonly requiredBaseRevision: number;
  readonly publicationGeneration: number;
  readonly flags: number;
  readonly codecHandle: CodecHandle | 0;
  readonly capabilitySet: number;
  readonly semanticViewCount: number;
  readonly primitiveCount: number;
  readonly patchCount: number;
  readonly drawCount: number;
}

/** @internal Fixed-size lease for demand reads from one retained positioned paragraph. */
export interface BorrowedLayoutPublication {
  readonly rootId: PlannerHandle;
  readonly paragraphId: ParagraphId;
  readonly generation: number;
  readonly glyphCount: number;
}

/** Paragraph/style a rejected frame names, from the result header — both are request-authored ids; zero means the status names none (engine-internal, capacity, or planner-level fault). */
const NO_FAULT: GlyphEngineFault = Object.freeze({ paragraphId: 0, styleId: 0 });

interface EngineRegistrationOwners {
  readonly codecs: Map<number, GlyphHandleState>;
  readonly fontBindings: Map<number, GlyphHandleState>;
  readonly fontStacks: Map<number, GlyphHandleState>;
  readonly planners: Map<number, GlyphHandleState>;
}

const registrationOwners = new WeakMap<object, EngineRegistrationOwners>();

function ownersFor(exports: object): EngineRegistrationOwners {
  let owners = registrationOwners.get(exports);
  if (owners === undefined) {
    owners = {
      codecs: new Map(),
      fontBindings: new Map(),
      fontStacks: new Map(),
      planners: new Map(),
    };
    registrationOwners.set(exports, owners);
  }
  return owners;
}

function engineStatusError(
  operation: string,
  status: number,
  requiredRequestCapacity = 0,
  requiredResultCapacity = 0,
  fault: GlyphEngineFault = NO_FAULT,
): GlyphEngineStatusError {
  const error = new GlyphEngineStatusError(operation, status);
  error.message +=
    (fault.paragraphId === 0 ? '' : ` (paragraph ${fault.paragraphId}`) +
    (fault.paragraphId === 0 ? '' : fault.styleId === 0 ? ')' : `, style ${fault.styleId})`) +
    (requiredRequestCapacity === 0 ? '' : ` (the request needs ${requiredRequestCapacity} bytes)`) +
    (requiredResultCapacity === 0
      ? ''
      : ` (the result needs ${requiredResultCapacity} bytes; commands.limits.maxOutputBytes sets the most)`);
  setGlyphEngineStatusErrorDetails(error, { requiredRequestCapacity, requiredResultCapacity, fault });
  return error;
}

function headerFault(header: DataView): GlyphEngineFault {
  const layout = textShaperAbi.layouts.engineResult;
  const paragraphId = header.getUint32(layout.faultParagraphId, true);
  const styleId = header.getUint32(layout.faultStyleId, true);
  return paragraphId === 0 && styleId === 0
    ? NO_FAULT
    : Object.freeze({ paragraphId: paragraphId as ParagraphId | 0, styleId: styleId as StyleId | 0 });
}

interface InstalledCodecRegistration {
  readonly handle: CodecHandle;
  readonly descriptor: CodecDescriptor;
  readonly techniqueIds: ReadonlySet<number>;
  leases: number;
  disposed: boolean;
}

interface RetainedHandleFontBinding {
  readonly identity: object;
  readonly raster: RasterFormatMetadata;
  readonly handle: FontBindingHandle;
  readonly engineBinding: HandleEngineFontBinding;
  readonly payloads: ReadonlyMap<number, RetainedPortablePayload>;
  leases: number;
  disposed: boolean;
}

interface RetainedPortablePayload {
  readonly referenceId: number;
  readonly techniqueId: string;
  readonly resourceName: string;
  readonly payload: PortableResource;
  group: readonly RetainedPortablePayload[] | undefined;
  owners: number;
  leases: number;
}

interface RetainedHandleFontStackBinding {
  readonly identity: object;
  readonly handle: FontStackHandle;
  readonly bindings: readonly HandleFontBindingImpl[];
  /** The fonts in the stack that dropped layout features at bake time. */
  readonly layoutFeatureGaps: readonly BakedLayoutFeatureGaps[];
  leases: number;
  disposed: boolean;
}

interface RetainedOpaqueBinding {
  readonly kind: 'material' | 'resource' | 'transform';
  readonly handle: number;
  binding: HandleMaterialBinding | HandleResourceBinding | HandleTransformBinding | undefined;
  leases: number;
  disposed: boolean;
}

/** Counted lease over one handle-local renderer binding. */
export interface HandleBindingLease<
  Binding extends HandleMaterialBinding | HandleResourceBinding | HandleTransformBinding =
    | HandleMaterialBinding
    | HandleResourceBinding
    | HandleTransformBinding,
> {
  readonly handle: number;
  readonly binding: Binding;
  dispose(): void;
}

const handleCodecs = new WeakMap<
  object,
  Readonly<{ handleState: GlyphHandleState; state: InstalledCodecRegistration }>
>();
const handleFontStacks = new WeakMap<
  object,
  Readonly<{ handleState: GlyphHandleState; state: RetainedHandleFontStackBinding }>
>();
const handleOpaqueBindings = new WeakMap<
  object,
  Readonly<{ handleState: GlyphHandleState; state: RetainedOpaqueBinding }>
>();

/** Owns one renderer integration's Codecs, bindings, root planners, and transports. */
export class GlyphHandleState {
  readonly integration: string;
  readonly #identityNamespace: string;
  readonly #shaper: RuntimeShaper;
  readonly #wireIdentities = new CodecIdScope();
  readonly #ids = new GlyphIdScope();
  readonly #exports;
  readonly #owners: EngineRegistrationOwners;
  readonly #planners = new Set<RenderPlanner>();
  readonly #transports = new Set<PlanTransport>();
  readonly #codecs = new Set<CodecHandle>();
  readonly #fontStacks = new Map<FontStackHandle, readonly FontBindingHandle[]>();
  readonly #fontBindings = new Set<FontBindingHandle>();
  /** What each font binding and codec was registered with, kept so a restarted engine can be told again. */
  readonly #fontBindingBytes = new Map<
    FontBindingHandle,
    { readonly shapingFontHandle: FontHandle; readonly bytes: Uint8Array }
  >();
  readonly #codecBytes = new Map<CodecHandle, Uint8Array>();
  readonly #stopObservingRestart: () => void;
  readonly #layoutPhaseActive: (() => boolean) | undefined;
  readonly #installedCodecs = new Set<InstalledCodecRegistration>();
  readonly #retainedFontBindings = new WeakMap<object, RetainedHandleFontBinding>();
  readonly #liveRetainedFontBindings = new Set<RetainedHandleFontBinding>();
  readonly #retainedFontStacks = new WeakMap<object, RetainedHandleFontStackBinding>();
  readonly #liveRetainedFontStacks = new Set<RetainedHandleFontStackBinding>();
  readonly #portablePayloads = new Map<number, RetainedPortablePayload>();
  readonly #opaqueBindings = new Set<RetainedOpaqueBinding>();
  readonly #opaqueBindingsByKind = {
    material: new Map<number, RetainedOpaqueBinding>(),
    resource: new Map<number, RetainedOpaqueBinding>(),
    transform: new Map<number, RetainedOpaqueBinding>(),
  };
  readonly #onDispose: (() => void) | undefined;
  readonly #bindEngineFont: HandleEngineFontBinder | undefined;
  readonly #assertEngineAvailable: (() => void) | undefined;
  readonly #enterEngineBorrow: (() => () => void) | undefined;
  readonly #assertEngineLifecycleMutationAllowed: (() => void) | undefined;
  #nextCodecOrdinal = 1;
  #nextFontBindingOrdinal = 1;
  #nextFontStackOrdinal = 1;
  #nextMaterialOrdinal = 1;
  #nextResourceOrdinal = 1;
  #nextTransformOrdinal = 1;
  readonly #freeTransformOrdinals: number[] = [];
  #nextPlannerOrdinal = 1;
  #disposed = false;

  /** @internal Handle states are owned and normally created by GlyphEngine. */
  constructor(
    shaper: RuntimeShaper,
    options: GlyphHandleStateOptions = { integration: 'internal' },
    onDispose?: () => void,
    bindEngineFont?: HandleEngineFontBinder,
    assertEngineAvailable?: () => void,
    enterEngineBorrow?: () => () => void,
    identityNamespace?: string,
    assertEngineLifecycleMutationAllowed?: () => void,
    layoutPhaseActive?: () => boolean,
  ) {
    if (typeof options !== 'object' || options === null || Array.isArray(options)) {
      throw new TypeError('Glyph handle state options must be an object');
    }
    if (typeof options.integration !== 'string' || options.integration.length === 0) {
      throw new TypeError('Glyph handle state integration must be a nonempty string');
    }
    this.integration = options.integration;
    this.#identityNamespace = identityNamespace ?? options.integration;
    this.#shaper = shaper;
    this.#exports = runtimeShaperEngineExports(shaper);
    this.#owners = ownersFor(this.#exports);
    this.#onDispose = onDispose;
    this.#bindEngineFont = bindEngineFont;
    this.#assertEngineAvailable = assertEngineAvailable;
    this.#enterEngineBorrow = enterEngineBorrow;
    this.#assertEngineLifecycleMutationAllowed = assertEngineLifecycleMutationAllowed;
    this.#layoutPhaseActive = layoutPhaseActive;
    this.#stopObservingRestart = onRuntimeShaperRestart(shaper, () => this.#restateAfterEngineRestart());
  }

  /**
   * Restates everything this handle state registered, on the fresh engine instance that replaced a trapped one:
   * font bindings, then the stacks naming them, then codecs, then each root. Planners then treat every text as
   * unseen, so the next read or frame restates it from its current desired value.
   */
  #restateAfterEngineRestart(): void {
    if (this.#disposed) return;
    for (const [handle, { shapingFontHandle, bytes }] of this.#fontBindingBytes) {
      this.#withBytes(bytes, (pointer, length) =>
        requireStatus(
          this.#exports.registerFontBinding(handle, shapingFontHandle, pointer, length),
          'restate font binding',
        ),
      );
    }
    for (const [handle, fontHandles] of this.#fontStacks) {
      const bytes = new Uint8Array(fontHandles.length * 4);
      const view = new DataView(bytes.buffer);
      for (const [index, fontHandle] of fontHandles.entries()) view.setUint32(index * 4, fontHandle, true);
      this.#withBytes(bytes, (pointer) =>
        requireStatus(this.#exports.registerFontStack(handle, pointer, fontHandles.length), 'restate font stack'),
      );
    }
    for (const [handle, bytes] of this.#codecBytes) {
      this.#withBytes(bytes, (pointer, length) =>
        requireStatus(this.#exports.registerCodec(handle, pointer, length), 'restate render codec'),
      );
    }
    for (const transport of this.#transports) transport.restateRoot();
    for (const planner of this.#planners) restartRenderPlanner(planner);
  }

  /** @internal Fills `target` with views over the outline its font decoded when it loaded. */
  _glyphOutline(fontHandle: number, glyphId: number, target?: GlyphOutlineView): GlyphOutlineView {
    if (this.#disposed) throw new Error('Glyph handle state is disposed');
    return this.#shaper.glyphOutline(fontHandle, glyphId, target);
  }

  /** @internal The outlines the font behind `fontHandle` decoded when it loaded, if it was baked with them. */
  _glyphOutlineStore(fontHandle: number): GlyphOutlineStore | undefined {
    if (this.#disposed) throw new Error('Glyph handle state is disposed');
    return this.#shaper.glyphOutlineStore(fontHandle);
  }

  /** @internal Derive one branded ID retained until its registration or this handle is disposed. */
  readonly id: HandleIdFactory = createHandleIdFactory(this.#ids, () => this.#assertActive());

  /** Installs one renderer codec for this handle and returns its counted lease. */
  installCodec(factory: CodecFactory): CodecRegistration {
    this.#assertActive();
    if (typeof factory !== 'function') throw new TypeError('text engine codec must be a factory');
    const snapshot = snapshotCodecDescriptor(factory(this.#wireIdentities));
    const bytes = compileCodec(snapshot);
    const ordinal = this.#nextCodecOrdinal;
    const handle = this.id('codec', `${this.#identityNamespace}/codec/${ordinal}`);
    this.registerCodec(handle, bytes);
    this.#nextCodecOrdinal = ordinal + 1;
    const state: InstalledCodecRegistration = {
      handle,
      descriptor: snapshot,
      techniqueIds: new Set(snapshot.programs.map((program) => program.techniqueId)),
      leases: 1,
      disposed: false,
    };
    this.#installedCodecs.add(state);
    const codec = new CodecRegistrationImpl(this, state) as CodecRegistration;
    handleCodecs.set(codec, { handleState: this, state });
    return codec;
  }

  /** Binds one immutable font's shaping and portable raster resources to this handle. */
  bindFont<Format extends RasterFormatMetadata>(font: Font<Format>): HandleFontBinding<Format> {
    return this.#bindFont(font);
  }

  #bindFont<Format extends RasterFormatMetadata>(font: Font<Format>): HandleFontBindingImpl<Format> {
    this.#assertActive();
    if (this.#bindEngineFont === undefined) {
      throw new Error('Glyph handle state was not created by a glyph engine');
    }
    const engineBinding = this.#bindEngineFont(font);
    try {
      const techniqueId = this.#wireIdentities.technique(font.raster);
      if (![...this.#installedCodecs].some((codec) => !codec.disposed && codec.techniqueIds.has(techniqueId))) {
        throw new TypeError(`Glyph handle state has no installed codec for "${font.raster.id}"`);
      }
      const existing = this.#retainedFontBindings.get(engineBinding.identity);
      if (existing !== undefined && !existing.disposed) {
        engineBinding.dispose();
        existing.leases += 1;
        return new HandleFontBindingImpl(this, existing, font.raster);
      }
      const compiled = compileRasterFont(font, this.#wireIdentities);
      if (compiled === undefined) {
        throw new TypeError(`no portable raster codec is registered for "${font.raster.id}"`);
      }
      const ordinal = this.#nextFontBindingOrdinal;
      const handle = this.id('font-binding', `${this.#identityNamespace}/font/${ordinal}`);
      const payloads = this.#retainPortablePayloads(font.raster, compiled);
      try {
        this.registerFontBinding(handle, engineBinding.handle, compiled.binding);
      } catch (error) {
        this.#releasePortablePayloadOwners(payloads);
        throw error;
      }
      this.#nextFontBindingOrdinal = ordinal + 1;
      const state: RetainedHandleFontBinding = {
        identity: engineBinding.identity,
        raster: font.raster,
        handle,
        engineBinding,
        payloads,
        leases: 1,
        disposed: false,
      };
      this.#retainedFontBindings.set(engineBinding.identity, state);
      this.#liveRetainedFontBindings.add(state);
      return new HandleFontBindingImpl(this, state, font.raster);
    } catch (error) {
      engineBinding.dispose();
      throw error;
    }
  }

  /** Binds an ordered immutable font stack to this handle. */
  bindFontStack<Format extends RasterFormatMetadata>(stack: FontStack<Format, Font<Format>>): HandleFontStackBinding {
    this.#assertActive();
    const fonts = immutableFontStackFonts(stack);
    for (const font of fonts) {
      const techniqueId = this.#wireIdentities.technique(font.raster);
      if (![...this.#installedCodecs].some((codec) => !codec.disposed && codec.techniqueIds.has(techniqueId))) {
        throw new TypeError(`Glyph handle state has no installed codec for "${font.raster.id}"`);
      }
    }
    const existing = this.#retainedFontStacks.get(stack);
    if (existing !== undefined && !existing.disposed) {
      existing.leases += 1;
      const binding = new HandleFontStackBindingImpl(this, existing) as HandleFontStackBinding;
      handleFontStacks.set(binding, { handleState: this, state: existing });
      return binding;
    }
    const bindings: HandleFontBindingImpl[] = [];
    try {
      for (const font of fonts) {
        bindings.push(this.#bindFont(font));
      }
      const ordinal = this.#nextFontStackOrdinal;
      const handle = this.id('font-stack', `${this.#identityNamespace}/font-stack/${ordinal}`);
      this.registerFontStack(
        handle,
        bindings.map((binding) => binding._state().handle),
      );
      this.#nextFontStackOrdinal = ordinal + 1;
      const state: RetainedHandleFontStackBinding = {
        identity: stack,
        handle,
        bindings: Object.freeze(bindings),
        layoutFeatureGaps: Object.freeze(
          fonts.flatMap((font) => registeredFontLayoutFeatures(immutableFontResources(font).font) ?? []),
        ),
        leases: 1,
        disposed: false,
      };
      this.#retainedFontStacks.set(stack, state);
      this.#liveRetainedFontStacks.add(state);
      const binding = new HandleFontStackBindingImpl(this, state) as HandleFontStackBinding;
      handleFontStacks.set(binding, { handleState: this, state });
      return binding;
    } catch (error) {
      for (const binding of bindings.reverse()) binding.dispose();
      throw error;
    }
  }

  /** @internal */
  _disposeInstalledCodec(state: InstalledCodecRegistration): void {
    if (state.disposed) return;
    if (state.leases <= 0) throw new Error('codec lease underflow');
    state.leases -= 1;
    if (state.leases === 0) this.#disposeInstalledCodec(state);
  }

  /** @internal */
  _retainInstalledCodec(
    codec: CodecRegistration,
  ): Readonly<{ handle: CodecHandle; descriptor: CodecDescriptor; dispose(): void }> {
    this.#assertActive();
    const entry = handleCodecs.get(codec as object);
    if (entry === undefined || entry.handleState !== this || entry.state.disposed || codec.disposed) {
      throw new TypeError('codec must be a live codec installed by this Glyph handle state');
    }
    entry.state.leases += 1;
    let disposed = false;
    return Object.freeze({
      handle: entry.state.handle,
      descriptor: entry.state.descriptor,
      dispose: () => {
        if (disposed) return;
        disposed = true;
        this._disposeInstalledCodec(entry.state);
      },
    });
  }

  /** @internal */
  _retainFontStackBinding(binding: HandleFontStackBinding): Readonly<{
    handle: FontStackHandle;
    binding: HandleFontStackBinding;
    formats: readonly RasterFormatMetadata[];
    layoutFeatureGaps: readonly BakedLayoutFeatureGaps[];
    dispose(): void;
  }> {
    this.#assertActive();
    const entry = handleFontStacks.get(binding as object);
    if (entry === undefined || entry.handleState !== this || entry.state.disposed || binding.disposed) {
      throw new TypeError('font stack binding must be live and owned by this Glyph handle state');
    }
    entry.state.leases += 1;
    const retained = new HandleFontStackBindingImpl(this, entry.state) as HandleFontStackBinding;
    handleFontStacks.set(retained, { handleState: this, state: entry.state });
    return Object.freeze({
      handle: entry.state.handle,
      binding: retained,
      formats: Object.freeze(entry.state.bindings.map((fontBinding) => fontBinding.raster)),
      layoutFeatureGaps: entry.state.layoutFeatureGaps,
      dispose: () => retained.dispose(),
    });
  }

  /** Allocates a handle-local identity for renderer-owned material state. */
  createMaterialBinding(): HandleMaterialBinding {
    return this.#createOpaqueBinding('material') as HandleMaterialBinding;
  }

  /** Allocates a handle-local identity for renderer-owned resource state. */
  createResourceBinding(): HandleResourceBinding {
    return this.#createOpaqueBinding('resource') as HandleResourceBinding;
  }

  /** Allocates a handle-local identity for renderer-owned transform state. */
  createTransformBinding(): HandleTransformBinding {
    return this.#createOpaqueBinding('transform') as HandleTransformBinding;
  }

  /** @internal */
  _retainOpaqueBinding(binding: HandleMaterialBinding, kind: 'material'): HandleBindingLease<HandleMaterialBinding>;
  _retainOpaqueBinding(binding: HandleResourceBinding, kind: 'resource'): HandleBindingLease<HandleResourceBinding>;
  _retainOpaqueBinding(binding: HandleTransformBinding, kind: 'transform'): HandleBindingLease<HandleTransformBinding>;
  _retainOpaqueBinding(
    binding: HandleMaterialBinding | HandleResourceBinding | HandleTransformBinding,
    kind: RetainedOpaqueBinding['kind'],
  ): HandleBindingLease<HandleMaterialBinding | HandleResourceBinding | HandleTransformBinding> {
    this.#assertActive();
    const entry = handleOpaqueBindings.get(binding as object);
    if (
      entry === undefined ||
      entry.handleState !== this ||
      entry.state.kind !== kind ||
      entry.state.disposed ||
      binding.disposed
    ) {
      throw new TypeError(`${kind} binding must be live and owned by this Glyph handle state`);
    }
    entry.state.leases += 1;
    const retained = new HandleOpaqueBindingImpl(this, entry.state) as HandleMaterialBinding &
      HandleResourceBinding &
      HandleTransformBinding;
    handleOpaqueBindings.set(retained, { handleState: this, state: entry.state });
    return Object.freeze({
      handle: entry.state.handle,
      binding: retained,
      dispose: () => retained.dispose(),
    });
  }

  /** @internal */
  _acquirePortablePayload(referenceId: number): Readonly<{
    techniqueId: string;
    resourceName: string;
    payload: PortableResource;
    resources: readonly Readonly<{
      referenceId: number;
      resourceName: string;
      payload: PortableResource;
    }>[];
    dispose(): void;
  }> {
    if (this.#disposed) throw new Error('Glyph handle state is disposed');
    uint32Handle(referenceId, 'portable payload reference');
    const resolved = this.#portablePayloads.get(referenceId);
    if (resolved === undefined || resolved.owners === 0 || resolved.group === undefined) {
      throw new Error(`text render plan references unknown portable payload ${referenceId}`);
    }
    const resources = resolved.group;
    for (const resource of resources) resource.leases += 1;
    let disposed = false;
    return Object.freeze({
      techniqueId: resolved.techniqueId,
      resourceName: resolved.resourceName,
      payload: resolved.payload,
      resources: Object.freeze(
        resources.map((resource) =>
          Object.freeze({
            referenceId: resource.referenceId,
            resourceName: resource.resourceName,
            payload: resource.payload,
          }),
        ),
      ),
      dispose: () => {
        if (disposed) return;
        disposed = true;
        for (const resource of resources) this.#releasePortablePayloadLease(resource);
      },
    });
  }

  /** @internal */
  _resolveOpaqueBinding(kind: 'material', handle: number): HandleMaterialBinding;
  _resolveOpaqueBinding(kind: 'resource', handle: number): HandleResourceBinding;
  _resolveOpaqueBinding(kind: 'transform', handle: number): HandleTransformBinding;
  _resolveOpaqueBinding(
    kind: RetainedOpaqueBinding['kind'],
    handle: number,
  ): HandleMaterialBinding | HandleResourceBinding | HandleTransformBinding {
    if (this.#disposed) throw new Error('Glyph handle state is disposed');
    const state = this.#opaqueBindingsByKind[kind].get(handle);
    if (state !== undefined && !state.disposed && state.binding !== undefined) return state.binding;
    throw new Error(`text render plan references unknown ${kind} binding ${handle}`);
  }

  /** @internal */
  _disposeRetainedFontBinding(state: RetainedHandleFontBinding): void {
    if (state.disposed) return;
    if (state.leases <= 0) throw new Error('handle font binding lease underflow');
    if (state.leases > 1) {
      state.leases -= 1;
      return;
    }
    this.#disposeRetainedFontBinding(state);
  }

  /** @internal */
  _disposeRetainedFontStack(state: RetainedHandleFontStackBinding): void {
    if (state.disposed) return;
    if (state.leases <= 0) throw new Error('handle font stack lease underflow');
    if (state.leases > 1) {
      state.leases -= 1;
      return;
    }
    this.#disposeRetainedFontStack(state);
  }

  /** @internal */
  registerFontBinding(bindingHandle: FontBindingHandle, shapingFontHandle: FontHandle, bytes: Uint8Array): void {
    this.#assertActive();
    bindingHandle = assertGlyphId(bindingHandle, 'font-binding', 'font binding handle');
    uint32Handle(shapingFontHandle, 'shaping font handle');
    const adopted = this.#ids.retain(bindingHandle, 'font-binding', 'font binding handle');
    let claimed = false;
    try {
      claimed = this.#claim(this.#owners.fontBindings, bindingHandle, 'font binding');
      this.#withBytes(bytes, (pointer, length) =>
        requireStatus(
          this.#exports.registerFontBinding(bindingHandle, shapingFontHandle, pointer, length),
          'register font binding',
        ),
      );
      this.#fontBindings.add(bindingHandle);
      this.#fontBindingBytes.set(bindingHandle, { shapingFontHandle, bytes });
    } catch (error) {
      this.#rollbackClaim(this.#owners.fontBindings, bindingHandle, claimed);
      if (adopted) this.#ids.release(bindingHandle, 'font-binding');
      throw error;
    }
  }

  /** @internal */
  disposeFontBinding(bindingHandle: FontBindingHandle): void {
    this.#assertActive();
    assertGlyphId(bindingHandle, 'font-binding', 'font binding handle');
    if (!this.#fontBindings.has(bindingHandle)) {
      throw new Error(`font binding ${bindingHandle} is not owned by this Glyph handle state`);
    }
    for (const [stackHandle, fontHandles] of this.#fontStacks) {
      if (fontHandles.includes(bindingHandle)) {
        throw new Error(`font binding ${bindingHandle} is still used by font stack ${stackHandle}`);
      }
    }
    requireStatus(this.#exports.disposeFontBinding(bindingHandle), 'dispose font binding');
    this.#fontBindings.delete(bindingHandle);
    this.#fontBindingBytes.delete(bindingHandle);
    this.#releaseClaim(this.#owners.fontBindings, bindingHandle);
    this.#ids.release(bindingHandle, 'font-binding');
  }

  /** @internal */
  registerFontStack(handle: FontStackHandle, fontHandles: readonly FontBindingHandle[]): void {
    this.#assertActive();
    handle = assertGlyphId(handle, 'font-stack', 'font stack handle');
    if (fontHandles.length === 0) throw new RangeError('font stack must contain at least one font');
    const bytes = new Uint8Array(checkedProduct(fontHandles.length, 4, 'font stack bytes'));
    const view = new DataView(bytes.buffer);
    for (const [index, fontHandle] of fontHandles.entries()) {
      const checkedHandle = assertGlyphId(fontHandle, 'font-binding', 'font binding handle');
      if (!this.#fontBindings.has(checkedHandle)) {
        throw new Error(`font binding ${checkedHandle} is not owned by this Glyph handle state`);
      }
      view.setUint32(index * 4, checkedHandle, true);
    }
    const adopted = this.#ids.retain(handle, 'font-stack', 'font stack handle');
    let claimed = false;
    try {
      claimed = this.#claim(this.#owners.fontStacks, handle, 'font stack');
      this.#withBytes(bytes, (pointer) =>
        requireStatus(this.#exports.registerFontStack(handle, pointer, fontHandles.length), 'register font stack'),
      );
      this.#fontStacks.set(handle, Object.freeze([...fontHandles]));
    } catch (error) {
      this.#rollbackClaim(this.#owners.fontStacks, handle, claimed);
      if (adopted) this.#ids.release(handle, 'font-stack');
      throw error;
    }
  }

  /** @internal */
  disposeFontStack(handle: FontStackHandle): void {
    this.#assertActive();
    assertGlyphId(handle, 'font-stack', 'font stack handle');
    if (!this.#fontStacks.has(handle)) throw new Error(`font stack ${handle} is not owned by this Glyph handle state`);
    requireStatus(this.#exports.disposeFontStack(handle), 'dispose font stack');
    this.#fontStacks.delete(handle);
    this.#releaseClaim(this.#owners.fontStacks, handle);
    this.#ids.release(handle, 'font-stack');
  }

  /** @internal */
  registerCodec(handle: CodecHandle, bytes: Uint8Array): void {
    this.#assertActive();
    handle = assertGlyphId(handle, 'codec', 'codec handle');
    const adopted = this.#ids.retain(handle, 'codec', 'codec handle');
    let claimed = false;
    try {
      claimed = this.#claim(this.#owners.codecs, handle, 'render codec');
      this.#withBytes(bytes, (pointer, length) =>
        requireStatus(this.#exports.registerCodec(handle, pointer, length), 'register render codec'),
      );
      this.#codecs.add(handle);
      this.#codecBytes.set(handle, bytes);
    } catch (error) {
      this.#rollbackClaim(this.#owners.codecs, handle, claimed);
      if (adopted) this.#ids.release(handle, 'codec');
      throw error;
    }
  }

  /** @internal */
  disposeCodec(handle: CodecHandle): void {
    this.#assertActive();
    handle = assertGlyphId(handle, 'codec', 'codec handle');
    if (!this.#codecs.has(handle)) throw new Error(`render codec ${handle} is not owned by this Glyph handle state`);
    requireStatus(this.#exports.disposeCodec(handle), 'dispose render codec');
    this.#codecs.delete(handle);
    this.#codecBytes.delete(handle);
    this.#releaseClaim(this.#owners.codecs, handle);
    this.#ids.release(handle, 'codec');
  }

  /** Creates a render planner for a synchronous borrowed target. */
  createRootPlanner(options: RenderPlannerOptions): RenderPlanner {
    const planner = createRenderPlanner(this, options);
    this.#planners.add(planner);
    return planner;
  }

  /** @internal */
  _detachPlanner(planner: RenderPlanner): void {
    this.#planners.delete(planner);
  }

  /** @internal */
  _createPlanTransport(options: PlanTransportOptions): PlanTransport {
    this.#assertActive();
    const handle = assertGlyphId(options.handle, 'planner', 'planner handle');
    const requestCapacity = uint32(options.requestCapacity, 'request capacity');
    const resultCapacity = uint32(options.resultCapacity, 'result capacity');
    const textCapacity = uint32(options.textCapacity ?? 0, 'text capacity');
    const adopted = this.#ids.retain(handle, 'planner', 'planner handle');
    let claimed = false;
    try {
      claimed = this.#claim(this.#owners.planners, handle, 'render planner');
      requireStatus(
        this.#exports.createRoot(handle, requestCapacity, resultCapacity, textCapacity),
        'create render planner',
      );
      const transport = new PlanTransport(
        this.#exports,
        handle,
        requestCapacity,
        resultCapacity,
        textCapacity,
        () => this.#assertEngineAvailable?.(),
        () => {
          this.#transports.delete(transport);
          this.#releaseClaim(this.#owners.planners, handle);
          this.#ids.release(handle, 'planner');
        },
      );
      this.#transports.add(transport);
      return transport;
    } catch (error) {
      this.#rollbackClaim(this.#owners.planners, handle, claimed);
      if (adopted) this.#ids.release(handle, 'planner');
      throw error;
    }
  }

  /** @internal What a preparation trapped on was refused, or prepared after the restart. */
  _trapSettled(): void {
    settleRuntimeShaperTrap(this.#shaper);
  }

  /** @internal Whether the engine is running layout callbacks, during which layout inputs are read-only. */
  _layoutPhaseActive(): boolean {
    return this.#layoutPhaseActive?.() === true;
  }

  /** @internal */
  _allocatePlannerHandle(): PlannerHandle {
    this.#assertActive();
    const ordinal = this.#nextPlannerOrdinal;
    if (!Number.isSafeInteger(ordinal) || ordinal <= 0 || ordinal > MAX_U32) {
      throw new RangeError('planner handles are exhausted');
    }
    this.#nextPlannerOrdinal = ordinal + 1;
    return this.id('planner', `${this.#identityNamespace}/planner/${ordinal}`);
  }

  /** @internal */
  _enterBorrowedPlan(): () => void {
    this.#assertActive();
    return this.#enterEngineBorrow?.() ?? (() => {});
  }

  /** @internal */
  _assertEngineMutationAllowed(): void {
    this.#assertActive();
  }

  /** @internal */
  _assertEngineLifecycleMutationAllowed(): void {
    this._assertEngineMutationAllowed();
    this.#assertEngineLifecycleMutationAllowed?.();
  }

  /** Disposes this handle and every codec, binding, planner, and transport it owns. */
  dispose(): void {
    if (this.#disposed) return;
    this._assertEngineLifecycleMutationAllowed();
    this.#stopObservingRestart();
    for (const planner of this.#planners) planner.assertMutationAllowed();
    for (const transport of this.#transports) transport.assertMutationAllowed();
    let failurePresent = false;
    let failure: unknown;
    const attempt = (dispose: () => void): void => {
      try {
        dispose();
      } catch (error) {
        if (!failurePresent) {
          failurePresent = true;
          failure = error;
        }
      }
    };
    for (const planner of [...this.#planners]) attempt(() => planner.dispose());
    for (const transport of [...this.#transports]) attempt(() => transport.dispose());
    for (const binding of [...this.#opaqueBindings]) attempt(() => this.#forceDisposeOpaqueBinding(binding));
    const retainedStackHandles = new Set([...this.#liveRetainedFontStacks].map((stack) => stack.handle));
    for (const stack of [...this.#liveRetainedFontStacks]) attempt(() => this.#disposeRetainedFontStack(stack));
    for (const handle of [...this.#fontStacks.keys()]) {
      if (!retainedStackHandles.has(handle)) attempt(() => this.disposeFontStack(handle));
    }
    const retainedFontHandles = new Set([...this.#liveRetainedFontBindings].map((binding) => binding.handle));
    for (const binding of [...this.#liveRetainedFontBindings]) attempt(() => this.#disposeRetainedFontBinding(binding));
    for (const handle of [...this.#fontBindings]) {
      if (!retainedFontHandles.has(handle)) attempt(() => this.disposeFontBinding(handle));
    }
    const installedCodecHandles = new Set([...this.#installedCodecs].map((codec) => codec.handle));
    for (const codec of [...this.#installedCodecs]) attempt(() => this.#disposeInstalledCodec(codec));
    for (const handle of [...this.#codecs]) {
      if (!installedCodecHandles.has(handle)) attempt(() => this.disposeCodec(handle));
    }
    if (
      this.#transports.size !== 0 ||
      this.#fontStacks.size !== 0 ||
      this.#fontBindings.size !== 0 ||
      this.#codecs.size !== 0 ||
      this.#portablePayloads.size !== 0
    ) {
      if (!failurePresent) {
        failurePresent = true;
        failure = new Error('Glyph handle state disposal left live registrations or payload leases');
      }
    } else {
      try {
        this.#ids.dispose();
      } catch (error) {
        if (!failurePresent) {
          failurePresent = true;
          failure = error;
        }
      } finally {
        this.#disposed = true;
        this.#onDispose?.();
      }
    }
    if (failurePresent) throw failure;
  }

  #disposeRetainedFontBinding(state: RetainedHandleFontBinding): void {
    if (state.disposed) return;
    this.disposeFontBinding(state.handle);
    state.leases = 0;
    state.disposed = true;
    this.#retainedFontBindings.delete(state.identity);
    this.#liveRetainedFontBindings.delete(state);
    this.#releasePortablePayloadOwners(state.payloads);
    state.engineBinding.dispose();
  }

  #retainPortablePayloads(
    raster: RasterFormatMetadata,
    compiled: CompiledRasterFont,
  ): ReadonlyMap<number, RetainedPortablePayload> {
    const resourceNames = new Map<string, string>();
    for (const [name, keys] of compiled.declaredResources) {
      for (const key of keys) resourceNames.set(key, name);
    }
    const payloads = new Map<number, RetainedPortablePayload>();
    try {
      for (const [key, payload] of compiled.resources) {
        const resourceName = resourceNames.get(key);
        if (resourceName === undefined) throw new Error(`compiled font retained an unnamed resource "${key}"`);
        const referenceId = this.#wireIdentities.resource(key);
        let retained = this.#portablePayloads.get(referenceId);
        if (retained === undefined) {
          retained = {
            referenceId,
            techniqueId: raster.id,
            resourceName,
            payload,
            group: undefined,
            owners: 0,
            leases: 0,
          };
          this.#portablePayloads.set(referenceId, retained);
        }
        retained.owners += 1;
        payloads.set(referenceId, retained);
      }
      this.#bindPortablePayloadGroups(raster, compiled, payloads);
      return payloads;
    } catch (error) {
      this.#releasePortablePayloadOwners(payloads);
      throw error;
    }
  }

  #bindPortablePayloadGroups(
    raster: RasterFormatMetadata,
    compiled: CompiledRasterFont,
    payloads: ReadonlyMap<number, RetainedPortablePayload>,
  ): void {
    const codec = resolveRasterCodecInternal(raster.id);
    if (codec === undefined) throw new Error(`portable raster codec "${raster.id}" is no longer registered`);
    const selectedName = codec.schema.render.resource;
    if (selectedName === undefined) throw new Error(`portable raster codec "${raster.id}" has no render resource`);
    const companions: RetainedPortablePayload[] = [];
    for (const [name, keys] of compiled.declaredResources) {
      if (name === selectedName || codec.schema.resources[name]?.cardinality === 'many') continue;
      if (keys.length !== 1) throw new Error(`singleton resource "${name}" does not have exactly one payload`);
      const companion = payloads.get(this.#wireIdentities.resource(keys[0]!));
      if (companion === undefined) throw new Error(`compiled font does not own companion resource "${name}"`);
      companions.push(companion);
    }
    for (const key of compiled.declaredResources.get(selectedName) ?? []) {
      const selected = payloads.get(this.#wireIdentities.resource(key));
      if (selected === undefined) throw new Error(`compiled font does not own selected resource "${key}"`);
      const group = Object.freeze([selected, ...companions]);
      selected.group ??= group;
    }
  }

  #releasePortablePayloadOwners(payloads: ReadonlyMap<number, RetainedPortablePayload>): void {
    for (const payload of payloads.values()) {
      if (payload.owners <= 0) throw new Error('portable payload owner underflow');
      payload.owners -= 1;
      this.#deletePortablePayloadIfUnused(payload);
    }
  }

  #releasePortablePayloadLease(payload: RetainedPortablePayload): void {
    if (payload.leases <= 0) throw new Error('portable payload lease underflow');
    payload.leases -= 1;
    this.#deletePortablePayloadIfUnused(payload);
  }

  #deletePortablePayloadIfUnused(payload: RetainedPortablePayload): void {
    if (payload.owners === 0 && payload.leases === 0 && this.#portablePayloads.get(payload.referenceId) === payload) {
      this.#portablePayloads.delete(payload.referenceId);
    }
  }

  #disposeInstalledCodec(state: InstalledCodecRegistration): void {
    if (state.disposed) return;
    this.disposeCodec(state.handle);
    state.leases = 0;
    state.disposed = true;
    this.#installedCodecs.delete(state);
  }

  #createOpaqueBinding(kind: RetainedOpaqueBinding['kind']): HandleOpaqueBindingImpl {
    this.#assertActive();
    const recycledTransformOrdinal = kind === 'transform' ? this.#freeTransformOrdinals.pop() : undefined;
    const ordinal =
      recycledTransformOrdinal ??
      (kind === 'material'
        ? this.#nextMaterialOrdinal
        : kind === 'resource'
          ? this.#nextResourceOrdinal
          : this.#nextTransformOrdinal);
    const next = recycledTransformOrdinal === undefined ? nextHandleOrdinal(ordinal, `${kind} binding`) : undefined;
    const handle = kind === 'transform' ? ordinal : this.id(kind, `${this.#identityNamespace}/${kind}/${ordinal}`);
    const state: RetainedOpaqueBinding = {
      kind,
      handle,
      binding: undefined,
      leases: 1,
      disposed: false,
    };
    const binding = new HandleOpaqueBindingImpl(this, state);
    state.binding = binding;
    this.#opaqueBindings.add(state);
    this.#opaqueBindingsByKind[kind].set(handle, state);
    handleOpaqueBindings.set(binding, { handleState: this, state });
    if (kind === 'material') this.#nextMaterialOrdinal = next!;
    else if (kind === 'resource') this.#nextResourceOrdinal = next!;
    else if (next !== undefined) this.#nextTransformOrdinal = next;
    return binding;
  }

  #releaseOpaqueBinding(state: RetainedOpaqueBinding): void {
    if (state.disposed) return;
    if (state.leases <= 0) throw new Error(`handle ${state.kind} binding lease underflow`);
    state.leases -= 1;
    if (state.leases !== 0) return;
    state.disposed = true;
    this.#opaqueBindings.delete(state);
    this.#opaqueBindingsByKind[state.kind].delete(state.handle);
    if (state.kind === 'transform') this.#freeTransformOrdinals.push(state.handle);
  }

  #forceDisposeOpaqueBinding(state: RetainedOpaqueBinding): void {
    if (state.disposed) return;
    state.leases = 0;
    state.disposed = true;
    this.#opaqueBindings.delete(state);
    this.#opaqueBindingsByKind[state.kind].delete(state.handle);
  }

  /** @internal */
  _disposeOpaqueBinding(binding: HandleMaterialBinding | HandleResourceBinding | HandleTransformBinding): void {
    const entry = handleOpaqueBindings.get(binding as object);
    if (entry === undefined || entry.handleState !== this)
      throw new TypeError('opaque binding belongs to another handle');
    this.#releaseOpaqueBinding(entry.state);
  }

  #disposeRetainedFontStack(state: RetainedHandleFontStackBinding): void {
    if (state.disposed) return;
    this.disposeFontStack(state.handle);
    state.leases = 0;
    state.disposed = true;
    this.#retainedFontStacks.delete(state.identity);
    this.#liveRetainedFontStacks.delete(state);
    let failure: unknown;
    for (const binding of [...state.bindings].reverse()) {
      try {
        binding.dispose();
      } catch (error) {
        failure ??= error;
      }
    }
    if (failure !== undefined) throw failure;
  }

  #claim(owners: Map<number, GlyphHandleState>, handle: number, label: string): boolean {
    const owner = owners.get(handle);
    if (owner === this) return false;
    if (owner !== undefined) throw new Error(`${label} ${handle} is already owned by another Glyph handle state`);
    owners.set(handle, this);
    return true;
  }

  #rollbackClaim(owners: Map<number, GlyphHandleState>, handle: number, claimed: boolean): void {
    if (claimed && owners.get(handle) === this) owners.delete(handle);
  }

  #releaseClaim(owners: Map<number, GlyphHandleState>, handle: number): void {
    if (owners.get(handle) !== this) throw new Error(`Glyph handle state lost registration ${handle}`);
    owners.delete(handle);
  }

  #withBytes(bytes: Uint8Array, call: (pointer: number, length: number) => void): void {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
      throw new TypeError('text-engine registration bytes must be a nonempty Uint8Array');
    }
    const length = uint32(bytes.byteLength, 'registration byte length');
    const pointer = this.#exports.allocate(length);
    if (pointer === 0) throw engineStatusError('allocate registration bytes', textShaperAbi.status.resultTooLarge);
    try {
      new Uint8Array(this.#exports.memory.buffer, pointer, length).set(bytes);
      call(pointer, length);
    } finally {
      this.#exports.deallocate(pointer, length);
    }
  }

  #assertActive(): void {
    if (this.#disposed) throw new Error('Glyph handle state is disposed');
    this.#assertEngineAvailable?.();
  }
}

class CodecRegistrationImpl implements CodecRegistration {
  declare readonly [codecRegistrationBrand]: true;
  readonly #handleState: GlyphHandleState;
  readonly #state: InstalledCodecRegistration;
  #disposed = false;

  constructor(handleState: GlyphHandleState, state: InstalledCodecRegistration) {
    this.#handleState = handleState;
    this.#state = state;
  }

  get disposed(): boolean {
    return this.#disposed || this.#state.disposed;
  }

  dispose(): void {
    if (this.disposed) return;
    this.#handleState._disposeInstalledCodec(this.#state);
    this.#disposed = true;
  }
}

class HandleFontBindingImpl<
  Format extends RasterFormatMetadata = RasterFormatMetadata,
> implements HandleFontBinding<Format> {
  readonly kind: 'font-binding' = 'font-binding';
  readonly #handleState: GlyphHandleState;
  readonly #state: RetainedHandleFontBinding;
  readonly #raster: Format;
  #disposed = false;

  constructor(handleState: GlyphHandleState, state: RetainedHandleFontBinding, raster: Format) {
    this.#handleState = handleState;
    this.#state = state;
    this.#raster = raster;
  }

  get raster(): Format {
    return this.#raster;
  }

  get disposed(): boolean {
    return this.#disposed || this.#state.disposed;
  }

  dispose(): void {
    if (this.disposed) return;
    this.#handleState._disposeRetainedFontBinding(this.#state);
    this.#disposed = true;
  }

  /** @internal */
  _state(): RetainedHandleFontBinding {
    if (this.disposed) throw new Error('handle font binding has been disposed');
    return this.#state;
  }
}

class HandleFontStackBindingImpl implements HandleFontStackBinding {
  declare readonly [handleFontStackBindingBrand]: true;
  readonly #handleState: GlyphHandleState;
  readonly #state: RetainedHandleFontStackBinding;
  #disposed = false;

  constructor(handleState: GlyphHandleState, state: RetainedHandleFontStackBinding) {
    this.#handleState = handleState;
    this.#state = state;
  }

  get disposed(): boolean {
    return this.#disposed || this.#state.disposed;
  }

  dispose(): void {
    if (this.disposed) return;
    this.#handleState._disposeRetainedFontStack(this.#state);
    this.#disposed = true;
  }
}

class HandleOpaqueBindingImpl implements HandleMaterialBinding, HandleResourceBinding, HandleTransformBinding {
  declare readonly [handleMaterialBindingBrand]: true;
  declare readonly [handleResourceBindingBrand]: true;
  declare readonly [handleTransformBindingBrand]: true;
  readonly #handleState: GlyphHandleState;
  readonly #state: RetainedOpaqueBinding;
  #disposed = false;

  constructor(handleState: GlyphHandleState, state: RetainedOpaqueBinding) {
    this.#handleState = handleState;
    this.#state = state;
  }

  get disposed(): boolean {
    return this.#disposed || this.#state.disposed;
  }

  dispose(): void {
    if (this.disposed) return;
    this.#handleState._disposeOpaqueBinding(this);
    this.#disposed = true;
  }
}

function snapshotCodecDescriptor(descriptor: CodecDescriptor): CodecDescriptor {
  try {
    return structuredClone(descriptor) as CodecDescriptor;
  } catch (cause) {
    throw new TypeError('codec descriptor must contain cloneable data', { cause });
  }
}

/** @internal Owns one planner's direct Wasm request/result exchange. */
export class PlanTransport {
  readonly #exports;
  readonly #handle: PlannerHandle;
  readonly #onDispose: () => void;
  readonly #assertEngineAvailable: () => void;
  #requestCapacity: number;
  #resultCapacity: number;
  #textCapacity: number;
  #disposed = false;
  /** Bumped before every call that can answer with new bytes; borrows from older epochs are dead. */
  #epoch = 0;
  /** The epoch each issued borrow was published under, keyed by publication identity. */
  readonly #issued = new WeakMap<PlanPublication, number>();
  readonly #issuedLayouts = new WeakMap<BorrowedLayoutPublication, number>();
  #stagedUpdate: { readonly requestLength: number; readonly initialMemoryBuffer: ArrayBuffer } | undefined;
  #preparedMutationUnadopted = false;
  #lastFailureInvalidatedRoot = false;
  #lastFailureRefusedParagraph = false;
  readonly #frameScratch = createPlannerFrameScratch();
  /** Views over the whole request arena; they outlive a request and are rebuilt only when the arena or memory moves. */
  #requestView: { readonly bytes: Uint8Array; readonly view: DataView } | undefined;
  /** The request arena's address, which only `reserve` can move; zero until first resolved. */
  #requestPointer = 0;
  #resultHeader: DataView | undefined;

  /** @internal Plan transports are created by the render-planner implementation. */
  constructor(
    exports: ReturnType<typeof runtimeShaperEngineExports>,
    handle: PlannerHandle,
    requestCapacity: number,
    resultCapacity: number,
    textCapacity: number,
    assertEngineAvailable: () => void,
    onDispose: () => void,
  ) {
    this.#exports = exports;
    this.#handle = handle;
    this.#requestCapacity = requestCapacity;
    this.#resultCapacity = resultCapacity;
    this.#textCapacity = textCapacity;
    this.#assertEngineAvailable = assertEngineAvailable;
    this.#onDispose = onDispose;
  }

  get handle(): PlannerHandle {
    return this.#handle;
  }

  /** @internal Rejects mutation while the retained request arena belongs to an encoded batch publication. */
  assertMutationAllowed(): void {
    this.#assertActive();
    if (this.#stagedUpdate !== undefined) {
      throw new Error('retained text cannot be mutated while its renderer publication is staged');
    }
  }

  /** Whether this transport's borrow expired after another answer, memory growth, or disposal. */
  isExpired(publication: PlanPublication): boolean {
    if (this.#issued.get(publication) === undefined) {
      throw new TypeError('publication was not issued by this plan transport');
    }
    return (
      this.#disposed ||
      this.#issued.get(publication) !== this.#epoch ||
      publication.memoryBuffer !== this.#exports.memory.buffer
    );
  }

  #invalidate(): void {
    this.#epoch += 1;
  }

  reserve(requestCapacity: number, resultCapacity: number, textCapacity: number = this.#textCapacity): void {
    this.#assertActive();
    requestCapacity = uint32(requestCapacity, 'request capacity');
    resultCapacity = uint32(resultCapacity, 'result capacity');
    textCapacity = uint32(textCapacity, 'text capacity');
    this.#invalidate();
    this.#requestPointer = 0;
    this.#requestView = undefined;
    requireStatus(
      this.#exports.reserveRoot(this.#handle, requestCapacity, resultCapacity, textCapacity),
      'reserve render planner',
    );
    this.#requestCapacity = Math.max(this.#requestCapacity, requestCapacity);
    this.#resultCapacity = Math.max(this.#resultCapacity, resultCapacity);
    this.#textCapacity = Math.max(this.#textCapacity, textCapacity);
  }

  /** @internal Compile one root request directly into its retained Wasm arena without invoking the engine. */
  stageUpdate(frame: PlannerFrameUpdate): number {
    this.#assertActive();
    if (this.#stagedUpdate !== undefined) throw new Error('text update request is already staged');
    const { requestLength, initialMemoryBuffer } = this.#writeFrameRequest(frame, 'text update byte length');
    this.#stagedUpdate = { requestLength, initialMemoryBuffer };
    return requestLength;
  }

  /**
   * @internal Compile one root's batch preparation into its arena. `measured` names, in ascending order, the
   * paragraphs whose summary the engine serializes; `'all'` asks for every prepared paragraph's.
   */
  stagePreparation(
    frame: PlannerFrameUpdate,
    measured: readonly number[] | 'all',
    prior: readonly number[] = EMPTY_PARAGRAPH_IDS,
  ): number {
    this.#assertActive();
    if (this.#stagedUpdate !== undefined) throw new Error('text update request is already staged');
    const trailer = measured === 'all' ? ALL_PARAGRAPHS_MEASURED : measured;
    const { requestLength, initialMemoryBuffer } = this.#writeFrameRequest(
      frame,
      'text preparation byte length',
      trailer,
      prior,
    );
    this.#stagedUpdate = { requestLength, initialMemoryBuffer };
    return requestLength;
  }

  /** @internal Decode the publication produced for the currently staged batch request. */
  consumeStagedUpdate(resultPointer: number, memoryBuffer: ArrayBuffer): PlanPublication {
    if (this.#disposed) throw new Error('plan transport is disposed');
    const staged = this.#stagedUpdate;
    if (staged === undefined) throw new Error('no text update request is staged');
    this.#stagedUpdate = undefined;
    this.#lastFailureInvalidatedRoot = true;
    if (memoryBuffer !== this.#exports.memory.buffer) {
      throw new Error('text update batch supplied stale Wasm memory');
    }
    const header = this.#acceptedResultHeader(resultPointer, memoryBuffer, 'publish text update');
    // Rust has committed this candidate. Keep it marked unadopted until the planner has decoded
    // and installed the publication into its accepted TypeScript state.
    this.#preparedMutationUnadopted = true;
    return this.#decodeResult(header, resultPointer, memoryBuffer, staged.initialMemoryBuffer);
  }

  /**
   * @internal Read the answer to a staged batch preparation. `consume` sees the requested semantic
   * views synchronously; without it only the result extent is recorded.
   */
  consumeStagedPreparation(
    resultPointer: number,
    memoryBuffer: ArrayBuffer,
    consume?: (publication: PlanPublication) => void,
  ): void {
    if (this.#disposed) throw new Error('plan transport is disposed');
    const staged = this.#stagedUpdate;
    if (staged === undefined) throw new Error('no text preparation request is staged');
    this.#stagedUpdate = undefined;
    // From here an error may follow Rust preparation writes; the owner rebuilds rather than retries.
    this.#preparedMutationUnadopted = true;
    this.#lastFailureInvalidatedRoot = true;
    if (memoryBuffer !== this.#exports.memory.buffer) {
      throw new Error('text preparation batch supplied stale Wasm memory');
    }
    const header = this.#preparedResultHeader(resultPointer, memoryBuffer, 'prepare text');
    if (consume === undefined) this.#recordResultExtent(header, resultPointer, memoryBuffer);
    else consume(this.#decodeResult(header, resultPointer, memoryBuffer, staged.initialMemoryBuffer));
  }

  /** @internal Whether the last rejected engine result invalidated Rust's derived root. */
  get failureInvalidatedRoot(): boolean {
    return this.#lastFailureInvalidatedRoot;
  }

  /**
   * @internal Whether the last rejected preparation was confined to one paragraph: the engine emptied that
   * paragraph, committed everything the request prepared before it, and left the rest of the root intact.
   */
  get failureRefusedParagraph(): boolean {
    return this.#lastFailureRefusedParagraph;
  }

  /** @internal Abandon a staged request when the batch could not produce this planner's result. */
  discardStagedUpdate(): void {
    if (this.#disposed) return;
    if (this.#stagedUpdate === undefined) return;
    this.#stagedUpdate = undefined;
  }

  /** Prepares one paragraph, synchronously exposing requested semantic bytes only to a consumer. */
  prepareParagraph(
    requestFrame: PlannerFrameUpdate,
    paragraphId: ParagraphId,
    consumePublication?: (publication: PlanPublication) => void,
  ): void {
    this.assertMutationAllowed();
    const { requestLength, requestPointer, initialMemoryBuffer } = this.#writeFrameRequest(
      requestFrame,
      'paragraph measure byte length',
    );
    // From this call onward, an error may follow Rust preparation writes. The owner must
    // invalidate the derived root instead of retrying the same mutation against old state.
    this.#preparedMutationUnadopted = true;
    this.#lastFailureInvalidatedRoot = true;
    const resultPointer = this.#exports.measureParagraph(this.#handle, requestPointer, requestLength, paragraphId);
    const memoryBuffer = this.#exports.memory.buffer;
    const header = this.#preparedResultHeader(resultPointer, memoryBuffer, 'measure paragraph');
    if (consumePublication === undefined) {
      this.#recordResultExtent(header, resultPointer, memoryBuffer);
    } else {
      consumePublication(this.#decodeResult(header, resultPointer, memoryBuffer, initialMemoryBuffer));
    }
  }

  /**
   * Binds the header of an engine answer and throws the engine's status when it is a rejection, after recording
   * whether that rejection invalidated the derived root.
   */
  #acceptedResultHeader(resultPointer: number, memoryBuffer: ArrayBuffer, operation: string): DataView {
    if (resultPointer === 0) throw engineStatusError(operation, textShaperAbi.status.resultTooLarge);
    const layout = textShaperAbi.layouts.engineResult;
    if (resultPointer + layout.size > memoryBuffer.byteLength) {
      throw new RangeError('text engine returned an out-of-bounds result header');
    }
    const header = this.#boundResultHeader(memoryBuffer, resultPointer, layout.size);
    const status = header.getUint32(layout.status, true);
    const flags = header.getUint32(layout.flags, true);
    this.#lastFailureInvalidatedRoot = (flags & textShaperAbi.engine.resultFlags.rootInvalidated) !== 0;
    this.#lastFailureRefusedParagraph =
      status !== textShaperAbi.status.ok && (flags & textShaperAbi.engine.resultFlags.paragraphRefused) !== 0;
    if (status !== textShaperAbi.status.ok) {
      throw engineStatusError(
        operation,
        status,
        header.getUint32(layout.requiredRequestCapacity, true),
        header.getUint32(layout.requiredResultCapacity, true),
        headerFault(header),
      );
    }
    return header;
  }

  /** As {@link #acceptedResultHeader}, for a preparation: a rejection that kept the root leaves nothing unadopted. */
  #preparedResultHeader(resultPointer: number, memoryBuffer: ArrayBuffer, operation: string): DataView {
    try {
      return this.#acceptedResultHeader(resultPointer, memoryBuffer, operation);
    } catch (error) {
      if (resultPointer !== 0) this.#preparedMutationUnadopted = this.#lastFailureInvalidatedRoot;
      throw error;
    }
  }

  /** @internal Marks a successful Rust preparation whose authored state was adopted by TypeScript. */
  acceptPreparedMutation(): void {
    this.#preparedMutationUnadopted = false;
  }

  /** @internal Invalidates Rust-derived state after preparation committed but its TypeScript owner did not. */
  invalidateUnadoptedMutation(): boolean {
    if (!this.#preparedMutationUnadopted) return false;
    this.#preparedMutationUnadopted = false;
    this.#stagedUpdate = undefined;
    this.#invalidate();
    return true;
  }

  /** @internal Creates this root again on the engine instance that replaced a trapped one. */
  restateRoot(): void {
    if (this.#disposed) return;
    requireStatus(
      this.#exports.createRoot(this.#handle, this.#requestCapacity, this.#resultCapacity, this.#textCapacity),
      'restate Glyph root',
    );
    this.#requestPointer = 0;
    this.#requestView = undefined;
    this.#resultHeader = undefined;
    this.#preparedMutationUnadopted = false;
    this.#lastFailureInvalidatedRoot = false;
    this.#lastFailureRefusedParagraph = false;
    this.#stagedUpdate = undefined;
    this.#invalidate();
  }

  /** @internal Clears all derived root state while preserving its renderer publication fence. */
  resetDerivedRoot(): void {
    requireStatus(this.#exports.resetRoot(this.#handle), 'reset render planner state');
    this.#requestPointer = 0;
    this.#requestView = undefined;
    this.#preparedMutationUnadopted = false;
    this.#stagedUpdate = undefined;
    this.#invalidate();
  }

  /** @internal Runs one editing query (`text-queries.ts`) against this root; its answer ends every layout borrow. */
  textQuery<Result>(
    run: (exports: ReturnType<typeof runtimeShaperEngineExports>, root: PlannerHandle) => Result,
  ): Result {
    this.#assertActive();
    this.#invalidate();
    return run(this.#exports, this.#handle);
  }

  /** @internal Borrows the current prepared positioning through a fixed-size demand descriptor. */
  borrowParagraphLayout(paragraphId: ParagraphId): BorrowedLayoutPublication {
    this.#assertActive();
    this.#invalidate();
    const pointer = this.#exports.borrowParagraphLayout(this.#handle, paragraphId);
    const memoryBuffer = this.#exports.memory.buffer;
    const layout = textShaperAbi.layouts.borrowedLayoutDescriptor;
    this.#assertBorrowedRange(pointer, layout.size, layout.alignment, memoryBuffer, 'borrowed layout descriptor');
    const view = new DataView(memoryBuffer, pointer, layout.size);
    const rootId = view.getUint32(layout.rootId, true) as PlannerHandle;
    const describedParagraph = view.getUint32(layout.paragraphId, true) as ParagraphId;
    if (rootId !== this.#handle || describedParagraph !== paragraphId) {
      throw new TypeError('borrowed layout descriptor identifies a different paragraph');
    }
    const publication: BorrowedLayoutPublication = Object.freeze({
      rootId,
      paragraphId: describedParagraph,
      generation: uint32Handle(view.getUint32(layout.generation, true), 'borrowed layout generation'),
      glyphCount: view.getUint32(layout.glyphCount, true),
    });
    this.#issuedLayouts.set(publication, this.#epoch);
    return publication;
  }

  /** @internal Throws once another answer, memory growth, or disposal has ended this layout borrow. */
  assertLayoutBorrowed(layout: BorrowedLayoutPublication): void {
    if (layout.rootId !== this.#handle || this.#disposed || this.#issuedLayouts.get(layout) !== this.#epoch) {
      throw new Error('borrowed glyph layout has expired');
    }
  }

  /** @internal Returns a bounded scratch range during an active layout borrow, over current Wasm memory. */
  borrowParagraphGlyphs(layout: BorrowedLayoutPublication, start: number, count: number): DataView {
    this.assertLayoutBorrowed(layout);
    if (
      !Number.isSafeInteger(start) ||
      start < 0 ||
      !Number.isSafeInteger(count) ||
      count < 1 ||
      count > textShaperAbi.engine.borrowedGlyphCapacity ||
      !Number.isSafeInteger(start + count) ||
      start + count > layout.glyphCount
    ) {
      throw new RangeError('borrowed layout glyph range is outside its bounds');
    }
    const pointer = this.#exports.borrowParagraphGlyphs(
      this.#handle,
      layout.paragraphId,
      layout.generation,
      start,
      count,
    );
    const memoryBuffer = this.#exports.memory.buffer;
    const record = textShaperAbi.layouts.borrowedGlyph;
    const byteLength = checkedProduct(count, record.size, 'borrowed glyph range');
    this.#assertBorrowedRange(pointer, byteLength, record.alignment, memoryBuffer, 'borrowed glyph records');
    return new DataView(memoryBuffer, pointer, byteLength);
  }

  /** @internal Copies selected current glyph records into a complete query checkpoint. */
  copyGlyphs(
    paragraphId: ParagraphId,
    stableIds: ArrayLike<number>,
    codecHandle: CodecHandle,
    capabilitySet: number,
    maxOutputBytes: number,
  ): PlanPublication {
    this.#assertActive();
    if (stableIds === null || stableIds === undefined || stableIds.length === 0) {
      throw new TypeError('glyph copy needs at least one stable glyph id');
    }
    const byteLength = checkedProduct(stableIds.length, Uint32Array.BYTES_PER_ELEMENT, 'glyph copy stable ids');
    const encoded = new Uint8Array(byteLength);
    const view = new DataView(encoded.buffer);
    const seen = new Set<number>();
    for (let index = 0; index < stableIds.length; index += 1) {
      const stableId = stableIds[index];
      if (stableId === undefined) throw new RangeError(`glyph stable id ${index} is missing`);
      const validated = uint32Handle(stableId, `glyph stable id ${index}`);
      if (seen.has(validated)) throw new RangeError(`glyph stable id ${index} duplicates ${validated}`);
      seen.add(validated);
      view.setUint32(index * Uint32Array.BYTES_PER_ELEMENT, validated, true);
    }
    this.#invalidate();
    const initialMemoryBuffer = this.#exports.memory.buffer;
    const pointer = this.#exports.allocate(byteLength);
    if (pointer === 0) throw engineStatusError('allocate glyph copy ids', textShaperAbi.status.resultTooLarge);
    try {
      new Uint8Array(this.#exports.memory.buffer, pointer, byteLength).set(encoded);
      const resultPointer = this.#exports.copyGlyphs(
        this.#handle,
        paragraphId,
        codecHandle,
        uint32(capabilitySet, 'glyph copy capability set'),
        uint32(maxOutputBytes, 'glyph copy max output bytes'),
        pointer,
        stableIds.length,
      );
      return this.#decodeStatusPointer(resultPointer, initialMemoryBuffer, 'copy glyphs');
    } finally {
      this.#exports.deallocate(pointer, byteLength);
    }
  }

  /** @internal Copies one prepared paragraph's decorations into a complete query checkpoint. */
  copyDecorations(
    paragraphId: ParagraphId,
    codecHandle: CodecHandle,
    capabilitySet: number,
    maxOutputBytes: number,
  ): PlanPublication {
    this.#assertActive();
    this.#invalidate();
    const initialMemoryBuffer = this.#exports.memory.buffer;
    const resultPointer = this.#exports.copyDecorations(
      this.#handle,
      codecHandle,
      uint32(capabilitySet, 'decoration copy capability set'),
      paragraphId,
      uint32(maxOutputBytes, 'decoration copy max output bytes'),
    );
    return this.#decodeStatusPointer(resultPointer, initialMemoryBuffer, 'copy decorations');
  }

  #decodeStatusPointer(resultPointer: number, initialMemoryBuffer: ArrayBuffer, operation: string): PlanPublication {
    if (resultPointer === 0) throw engineStatusError(operation, textShaperAbi.status.resultTooLarge);
    const memoryBuffer = this.#exports.memory.buffer;
    const layout = textShaperAbi.layouts.engineResult;
    if (resultPointer + layout.size > memoryBuffer.byteLength) {
      throw new RangeError(`${operation} returned an out-of-bounds result header`);
    }
    const header = new DataView(memoryBuffer, resultPointer, layout.size);
    const status = header.getUint32(layout.status, true);
    if (status !== textShaperAbi.status.ok) {
      throw engineStatusError(
        operation,
        status,
        header.getUint32(layout.requiredRequestCapacity, true),
        header.getUint32(layout.requiredResultCapacity, true),
        headerFault(header),
      );
    }
    return this.#decodeResult(header, resultPointer, memoryBuffer, initialMemoryBuffer);
  }

  #assertBorrowedRange(
    pointer: number,
    byteLength: number,
    alignment: number,
    memoryBuffer: ArrayBuffer,
    label: string,
  ): void {
    if (
      pointer === 0 ||
      pointer % alignment !== 0 ||
      !Number.isSafeInteger(pointer + byteLength) ||
      pointer + byteLength > memoryBuffer.byteLength
    ) {
      throw new RangeError(`${label} is outside Wasm memory`);
    }
  }

  #decodeResult(
    header: DataView,
    resultPointer: number,
    memoryBuffer: ArrayBuffer,
    initialMemoryBuffer: ArrayBuffer,
  ): PlanPublication {
    const layout = textShaperAbi.layouts.engineResult;
    const byteLength = this.#recordResultExtent(header, resultPointer, memoryBuffer);
    const publication: PlanPublication = {
      bytes: new Uint8Array(memoryBuffer, resultPointer, byteLength),
      memoryBuffer,
      memoryGrew: memoryBuffer !== initialMemoryBuffer,
      engineRevision: header.getUint32(layout.engineRevision, true),
      revision: header.getUint32(layout.revision, true),
      requiredBaseRevision: header.getUint32(layout.requiredBaseRevision, true),
      publicationGeneration: header.getUint32(layout.publicationGeneration, true),
      flags: header.getUint32(layout.flags, true),
      codecHandle: uint32(header.getUint32(layout.codecHandle, true), 'result codec handle') as CodecHandle | 0,
      capabilitySet: header.getUint32(layout.capabilitySet, true),
      semanticViewCount: header.getUint32(layout.semanticViewCount, true),
      primitiveCount: header.getUint32(layout.primitiveCount, true),
      patchCount: header.getUint32(layout.patchCount, true),
      drawCount: header.getUint32(layout.drawCount, true),
    };
    this.#issued.set(publication, this.#epoch);
    return publication;
  }

  #recordResultExtent(header: DataView, resultPointer: number, memoryBuffer: ArrayBuffer): number {
    const layout = textShaperAbi.layouts.engineResult;
    const byteLength = header.getUint32(layout.byteLength, true);
    if (byteLength < layout.size || resultPointer + byteLength > memoryBuffer.byteLength) {
      throw new RangeError('text engine returned an out-of-bounds publication');
    }
    this.#requestCapacity = header.getUint32(layout.requestCapacity, true);
    this.#resultCapacity = header.getUint32(layout.resultCapacity, true);
    return byteLength;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.assertMutationAllowed();
    requireStatus(this.#exports.disposeRoot(this.#handle), 'dispose Glyph root');
    this.#stagedUpdate = undefined;
    this.#requestView = undefined;
    this.#resultHeader = undefined;
    clearPlannerFrameScratch(this.#frameScratch);
    this.#invalidate();
    this.#disposed = true;
    this.#onDispose();
  }

  #assertActive(): void {
    if (this.#disposed) throw new Error('plan transport is disposed');
    this.#assertEngineAvailable();
  }

  #writeFrameRequest(
    frame: PlannerFrameUpdate,
    lengthLabel: string,
    measured?: readonly number[] | typeof ALL_PARAGRAPHS_MEASURED,
    prior: readonly number[] = EMPTY_PARAGRAPH_IDS,
  ): { requestLength: number; requestPointer: number; initialMemoryBuffer: ArrayBuffer } {
    // The planner's arrays belong to this transport and are borrowed only until this synchronous write ends.
    // No staged request or issued publication retains the descriptor or its authored frame.
    try {
      const request = preparePlannerFrameUpdate(frame, this.#frameScratch);
      this.#invalidate();
      const requestLength = uint32(request.byteLength, lengthLabel);
      const initialMemoryBuffer = this.#exports.memory.buffer;
      // A batch preparation states after its request which summaries it wants (a count, then the paragraph ids),
      // then, the same way, which paragraphs' prior glyph info it returns first.
      const trailerOffset = (requestLength + 3) & ~3;
      const measuredLength = measured === ALL_PARAGRAPHS_MEASURED ? 4 : 4 + (measured?.length ?? 0) * 4;
      const arenaLength =
        measured === undefined
          ? requestLength
          : uint32(trailerOffset + measuredLength + 4 + prior.length * 4, lengthLabel);
      // The recorded capacity never exceeds the arena's, so a request that fits it needs no engine query.
      if (arenaLength > this.#requestCapacity) this.reserve(arenaLength, this.#resultCapacity);
      let requestPointer = this.#requestPointer;
      if (requestPointer === 0) {
        requestPointer = this.#exports.requestPointer(this.#handle);
        if (requestPointer === 0) {
          throw engineStatusError('resolve text request arena', textShaperAbi.status.rootMissing);
        }
        this.#requestPointer = requestPointer;
      }
      const memoryBuffer = this.#exports.memory.buffer;
      let target = this.#requestView;
      if (target === undefined || target.bytes.buffer !== memoryBuffer || target.bytes.byteLength < arenaLength) {
        const capacity = this.#requestCapacity;
        const bytes = new Uint8Array(memoryBuffer, requestPointer, capacity);
        target = { bytes, view: new DataView(memoryBuffer, requestPointer, capacity) };
        this.#requestView = target;
      }
      writePreparedPlannerFrameUpdate(request, target.bytes, target.view);
      if (measured === ALL_PARAGRAPHS_MEASURED) target.view.setUint32(trailerOffset, MAX_U32, true);
      else if (measured !== undefined) {
        target.view.setUint32(trailerOffset, measured.length, true);
        for (let index = 0; index < measured.length; index += 1) {
          target.view.setUint32(trailerOffset + 4 + index * 4, measured[index]!, true);
        }
      }
      if (measured !== undefined) {
        const priorOffset = trailerOffset + measuredLength;
        target.view.setUint32(priorOffset, prior.length, true);
        for (let index = 0; index < prior.length; index += 1) {
          target.view.setUint32(priorOffset + 4 + index * 4, prior[index]!, true);
        }
      }
      return { requestLength, requestPointer, initialMemoryBuffer };
    } finally {
      clearPlannerFrameScratch(this.#frameScratch);
    }
  }

  #boundResultHeader(memoryBuffer: ArrayBuffer, pointer: number, length: number): DataView {
    let header = this.#resultHeader;
    if (
      header === undefined ||
      header.buffer !== memoryBuffer ||
      header.byteOffset !== pointer ||
      header.byteLength !== length
    ) {
      header = new DataView(memoryBuffer, pointer, length);
      this.#resultHeader = header;
    }
    return header;
  }
}

const EMPTY_PARAGRAPH_IDS: readonly number[] = Object.freeze([]);

/** The trailer value that asks a batch preparation for every prepared paragraph's summary. */
const ALL_PARAGRAPHS_MEASURED = Symbol('all paragraphs measured');

function requireStatus(status: number, operation: string): void {
  if (status !== textShaperAbi.status.ok) throw engineStatusError(operation, status);
}

function uint32(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_U32) throw new RangeError(`${label} must be a u32`);
  return value;
}

function uint32Handle<const Value extends number>(value: Value, label: string): Value {
  const validated = uint32(value, label);
  if (validated === 0) throw new RangeError(`${label} must be nonzero`);
  return validated as Value;
}

function checkedProduct(left: number, right: number, label: string): number {
  const value = left * right;
  if (!Number.isSafeInteger(value) || value > MAX_U32) throw new RangeError(`${label} exceeds u32`);
  return value;
}

function nextHandleOrdinal(current: number, label: string): number {
  if (!Number.isSafeInteger(current) || current <= 0 || current > MAX_U32) {
    throw new RangeError(`${label} identities are exhausted`);
  }
  return current + 1;
}
