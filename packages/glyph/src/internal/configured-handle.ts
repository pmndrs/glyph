import type { TextEditingQueries } from '../text-editing.js';
import { createTextEditingQueries } from './text-queries.js';
import type { Font } from '../font.js';
import {
  createGlyphHandleState,
  registerGlyphShapeParticipant,
  type GlyphEngine,
  type GlyphShapeRegistration,
} from '../glyph-engine.js';
import { createFontStack, immutableFontSelectionFonts, type FontSelection } from '../loaded-font.js';
import type { RasterFormatMetadata } from '../config/raster-format.js';
import {
  GlyphHandleState,
  type HandleMaterialBinding,
  type CodecRegistration,
  type HandleTransformBinding,
} from './handle-state.js';
import { createDevicePlanTarget, type DevicePlanTarget } from './device-plan-target.js';
import type {
  Codec,
  EncodeContext,
  GlyphCommandCapacity,
  GlyphCommandLimits,
  GlyphConfig,
  GlyphFormattedText,
  GlyphHandle,
  GlyphHandleFonts,
  GlyphOwned,
  GlyphRoot,
  GlyphRootCreateOptions,
  GlyphRootServices,
  GlyphRootShapeHooks,
  GlyphShapeOptions,
  GlyphTextController,
  GlyphTextState,
} from '../config/glyph.js';
import type { HandleFontStackBinding } from './handle-state.js';
import type {
  PlanAcceptance,
  PlanTarget,
  RenderPlanner,
  RetainedFormattedText,
  RetainedText,
  RetainedTextFlowInput,
  RetainedTextOptions,
  RetainedTextUpdate,
  StagedPlannerPreparation,
  StagedRenderPlanner,
  OwnedTextInspectionView,
} from './render-planner.js';
import {
  assertTextUnitLimit,
  observeRenderPlannerDirty,
  ownedTextInspection,
  stageRenderPlanner,
  stageRenderPlannerPreparation,
} from './render-planner.js';
import { reuseOrCreateTextPropertySnapshot } from '../config/text-property.js';
import { mapTextSpanBindings, ownTextSpanRecords } from '../config/text-span-owner.js';
import type { BorrowedGlyphLayout, GlyphLayoutInspection, ParagraphLayoutSummary } from '../layout.js';
import { normalizeTextFlow, type TextFlow, type TextFlowBounds, type TextFlowShape } from '../text-properties.js';
import { PostCommitError } from '../glyph-error.js';

const DEFAULT_LIMITS: GlyphCommandLimits = Object.freeze({
  maxParagraphs: 4_096,
  maxClusters: 65_536,
  maxLines: 65_536,
  maxRegions: 65_536,
  maxExclusions: 65_536,
  maxInlineObjects: 65_536,
  maxSlotsPerBand: 32,
  maxOutputBytes: 64 * 1024 * 1024,
});

export interface ConfiguredGlyphHandleInput {
  readonly name: string;
  readonly engine: GlyphEngine;
  readonly fonts: GlyphHandleFonts | undefined;
  readonly released: (handle: GlyphHandle) => void;
}

/** Package-private constructor used by the root Glyph runtime. */
export function createConfiguredGlyphHandle<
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
  input: ConfiguredGlyphHandleInput,
  config: GlyphConfig<Root, Boundary, Resource, Buffer, Draw, Material, Transform, FontFormats, CodecValue>,
): GlyphHandle<Root> {
  return createGlyphHandle(input, config, {
    services: (root) => new DeviceRootServices<Material, Transform>(root),
    activate(services, options: GlyphRootCreateOptions<Boundary>, codec) {
      services.activateTarget(
        createDevicePlanTarget({
          device: config.device,
          boundary: options.boundary,
          descriptor: codec.descriptor,
          materialInput: (binding) => services.materialInput(binding),
          transformInput: (binding) => services.transformInput(binding),
        }),
        options.shape,
        () => options.shape?.accepted?.(),
      );
    },
    createRoot: (context) => config.root.create(context),
  });
}

/** What the roots of every kind of config share. */
interface HandleConfig<CodecValue extends Codec> {
  readonly commands?: Partial<GlyphCommandCapacity>;
  encode(context: EncodeContext): CodecValue;
}

interface HandleRootContext<Services, CreateOptions, CodecValue extends Codec> {
  readonly name: string | undefined;
  readonly codec: CodecValue;
  readonly fonts: GlyphHandleFonts | undefined;
  readonly services: Services;
  create<Extension extends object>(extension: Extension, options: CreateOptions): Extension & GlyphRoot;
}

/** How one kind of config makes its roots. */
export interface HandleRoots<Root extends GlyphRoot, Services, CreateOptions, CodecValue extends Codec> {
  services(input: RootServicesInput): Services;
  activate(services: Services, options: CreateOptions, codec: CodecValue): void;
  createRoot(context: HandleRootContext<Services, CreateOptions, CodecValue>): Root;
}

export interface RootServicesInput {
  readonly engine: GlyphEngine;
  readonly handleState: GlyphHandleState;
  readonly codecRegistration: CodecRegistration;
  readonly capabilitySet: number;
  readonly commands: Partial<GlyphCommandCapacity> | undefined;
  readonly retainCopy: () => () => void;
}

export function createGlyphHandle<
  Root extends GlyphRoot,
  Services extends RootLifecycle,
  CreateOptions extends { readonly dispose?: () => void },
  CodecValue extends Codec,
>(
  input: ConfiguredGlyphHandleInput,
  config: HandleConfig<CodecValue>,
  roots: HandleRoots<Root, Services, CreateOptions, CodecValue>,
): GlyphHandle<Root> {
  return new ConfiguredHandleDomain(input, config, roots).handle;
}

interface RootLifecycle {
  assertMutationAllowed(): void;
  _preflightLifecycleMutation(): void;
  dispose(): void;
}

class ConfiguredHandleDomain<
  Root extends GlyphRoot,
  Services extends RootLifecycle,
  CreateOptions extends { readonly dispose?: () => void },
  CodecValue extends Codec,
> {
  readonly handle: GlyphHandle<Root>;
  readonly #input: ConfiguredGlyphHandleInput;
  readonly #config: HandleConfig<CodecValue>;
  readonly #kind: HandleRoots<Root, Services, CreateOptions, CodecValue>;
  readonly #handleState: GlyphHandleState;
  readonly #codecRegistration;
  readonly #codec: CodecValue;
  readonly #roots = new Map<
    string | undefined,
    Readonly<{
      root: Root;
      services: Services;
    }>
  >();
  #copyLeases = 0;
  #infrastructureDisposed = false;
  #disposed = false;

  constructor(
    input: ConfiguredGlyphHandleInput,
    config: HandleConfig<CodecValue>,
    kind: HandleRoots<Root, Services, CreateOptions, CodecValue>,
  ) {
    this.#input = input;
    this.#config = config;
    this.#kind = kind;
    this.#handleState = createGlyphHandleState(input.engine, { integration: input.name });
    let codec: CodecValue | undefined;
    try {
      this.#codecRegistration = this.#handleState.installCodec((ids) => {
        const encoded = config.encode({ integration: input.name, ids });
        codec = encoded;
        return encoded.descriptor;
      });
    } catch (error) {
      this.#handleState.dispose();
      throw error;
    }
    if (codec === undefined) {
      this.#codecRegistration.dispose();
      this.#handleState.dispose();
      throw new Error('GlyphConfig.encode() did not produce a Codec');
    }
    this.#codec = codec;
    let anonymous: Root;
    try {
      anonymous = this.#root(undefined);
    } catch (error) {
      try {
        this.#codecRegistration.dispose();
      } catch {
        // Preserve the root-construction failure.
      }
      try {
        this.#codec.dispose?.();
      } catch {
        // Preserve the root-construction failure.
      }
      try {
        this.#handleState.dispose();
      } catch {
        // Preserve the root-construction failure.
      }
      throw error;
    }
    this.handle = this.#createHandleProxy(anonymous);
  }

  #root(name: string | undefined): Root {
    this.#assertActive();
    const existing = this.#roots.get(name);
    if (existing !== undefined) return existing.root;
    const services = this.#kind.services({
      engine: this.#input.engine,
      handleState: this.#handleState,
      codecRegistration: this.#codecRegistration,
      capabilitySet: this.#codec.capabilitySet ?? 0,
      commands: this.#config.commands,
      retainCopy: () => this.#retainCopy(),
    });
    let created: GlyphRoot | undefined;
    let finalized = false;
    const context = Object.freeze({
      name,
      codec: this.#codec,
      fonts: this.#input.fonts,
      services,
      create: <Extension extends object>(extension: Extension, options: CreateOptions): Extension & GlyphRoot => {
        if (finalized) throw new Error('Glyph root recipe may call context.create() only once');
        finalized = true;
        this.#kind.activate(services, options, this.#codec);
        const root = this.#createRootProxy(name, extension, services, options.dispose);
        created = root;
        return root;
      },
    });
    try {
      const selected = this.#kind.createRoot(context);
      if (!finalized || selected !== created || selected.name !== name || typeof selected.dispose !== 'function') {
        throw new TypeError('GlyphConfig.root.create() must return context.create(...)');
      }
      this.#roots.set(name, { root: selected, services });
      return selected;
    } catch (error) {
      try {
        created?.dispose();
      } catch {
        // Preserve the root recipe failure.
      }
      services.dispose();
      throw error;
    }
  }

  #createRootProxy<Extension extends object>(
    name: string | undefined,
    extension: Extension,
    services: Services,
    disposeHost: (() => void) | undefined,
  ): Extension & GlyphRoot {
    let disposed = false;
    const methods = new BoundMethods(extension);
    const dispose = (): void => {
      if (disposed) return;
      services._preflightLifecycleMutation();
      disposed = true;
      this.#roots.delete(name);
      let failurePresent = false;
      let failure: unknown;
      try {
        services.dispose();
      } catch (error) {
        failurePresent = true;
        failure = error;
      }
      try {
        disposeHost?.();
      } catch (error) {
        if (!failurePresent) {
          failurePresent = true;
          failure = error;
        }
      }
      if (failurePresent) throw failure;
    };
    return new Proxy(extension, {
      has: (target, property) =>
        property === 'name' ||
        property === 'handle' ||
        property === 'disposed' ||
        property === 'dispose' ||
        Reflect.has(target, property),
      get: (target, property) => {
        if (property === 'name') return name;
        if (property === 'handle') return this.handle;
        if (property === 'disposed') return disposed;
        if (property === 'dispose') return dispose;
        return methods.get(property, Reflect.get(target, property, target));
      },
      set: (target, property, value) => {
        if (property === 'name' || property === 'handle' || property === 'disposed' || property === 'dispose') {
          return false;
        }
        return Reflect.set(target, property, value, target);
      },
    }) as Extension & GlyphRoot;
  }

  #createHandleProxy(anonymous: Root): GlyphHandle<Root> {
    const select = (name: string): Root => {
      if (typeof name !== 'string' || name.trim().length === 0) {
        throw new TypeError('Glyph named-root selection requires a nonempty string');
      }
      return this.#root(name);
    };
    const methods = new BoundMethods(anonymous);
    const dispose = (): void => this.#dispose();
    return new Proxy(select, {
      has: (_target, property) =>
        property === 'name' ||
        property === 'handle' ||
        property === 'disposed' ||
        property === 'dispose' ||
        Reflect.has(anonymous, property),
      get: (_target, property) => {
        if (property === 'name') return undefined;
        if (property === 'handle') return this.handle;
        if (property === 'disposed') return this.#disposed;
        if (property === 'dispose') return dispose;
        return methods.get(property, Reflect.get(anonymous, property, anonymous));
      },
      set: (_target, property, value) => {
        if (property === 'name' || property === 'handle' || property === 'disposed' || property === 'dispose') {
          return false;
        }
        return Reflect.set(anonymous, property, value, anonymous);
      },
    }) as GlyphHandle<Root>;
  }

  #dispose(): void {
    if (this.#disposed) return;
    this.#handleState._assertEngineLifecycleMutationAllowed();
    for (const { services } of this.#roots.values()) services.assertMutationAllowed();
    this.#disposed = true;
    let failurePresent = false;
    let failure: unknown;
    for (const { root } of [...this.#roots.values()]) {
      try {
        root.dispose();
      } catch (error) {
        if (!failurePresent) {
          failurePresent = true;
          failure = error;
        }
      }
    }
    this.#roots.clear();
    try {
      this.#input.released(this.handle);
    } catch (error) {
      if (!failurePresent) {
        failurePresent = true;
        failure = error;
      }
    }
    if (this.#copyLeases === 0) {
      try {
        this.#disposeInfrastructure();
      } catch (error) {
        if (!failurePresent) {
          failurePresent = true;
          failure = error;
        }
      }
    }
    if (failurePresent) throw failure;
  }

  #retainCopy(): () => void {
    this.#assertActive();
    this.#copyLeases += 1;
    let released = false;
    return (): void => {
      if (released) return;
      released = true;
      if (this.#copyLeases <= 0) throw new Error('Glyph handle copy lease underflow');
      this.#copyLeases -= 1;
      if (this.#disposed && this.#copyLeases === 0) this.#disposeInfrastructure();
    };
  }

  #disposeInfrastructure(): void {
    if (this.#infrastructureDisposed) return;
    this.#infrastructureDisposed = true;
    let failurePresent = false;
    let failure: unknown;
    try {
      this.#codecRegistration.dispose();
    } catch (error) {
      failurePresent = true;
      failure = error;
    }
    try {
      this.#codec.dispose?.();
    } catch (error) {
      if (!failurePresent) {
        failurePresent = true;
        failure = error;
      }
    }
    try {
      this.#handleState.dispose();
    } catch (error) {
      if (!failurePresent) {
        failurePresent = true;
        failure = error;
      }
    }
    if (failurePresent) throw failure;
  }

  #assertActive(): void {
    if (this.#disposed) throw new Error(`Glyph handle ${JSON.stringify(this.#input.name)} has been disposed`);
  }
}

/** Where one root's publications go. */
export interface RootTarget extends PlanTarget {
  dispose(): void;
}

/** The text, binding and shape services of one root, whatever its publications go to. */
export abstract class ConfiguredRootServices<Material, Transform, Target extends RootTarget> {
  readonly #engine: GlyphEngine;
  readonly #handleState: GlyphHandleState;
  readonly #codecRegistration: CodecRegistration;
  readonly #capabilitySet: number;
  readonly #commands: Partial<GlyphCommandCapacity> | undefined;
  protected readonly retainCopy: () => () => void;
  readonly #singleFontStackBindings = new WeakMap<Font<RasterFormatMetadata>, () => HandleFontStackBinding>();
  readonly #materials = new WeakMap<HandleMaterialBinding, Material>();
  readonly #materialBindings = new Map<Material, { readonly canonical: HandleMaterialBinding; references: number }>();
  readonly #transforms = new WeakMap<HandleTransformBinding, Transform>();
  readonly #transformBindings = new Map<
    Transform,
    { readonly canonical: HandleTransformBinding; references: number }
  >();
  readonly #paragraphOrderScopes = new WeakMap<object, number>();
  #nextParagraphOrderScope = 1;
  #planner: RenderPlanner | undefined;
  #target: Target | undefined;
  #shapeRegistration: GlyphShapeRegistration | undefined;
  #stopObservingDirty: (() => void) | undefined;
  #shapeHooks: Omit<GlyphRootShapeHooks, 'accepted'> | undefined;
  #accepted: (() => void) | undefined;
  #forceShape = false;
  /** What the root's `prepare` hook answered in this shape, consumed when the root is staged. */
  #reconciled: GlyphShapeOptions | false | undefined;
  #disposed = false;

  constructor({ engine, handleState, codecRegistration, capabilitySet, commands, retainCopy }: RootServicesInput) {
    this.#engine = engine;
    this.#handleState = handleState;
    this.#codecRegistration = codecRegistration;
    this.#capabilitySet = capabilitySet;
    this.#commands = commands;
    this.retainCopy = retainCopy;
  }

  /** Starts publishing to `target`, which the root owns from here on. */
  activateTarget(target: Target, hooks: Omit<GlyphRootShapeHooks, 'accepted'> | undefined, accepted: () => void): void {
    if (this.#planner !== undefined) throw new Error('Glyph root services are already active');
    let planner: RenderPlanner | undefined;
    let registration: GlyphShapeRegistration | undefined;
    let stopObservingDirty: (() => void) | undefined;
    try {
      const commands = this.#commands;
      planner = this.#handleState.createRootPlanner({
        codec: this.#codecRegistration,
        capabilitySetIndex: this.#capabilitySet,
        target: () => target,
        limits: commands?.limits ?? DEFAULT_LIMITS,
        requestCapacity: commands?.requestBytes ?? 64 * 1024,
        resultCapacity: commands?.resultBytes ?? 256 * 1024,
        textCapacity: commands?.textUnits ?? 64,
        ...(commands?.maxTextUnits === undefined ? {} : { maxTextUnits: commands.maxTextUnits }),
      });
      registration = registerGlyphShapeParticipant(this.#engine, {
        prepare: (measureAll, holdObserved) => this.#prepareShape(measureAll, holdObserved),
        prepared: () => this.#shapeHooks?.prepared?.(),
        layout: () => this.#shapeHooks?.layout?.(),
        stage: () => this.#stageShape(),
        accepted: () => this.#acceptShape(),
        rejected: (error) => this.#rejectShape(error),
      });
      const activeRegistration = registration;
      stopObservingDirty = observeRenderPlannerDirty(planner, () => {
        activeRegistration.invalidate();
        this.#shapeHooks?.invalidated?.();
      });
      this.#planner = planner;
      this.#target = target;
      this.#shapeHooks = hooks;
      this.#accepted = accepted;
      this.#shapeRegistration = registration;
      this.#stopObservingDirty = stopObservingDirty;
    } catch (error) {
      try {
        stopObservingDirty?.();
      } catch {
        // Preserve the activation failure.
      }
      try {
        registration?.dispose();
      } catch {
        // Preserve the activation failure.
      }
      try {
        if (planner === undefined) target.dispose();
        else planner.dispose();
      } catch {
        // Preserve the activation failure.
      }
      throw error;
    }
  }

  createText<Format extends RasterFormatMetadata>(
    state: GlyphTextState<Format, Material, Transform>,
  ): GlyphTextController<Format, Material, Transform> {
    const planner = this.#requiredPlanner();
    planner.assertMutationAllowed();
    return new ConfiguredTextController(planner, this, state);
  }

  /** @internal */
  _isShapeQueued(): boolean {
    this.#requiredPlanner();
    return this.#shapeRegistration!.queued;
  }

  invalidate(): void {
    this.assertMutationAllowed();
    this.#handleState._assertEngineMutationAllowed();
    this.#forceShape = true;
    this.#shapeRegistration!.invalidate();
  }

  protected get target(): Target {
    this.#requiredPlanner();
    return this.#target!;
  }

  bind<Format extends RasterFormatMetadata>(state: GlyphTextState<Format, Material, Transform>): BoundTextState {
    const leases: Array<{ dispose(): void }> = [];
    const materials = new Map<Material, HandleMaterialBinding>();
    const retainMaterial = (input: Material): HandleMaterialBinding => {
      let binding = materials.get(input);
      if (binding === undefined) {
        binding = this.#bindMaterial(input, leases);
        materials.set(input, binding);
      }
      return binding;
    };
    try {
      const font = this.#bindFontSelection(state.font);
      leases.push(font);
      const transform = this.#bindTransform(state.transform, leases);
      const material = state.material === undefined ? undefined : retainMaterial(state.material);
      const text =
        typeof state.text === 'string' ? state.text : this.#bindFormattedText(state.text, leases, retainMaterial);
      const flow = state.flow === undefined ? undefined : bindTextFlow(state.flow, transform);
      return {
        options: Object.freeze({
          font,
          text,
          transform,
          ...(material === undefined ? {} : { material }),
          ...(state.order === undefined ? {} : { order: state.order }),
          ...(state.rasterPixelRatio === undefined ? {} : { rasterPixelRatio: state.rasterPixelRatio }),
          ...(state.style === undefined ? {} : { style: state.style }),
          ...(state.layout === undefined ? {} : { layout: state.layout }),
          ...(state.constraints === undefined ? {} : { constraints: state.constraints }),
          ...(flow === undefined ? {} : { flow }),
        }),
        leases,
      };
    } catch (error) {
      for (const lease of leases.reverse()) lease.dispose();
      throw error;
    }
  }

  bindParagraphOrderScope(scopeObject: object | undefined): number {
    this.assertMutationAllowed();
    if (scopeObject === undefined) return 0;
    if (typeof scopeObject !== 'object' || scopeObject === null) {
      throw new TypeError('paragraph order scope must be an object');
    }
    let scope = this.#paragraphOrderScopes.get(scopeObject);
    if (scope === undefined) {
      if (this.#nextParagraphOrderScope > 0xffff_ffff) {
        throw new RangeError('paragraph order scopes are exhausted');
      }
      scope = this.#nextParagraphOrderScope;
      this.#nextParagraphOrderScope += 1;
      this.#paragraphOrderScopes.set(scopeObject, scope);
    }
    return scope;
  }

  assertTextCall(): void {
    this.#requiredPlanner();
  }

  assertTextUnits(text: string): void {
    assertTextUnitLimit(text, this.#commands?.maxTextUnits);
  }

  assertMutationAllowed(): void {
    this.#requiredPlanner().assertMutationAllowed();
  }

  get layoutPhaseActive(): boolean {
    return this.#handleState._layoutPhaseActive();
  }

  _preflightLifecycleMutation(): void {
    this.#handleState._assertEngineLifecycleMutationAllowed();
    const planner = this.#planner;
    if (planner !== undefined && !planner.disposed) planner.assertMutationAllowed();
  }

  dispose(): void {
    if (this.#disposed) return;
    this._preflightLifecycleMutation();
    this.#disposed = true;
    this.#stopObservingDirty?.();
    this.#stopObservingDirty = undefined;
    this.#shapeRegistration?.dispose();
    this.#shapeRegistration = undefined;
    this.#shapeHooks = undefined;
    this.#accepted = undefined;
    this.#planner?.dispose();
    this.#planner = undefined;
    this.#target = undefined;
    for (const binding of this.#materialBindings.values()) binding.canonical.dispose();
    this.#materialBindings.clear();
    for (const binding of this.#transformBindings.values()) binding.canonical.dispose();
    this.#transformBindings.clear();
  }

  #bindFormattedText<Format extends RasterFormatMetadata>(
    input: GlyphFormattedText<Format, Material>,
    leases: Array<{ dispose(): void }>,
    retainMaterial: (input: Material) => HandleMaterialBinding,
  ): RetainedFormattedText {
    const mappedSpans = mapTextSpanBindings(input.spans, {
      font: (selection) => {
        const font = this.#bindFontSelection(selection);
        leases.push(font);
        return font;
      },
      material: retainMaterial,
    });
    const spans = ownTextSpanRecords(undefined, mappedSpans, {
      kind: 'core',
      textLength: input.text.length,
      featureScopeLabel: 'span style',
    });
    return Object.freeze({
      text: input.text,
      spans,
    });
  }

  #bindFontSelection<Format extends RasterFormatMetadata>(selection: FontSelection<Format>): HandleFontStackBinding {
    if ('fonts' in selection) return this.#handleState.bindFontStack(selection);
    const font = immutableFontSelectionFonts(selection)[0]!;
    let bind = this.#singleFontStackBindings.get(font);
    if (bind === undefined) {
      const stack = createFontStack(font);
      bind = () => this.#handleState.bindFontStack(stack);
      this.#singleFontStackBindings.set(font, bind);
    }
    return bind();
  }

  #bindMaterial(input: Material, leases: Array<{ dispose(): void }>): HandleMaterialBinding {
    let shared = this.#materialBindings.get(input);
    if (shared === undefined || shared.canonical.disposed) {
      const canonical = this.#handleState.createMaterialBinding();
      shared = { canonical, references: 0 };
      this.#materialBindings.set(input, shared);
      this.#materials.set(canonical, input);
    }
    const lease = this.#handleState._retainOpaqueBinding(shared.canonical, 'material');
    shared.references += 1;
    leases.push(this.#sharedMaterialLease(input, shared, lease));
    return lease.binding;
  }

  /** The adapter's value behind an engine binding. */
  materialInput(binding: HandleMaterialBinding): Material {
    const input = this.#materials.get(binding);
    if (input === undefined) throw new Error('command references an unknown adapter material');
    return input;
  }

  /** The adapter's value behind an engine binding. */
  transformInput(binding: HandleTransformBinding): Transform {
    const input = this.#transforms.get(binding);
    if (input === undefined) throw new Error('command references an unknown adapter transform');
    return input;
  }

  #bindTransform(input: Transform, leases: Array<{ dispose(): void }>): HandleTransformBinding {
    let shared = this.#transformBindings.get(input);
    if (shared === undefined || shared.canonical.disposed) {
      const canonical = this.#handleState.createTransformBinding();
      shared = { canonical, references: 0 };
      this.#transformBindings.set(input, shared);
      this.#transforms.set(canonical, input);
    }
    const lease = this.#handleState._retainOpaqueBinding(shared.canonical, 'transform');
    shared.references += 1;
    leases.push(this.#sharedTransformLease(input, shared, lease));
    return lease.binding;
  }

  #sharedMaterialLease(
    input: Material,
    shared: { readonly canonical: HandleMaterialBinding; references: number },
    lease: { dispose(): void },
  ): { dispose(): void } {
    let disposed = false;
    return {
      dispose: (): void => {
        if (disposed) return;
        disposed = true;
        lease.dispose();
        shared.references -= 1;
        if (shared.references !== 0 || this.#materialBindings.get(input) !== shared) return;
        this.#materialBindings.delete(input);
        shared.canonical.dispose();
      },
    };
  }

  #sharedTransformLease(
    input: Transform,
    shared: { readonly canonical: HandleTransformBinding; references: number },
    lease: { dispose(): void },
  ): { dispose(): void } {
    let disposed = false;
    return {
      dispose: (): void => {
        if (disposed) return;
        disposed = true;
        lease.dispose();
        shared.references -= 1;
        if (shared.references !== 0 || this.#transformBindings.get(input) !== shared) return;
        this.#transformBindings.delete(input);
        shared.canonical.dispose();
      },
    };
  }

  #requiredPlanner(): RenderPlanner {
    if (this.#disposed) throw new Error('Glyph root services have been disposed');
    if (this.#planner === undefined) throw new Error('Glyph root services were used before context.create()');
    return this.#planner;
  }

  #prepareShape(measureAll: boolean, holdObserved: boolean): StagedPlannerPreparation | undefined {
    const planner = this.#requiredPlanner();
    this.#reconciled = this.#shapeHooks?.prepare?.();
    if (this.#reconciled === false) return undefined;
    return stageRenderPlannerPreparation(planner, measureAll, holdObserved);
  }

  #stageShape(): StagedRenderPlanner | undefined {
    const planner = this.#requiredPlanner();
    const force = this.#forceShape;
    this.#forceShape = false;
    const reconciled = this.#reconciled;
    this.#reconciled = undefined;
    if (reconciled === false) return undefined;
    const staged = stageRenderPlanner(planner, reconciled, force);
    // The renderer already draws what this root desires, so the root settles without a publication.
    if (staged === undefined) this.#shapeHooks?.unchanged?.();
    return staged;
  }

  #acceptShape(): void {
    if (this.#accepted === undefined) throw new Error('Glyph root accepted shape after disposal');
    this.#accepted();
  }

  #rejectShape(error: unknown): void {
    this.#shapeHooks?.rejected?.(error);
  }
}

class DeviceRootServices<Material, Transform>
  extends ConfiguredRootServices<Material, Transform, DevicePlanTarget<Transform>>
  implements GlyphRootServices<Material, Transform>
{
  syncTransforms(transforms?: Iterable<Transform>): void {
    this.target.syncTransforms(transforms);
  }
}

interface BoundTextState {
  readonly options: RetainedTextOptions;
  readonly leases: readonly { dispose(): void }[];
}

interface AcceptedTextPropertyInputs {
  style: object | undefined;
  layout: object | undefined;
  constraints: object | undefined;
  flow: object | undefined;
}

function normalizeParagraphOrderRank(rank: number): number {
  if (!Number.isFinite(rank)) throw new RangeError('paragraph order rank must be finite');
  return rank === 0 ? 0 : rank;
}

export class ConfiguredTextController<
  Format extends RasterFormatMetadata,
  Material,
  Transform,
> implements GlyphTextController<Format, Material, Transform> {
  readonly #services: ConfiguredRootServices<Material, Transform, RootTarget>;
  readonly #text: RetainedText;

  #bound: BoundTextState;
  #state: GlyphTextState<Format, Material, Transform>;
  readonly #acceptedPropertyInputs: AcceptedTextPropertyInputs = {
    style: undefined,
    layout: undefined,
    constraints: undefined,
    flow: undefined,
  };
  #disposed = false;

  constructor(
    planner: RenderPlanner,
    services: ConfiguredRootServices<Material, Transform, RootTarget>,
    state: GlyphTextState<Format, Material, Transform>,
  ) {
    this.#services = services;
    const snapshot = withOwnedTextPropertySnapshots(undefined, this.#acceptedPropertyInputs, state);
    this.#state = snapshot;
    this.#bound = services.bind(snapshot);
    try {
      this.#text = planner.createText(this.#bound.options);
    } catch (error) {
      this.#disposeLeases(this.#bound.leases);
      throw error;
    }
    acceptTextPropertyInputs(this.#acceptedPropertyInputs, state);
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  update(state: GlyphTextState<Format, Material, Transform>): void {
    this.#assertActive();
    this.#services.assertMutationAllowed();
    const snapshot = withOwnedTextPropertySnapshots(this.#state, this.#acceptedPropertyInputs, state);
    const reusableUpdate = reusablePlainTextUpdate(this.#state, snapshot);
    if (reusableUpdate !== undefined) {
      let failure: PostCommitError | undefined;
      try {
        this.#text.update(reusableUpdate);
      } catch (error) {
        if (!(error instanceof PostCommitError)) throw error;
        failure = error;
      }
      this.#state = snapshot;
      acceptTextPropertyInputs(this.#acceptedPropertyInputs, state);
      if (failure !== undefined) throw failure;
      return;
    }
    const next = this.#services.bind(snapshot);
    let failure: PostCommitError | undefined;
    try {
      this.#text.update({
        ...next.options,
        material: next.options.material,
        order: next.options.order,
        rasterPixelRatio: next.options.rasterPixelRatio,
        style: next.options.style,
        layout: next.options.layout,
        constraints: next.options.constraints,
        flow: next.options.flow,
      });
    } catch (error) {
      if (error instanceof PostCommitError) failure = error;
      else {
        this.#disposeLeases(next.leases);
        throw error;
      }
    }
    const previous = this.#bound;
    this.#bound = next;
    this.#state = snapshot;
    acceptTextPropertyInputs(this.#acceptedPropertyInputs, state);
    try {
      this.#disposeLeases(previous.leases);
    } catch (error) {
      if (failure === undefined)
        failure = new PostCommitError('text update was accepted, but lease cleanup failed', error);
    }
    if (failure !== undefined) throw failure;
  }

  updateParagraphOrder(order: number, scope: object | undefined, rank: number): void {
    this.#assertActive();
    this.#services.assertMutationAllowed();
    const orderRank = normalizeParagraphOrderRank(rank);
    this.#text.updateOrder(order, this.#services.bindParagraphOrderScope(scope), orderRank);
  }

  get refusal(): unknown {
    return this.#text.refusal;
  }

  get keepMeasured(): boolean {
    return this.#text.keepMeasured;
  }

  set keepMeasured(value: boolean) {
    this.#text.keepMeasured = value;
  }

  preparedMeasurement(): ParagraphLayoutSummary | undefined {
    return this.#text.preparedMeasurement();
  }

  get awaitsPreparation(): boolean {
    return this.#text.awaitsPreparation;
  }

  measure(): ParagraphLayoutSummary {
    this.#assertActive();
    this.#services.assertTextCall();
    return this.#text.measure();
  }

  measureInk(): ParagraphLayoutSummary {
    this.#assertActive();
    this.#services.assertTextCall();
    return this.#text.measureInk();
  }

  inspect(): GlyphLayoutInspection {
    this.#assertActive();
    this.#services.assertTextCall();
    return this.#text.glyphs();
  }

  readGlyphs<Result>(read: (glyphs: BorrowedGlyphLayout) => Result): Result {
    this.#assertActive();
    this.#services.assertTextCall();
    return this.#text.readGlyphs(read);
  }

  readonly editing: TextEditingQueries = createTextEditingQueries({
    run: (query) => {
      this.#assertActive();
      this.#services.assertTextCall();
      return this.#text.textQuery(query);
    },
    anchorOffset: () => this.measure().anchorOffset,
    stateReplacement: (replacement) => this.#text.stateReplacement(replacement),
  });

  /** @internal Reuses the retained planner's owned columns for an integration query. */
  ownedInspection(): OwnedTextInspectionView {
    this.#assertActive();
    return ownedTextInspection(this.#text);
  }

  belongsTo(services: object): boolean {
    return !this.#disposed && services === this.#services;
  }

  copyGlyphs(stableIds: ArrayLike<number>, target: PlanTarget): PlanAcceptance {
    this.#assertActive();
    return this.#text.copyGlyphs(stableIds, target);
  }

  copyDecorations(target: PlanTarget): PlanAcceptance {
    this.#assertActive();
    return this.#text.copyDecorations(target);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#services._preflightLifecycleMutation();
    this.#text.dispose();
    this.#disposed = true;
    this.#disposeLeases(this.#bound.leases);
  }

  #disposeLeases(leases: readonly { dispose(): void }[]): void {
    for (const lease of [...leases].reverse()) lease.dispose();
  }

  #assertActive(): void {
    if (this.#disposed) throw new Error('Glyph Text controller has been disposed');
  }
}

/** @internal Reads a configured text's planner-owned canonical inspection for Three's private placement path. */
export function configuredTextInspection(text: object): OwnedTextInspectionView {
  if (!(text instanceof ConfiguredTextController)) {
    throw new TypeError('text inspection source must be a live configured Text controller');
  }
  return text.ownedInspection();
}

function withOwnedTextPropertySnapshots<Format extends RasterFormatMetadata, MaterialInput, TransformInput>(
  previous: GlyphTextState<Format, MaterialInput, TransformInput> | undefined,
  previousInputs: AcceptedTextPropertyInputs,
  state: GlyphTextState<Format, MaterialInput, TransformInput>,
): GlyphTextState<Format, MaterialInput, TransformInput> {
  const snapshot: { -readonly [Key in keyof typeof state]: (typeof state)[Key] } = { ...state };
  if (state.style !== undefined) {
    snapshot.style = retainTextPropertySnapshot(previous?.style, previousInputs.style, state.style, 'Glyph Text style');
  }
  if (state.layout !== undefined) {
    snapshot.layout = retainTextPropertySnapshot(
      previous?.layout,
      previousInputs.layout,
      state.layout,
      'Glyph Text layout',
    );
  }
  if (state.constraints !== undefined) {
    snapshot.constraints = retainTextPropertySnapshot(
      previous?.constraints,
      previousInputs.constraints,
      state.constraints,
      'Glyph Text constraints',
    );
  }
  if (state.flow !== undefined) {
    snapshot.flow =
      previous?.flow !== undefined && previousInputs.flow === state.flow
        ? previous.flow
        : normalizeTextFlow(state.flow, 'Glyph Text flow');
  }
  return snapshot;
}

function retainTextPropertySnapshot<Value extends object>(
  previous: Value | undefined,
  previousInput: object | undefined,
  input: Value,
  label: string,
): Value {
  if (previous !== undefined && previousInput === input) return previous;
  return reuseOrCreateTextPropertySnapshot(previous, input, label);
}

function acceptTextPropertyInputs<Format extends RasterFormatMetadata, MaterialInput, TransformInput>(
  target: AcceptedTextPropertyInputs,
  state: GlyphTextState<Format, MaterialInput, TransformInput>,
): void {
  target.style = state.style;
  target.layout = state.layout;
  target.constraints = state.constraints;
  target.flow = state.flow;
}

function reusablePlainTextUpdate<Format extends RasterFormatMetadata, MaterialInput, TransformInput>(
  previous: GlyphTextState<Format, MaterialInput, TransformInput>,
  next: GlyphTextState<Format, MaterialInput, TransformInput>,
): RetainedTextUpdate | undefined {
  if (
    typeof previous.text !== 'string' ||
    typeof next.text !== 'string' ||
    previous.font !== next.font ||
    previous.transform !== next.transform ||
    previous.material !== next.material ||
    previous.flow !== next.flow
  ) {
    return undefined;
  }
  // The common update restates the text alone and is one literal, whose hidden class this site keeps. An object
  // grown a property at a time has a class that lives only as long as some update does: every update is released
  // before a collection, which then takes the class and deoptimizes each function specialised on it.
  if (
    previous.text !== next.text &&
    previous.order === next.order &&
    previous.rasterPixelRatio === next.rasterPixelRatio &&
    previous.style === next.style &&
    previous.layout === next.layout &&
    previous.constraints === next.constraints
  ) {
    return { text: next.text };
  }
  const update: { -readonly [Key in keyof RetainedTextUpdate]: RetainedTextUpdate[Key] } = {};
  if (previous.text !== next.text) update.text = next.text;
  if (previous.order !== next.order) update.order = next.order;
  if (previous.rasterPixelRatio !== next.rasterPixelRatio) update.rasterPixelRatio = next.rasterPixelRatio;
  if (previous.style !== next.style) update.style = next.style;
  if (previous.layout !== next.layout) update.layout = next.layout;
  if (previous.constraints !== next.constraints) update.constraints = next.constraints;
  return update;
}

function bindTextFlow(flow: TextFlow, transform: HandleTransformBinding): RetainedTextFlowInput {
  return Object.freeze({
    regions: Object.freeze(
      flow.regions.map((region) => {
        const bounds = textFlowShapeBounds(region.shape);
        const clip = region.clip ?? bounds;
        return Object.freeze({
          region: Object.freeze({
            key: region.key,
            transform,
            shape: region.shape.kind,
            ...(region.shape.kind === 'polygon'
              ? {
                  vertices: Object.freeze(
                    region.shape.vertices.map(([inline, block]) => Object.freeze({ inline, block })),
                  ),
                }
              : {}),
            writingMode: 'horizontal-tb' as const,
            textOrientation: 'mixed' as const,
            inlineStart: bounds[0],
            blockStart: bounds[1],
            inlineEnd: bounds[2],
            blockEnd: bounds[3],
            clipInlineStart: clip[0],
            clipBlockStart: clip[1],
            clipInlineEnd: clip[2],
            clipBlockEnd: clip[3],
          }),
          ...(region.exclusions === undefined
            ? {}
            : {
                exclusions: Object.freeze(
                  region.exclusions.map((exclusion) => {
                    const exclusionBounds = textFlowShapeBounds(exclusion.shape);
                    return Object.freeze({
                      key: exclusion.key,
                      shape: exclusion.shape.kind,
                      ...(exclusion.shape.kind === 'polygon'
                        ? {
                            vertices: Object.freeze(
                              exclusion.shape.vertices.map(([inline, block]) => Object.freeze({ inline, block })),
                            ),
                          }
                        : {}),
                      wrapSide: exclusion.wrapSide ?? ('both' as const),
                      inlineStart: exclusionBounds[0],
                      blockStart: exclusionBounds[1],
                      inlineEnd: exclusionBounds[2],
                      blockEnd: exclusionBounds[3],
                      marginInline: exclusion.marginInline ?? 0,
                      marginBlock: exclusion.marginBlock ?? 0,
                    });
                  }),
                ),
              }),
        });
      }),
    ),
  });
}

function textFlowShapeBounds(shape: TextFlowShape): TextFlowBounds {
  if (shape.kind === 'rectangle') return shape.bounds;
  let inlineStart = Number.POSITIVE_INFINITY;
  let blockStart = Number.POSITIVE_INFINITY;
  let inlineEnd = Number.NEGATIVE_INFINITY;
  let blockEnd = Number.NEGATIVE_INFINITY;
  for (const [inline, block] of shape.vertices) {
    inlineStart = Math.min(inlineStart, inline);
    blockStart = Math.min(blockStart, block);
    inlineEnd = Math.max(inlineEnd, inline);
    blockEnd = Math.max(blockEnd, block);
  }
  return [inlineStart, blockStart, inlineEnd, blockEnd];
}

/**
 * Binds the functions a lifecycle proxy forwards from its target, once per function, so a detached method call keeps its
 * receiver and repeated reads compare equal. A function an accessor returns (a callback such as a Three root's
 * `onInvalidate`) is the caller's value rather than a method: it is returned as written, so reading it back yields the
 * same function. Replacing a function property is seen by the next read either way.
 */
class BoundMethods {
  readonly #target: object;
  readonly #bound = new Map<PropertyKey, Readonly<{ source: Function; method: Function }>>();

  constructor(target: object) {
    this.#target = target;
  }

  get(property: PropertyKey, value: unknown): unknown {
    if (typeof value !== 'function') return value;
    const cached = this.#bound.get(property);
    if (cached?.source === value) return cached.method;
    if (isAccessor(this.#target, property)) return value;
    const method = value.bind(this.#target);
    this.#bound.set(property, Object.freeze({ source: value, method }));
    return method;
  }
}

/** Whether `property` resolves, on `target` or its prototype chain, to a getter rather than a data property. */
function isAccessor(target: object, property: PropertyKey): boolean {
  for (let owner: object | null = target; owner !== null; owner = Object.getPrototypeOf(owner)) {
    const descriptor = Object.getOwnPropertyDescriptor(owner, property);
    if (descriptor !== undefined) return !('value' in descriptor);
  }
  return false;
}
