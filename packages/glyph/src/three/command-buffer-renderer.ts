import * as THREE from 'three/webgpu';
import type { LayoutPoint } from '../layout.js';

import {
  type BorrowedCommandSequence,
  type DisplayListChild,
  type CommandBufferView,
  type TransformUpdate,
  type GlyphRenderer,
  type PreparedRendererCommit,
} from '../config/glyph.js';
import type { ThreeGlyphGeometrySource } from './glyph-measurement.js';
import type { ThreeBindings, ThreeBufferBinding, ThreeResolvedResourceBinding } from './schema.js';
import type { ThreeRendererResources } from './internal/renderer-resources.js';
import type { ThreeRootContext } from './material.js';
import { syncMsdfDraws } from './internal/msdf-draws.js';
import { syncSlugDraws } from './internal/slug-residency.js';
import { ThreeTransformSynchronizer, type ThreeTransformState } from './transform-synchronizer.js';
import {
  bufferWrites,
  commitBufferMutations,
  commitTransforms,
  includeMutationRange,
  markStorageAttributeUpdated,
  shadowFlagOffset,
  transformCapacity,
  scalarArray,
  threeCodecAttributeName,
  transformAttribute,
  type RetainedBuffer,
  type StagedBufferMutations,
  type StagedBufferOperation,
  type StagedBufferUpload,
} from './internal/host-buffer.js';
import { disposeDrawGeometry, updateGeometryInstances } from './internal/geometry.js';
import { prepareDrawReplacement } from './internal/draw-realizer.js';
import { visibleBelowRoot } from './internal/scene-tree.js';
import { GlyphOriginIndex } from './internal/glyph-origin-index.js';
import { ALL_SHADOW_FLAGS, setDrawShadowFlags } from './internal/shadow-flags.js';
import { threeSystemBuffers } from './codec.js';
import type {
  IndexedDraw,
  MaterialRealization,
  OriginSegment,
  PreparationContext,
  PreparedDrawReplacement,
  PreparedPublication,
  PreparedTransforms,
  PreparedTransformUpdate,
  RetainedGpuResourceLease,
  RetainedMsdfAtlasLease,
  RetainedResource,
  RetainedSlugPageLease,
  RetainedTextureLease,
  ReusedDrawUpdate,
  ThreeHostResource,
} from './internal/render-state.js';

export interface ThreeRendererHost {
  readonly renderObject: THREE.Object3D;
  readonly root?: ThreeRootContext;
  readonly pixelSnapping?: boolean;
  readonly renderOrderBase?: number;
  /** Resolves retained visibility when transforms are not descendants of the private publication object. */
  visibleObject?(object: THREE.Object3D): boolean;
  /**
   * The owner re-synchronizes a retained transform whenever its object moves or changes visibility, so a
   * publication may keep the committed row of an object that stays at the same transform identity.
   */
  readonly retainsSynchronizedTransforms?: boolean;
  /** Placement-only paragraph translation; candidate state is used transactionally during decode. */
  anchorOffset?(object: THREE.Object3D, preparing: boolean): LayoutPoint | undefined;
  /**
   * Three's `castShadow` and `receiveShadow`, as shadow flags, of the text a transform object places. Absent while no
   * text of the owner states either, which is when the renderer does no shadow work at all. The owner synchronizes a
   * transform whose flags change, as it does one that moves.
   */
  readonly shadowFlags?: ((object: THREE.Object3D) => number) | undefined;
  /** Optional transform remapping used when a copied plan is imported beneath a detached root. */
  objectForTransform?(transformId: number, source: THREE.Object3D): THREE.Object3D;
  /** Allocates detached per-record storage before any material captures it. */
  prepareGlyphStorage?(storageKey: string, capacityRecords: number): void;
  /** Resolves shader-ready per-record transforms for one physical record index space. */
  glyphStorage?(storageKey: string):
    | Readonly<{
        transforms: THREE.StorageInstancedBufferAttribute;
      }>
    | undefined;
}

type PublicationFailure = Readonly<{ error: unknown }>;

const noAnchorOffset: LayoutPoint = Object.freeze({ x: 0, y: 0 });

/** Applies retained Rust command-buffer deltas to Three storage attributes and draw objects. */
export class ThreeCommandBufferRenderer implements GlyphRenderer<ThreeBindings, void> {
  readonly #resourcesContext: ThreeRendererResources;
  readonly #owner: ThreeRendererHost;
  #buffers = new Map<ThreeBufferBinding, RetainedBuffer>();
  #resources = new Map<ThreeResolvedResourceBinding, RetainedResource>();
  #bitmapTextures = new Map<ThreeResolvedResourceBinding, RetainedTextureLease>();
  #msdfAtlases = new Map<ThreeResolvedResourceBinding, RetainedMsdfAtlasLease>();
  #slugPages = new Map<ThreeResolvedResourceBinding, RetainedSlugPageLease>();
  #materials = new Map<string, MaterialRealization>();
  readonly #ownedMaterials = new WeakSet<THREE.NodeMaterial>();
  readonly #activeTransformIndices = new Set<number>();
  readonly #directDrawsByTransform = new Map<number, THREE.Mesh[]>();
  #batchDrawsByScope = new WeakMap<THREE.Object3D, THREE.Mesh[]>();
  #transforms = new Map<number, THREE.Object3D>();
  #transformIdsByObject = new WeakMap<THREE.Object3D, readonly number[]>();
  readonly #requestedTransformIds: number[] = [];
  readonly #origins = new GlyphOriginIndex();
  readonly #transformSynchronizer = new ThreeTransformSynchronizer();
  readonly #anchorTranslation = new THREE.Matrix4();
  readonly #transformState: ThreeTransformState;
  #transformAttribute = transformAttribute(0);
  #transformGeneration = 1;
  #draws: THREE.Mesh[] = [];
  #drawKeys: string[] = [];
  #indexedDraws: readonly IndexedDraw[] = [];
  #originSegments: OriginSegment[] = [];
  readonly #bindingIds = new WeakMap<object, number>();
  #nextBindingId = 1;
  #preparation: PreparationContext | undefined;
  #synchronizingTransforms = false;
  #syncWorldMatricesCurrent = false;
  #synchronizedTransformCount = 0;
  #publicationFailure: PublicationFailure | undefined;
  #disposed = false;

  constructor(resources: ThreeRendererResources, owner: ThreeRendererHost) {
    this.#resourcesContext = resources;
    this.#owner = owner;
    const renderer = this;
    this.#transformState = {
      renderObject: owner.renderObject,
      activeTransformIndices: this.#activeTransformIndices,
      directDrawsByTransform: this.#directDrawsByTransform,
      get transforms() {
        return renderer.#transforms;
      },
      get transformAttribute() {
        return renderer.#transformAttribute;
      },
      ...(owner.visibleObject === undefined ? {} : { visibleObject: owner.visibleObject }),
      ...(owner.anchorOffset === undefined ? {} : { anchorOffset: (object) => owner.anchorOffset!(object, false) }),
      get shadowFlags() {
        return owner.shadowFlags;
      },
    };
  }

  get draws(): readonly THREE.Mesh[] {
    return this.#draws;
  }

  get gpuBytes(): number {
    let bytes = 0;
    for (const buffer of this.#buffers.values()) bytes += buffer.array.byteLength;
    bytes += this.#transformAttribute.array.byteLength;
    for (const { resource: texture } of this.#bitmapTextures.values()) {
      const data = texture.image.data as ArrayBufferView | undefined;
      bytes += data?.byteLength ?? 0;
    }
    for (const { resource: atlas } of this.#msdfAtlases.values()) bytes += atlas.byteLength;
    for (const { resource: page } of this.#slugPages.values()) bytes += page.byteLength;
    return bytes;
  }

  decode(view: CommandBufferView<ThreeBindings>): PreparedRendererCommit<void> {
    if (this.#disposed) throw new Error('Three renderer has been disposed');
    return this.#decodeRendererCommit(view);
  }

  /** Each technique packs the retained lane in a different, non-glyph-origin space, but `value - target` is always the displacement in glyph-origin space, so adding it to shapedX/Y converts without knowing the packing. */
  snapshotGlyphOrigins(
    stableIds: Uint32Array,
    shapedX: Float32Array,
    shapedY: Float32Array,
  ): Readonly<{ drawnX: Float32Array; drawnY: Float32Array; incomplete: readonly number[] }> {
    if (stableIds.length !== shapedX.length || stableIds.length !== shapedY.length) {
      throw new RangeError('glyph origin snapshot arrays must be parallel');
    }
    const origins = this.#origins;
    const drawnX = shapedX.slice();
    const drawnY = shapedY.slice();
    const incomplete: number[] = [];
    for (let index = 0; index < stableIds.length; index += 1) {
      if (!origins.locate(stableIds[index]!)) {
        incomplete.push(index);
        continue;
      }
      const lane = origins.segment.origins;
      const offset = origins.record * lane.vectorWidth;
      const values = lane.array as Float32Array;
      drawnX[index] = shapedX[index]! + (values[offset]! - origins.rest(0));
      drawnY[index] = shapedY[index]! + (values[offset + 1]! - origins.rest(1));
    }
    return { drawnX, drawnY, incomplete };
  }

  /** Returns retained supplied geometry for requested stable glyph ids. */
  glyphGeometry(stableIds: Uint32Array): ReadonlyMap<number, ThreeGlyphGeometrySource> {
    const origins = this.#origins;
    const geometry = new Map<number, ThreeGlyphGeometrySource>();
    for (const stableId of stableIds) {
      if (!origins.locate(stableId)) continue;
      const source = origins.segment.geometry;
      if (source !== undefined) geometry.set(stableId, source);
    }
    return geometry;
  }

  /** Returns the detached plan's physical record address for one stable glyph id. */
  glyphRecord(stableId: number): Readonly<{ storageKey: string; index: number }> | undefined {
    const origins = this.#origins;
    return origins.locate(stableId) ? { storageKey: origins.segment.storageKey, index: origins.record } : undefined;
  }

  /** Material instances owned exclusively by this renderer's current draw branch. */
  get materials(): readonly THREE.NodeMaterial[] {
    return Object.freeze([...new Set(this.#draws.map((draw) => draw.material as THREE.NodeMaterial))]);
  }

  /** Returns the first realized draw order containing any selected stable glyph. */
  renderOrderBaseForGlyphs(stableIds: Uint32Array): number | undefined {
    const origins = this.#origins;
    let base: number | undefined;
    for (const stableId of stableIds) {
      if (!origins.locate(stableId)) continue;
      const renderOrder = this.#draws[origins.segment.drawIndex]?.renderOrder;
      if (renderOrder === undefined) continue;
      base = base === undefined ? renderOrder : Math.min(base, renderOrder);
    }
    return base;
  }

  /** Upload changed scene transforms without crossing into Wasm or invalidating text measure. */
  synchronizeTransforms(worldMatricesCurrent: boolean, sync: () => void): number {
    if (this.#synchronizingTransforms) throw new Error('Three transform synchronization cannot be reentered');
    this.#synchronizingTransforms = true;
    this.#syncWorldMatricesCurrent = worldMatricesCurrent;
    this.#synchronizedTransformCount = 0;
    try {
      sync();
      return this.#synchronizedTransformCount;
    } finally {
      this.#synchronizingTransforms = false;
    }
  }

  /** Apply one observed batch scope's effective visibility without scanning unrelated draws. */
  synchronizeBatchVisibility(scope: THREE.Object3D, visible: boolean): void {
    for (const draw of this.#batchDrawsByScope.get(scope) ?? []) draw.visible = visible;
  }

  /** Whether the committed draw branch currently has visibility work for this scope. */
  hasBatchVisibilityScope(scope: THREE.Object3D): boolean {
    return this.#batchDrawsByScope.has(scope);
  }

  syncTransforms(updates: readonly TransformUpdate<THREE.Object3D>[]): void {
    const ids = this.#requestedTransformIds;
    ids.length = 0;
    for (const { transform } of updates) {
      const retained = this.#transformIdsByObject.get(transform);
      if (retained === undefined) continue;
      for (const id of retained) ids.push(id);
    }
    const changed = this.#syncTransformsCore(ids, this.#synchronizingTransforms && this.#syncWorldMatricesCurrent);
    if (this.#synchronizingTransforms) this.#synchronizedTransformCount = changed;
  }

  /** Returns and clears a caller-owned failure raised after the latest publication became irreversible. */
  takePublicationFailure(): PublicationFailure | undefined {
    const failure = this.#publicationFailure;
    this.#publicationFailure = undefined;
    return failure;
  }

  #syncTransformsCore(transformIds: Iterable<number>, worldMatricesCurrent: boolean): number {
    const synchronizer = this.#transformSynchronizer;
    const changed = synchronizer.sync(this.#transformState, transformIds, worldMatricesCurrent);
    if (synchronizer.indexedShadowsChanged) this.#uniteIndexedShadows();
    return changed;
  }

  /**
   * Gives each indexed draw the union of the shadow flags of the texts whose records it holds: Three draws a mesh into
   * a shadow map, and compiles shadow sampling into its lit material, by the mesh's own flags, and the material then
   * casts and receives per glyph. One pass over the draws' transform indices, run when a flag or the records change
   * and never while the owner states no flag.
   */
  #uniteIndexedShadows(): void {
    const table = this.#transformAttribute.array as Float32Array;
    const flags = shadowFlagOffset(this.#transformAttribute, 0);
    for (const { mesh, transformIndices } of this.#indexedDraws) {
      const start = mesh.userData.pmndrsGlyphRunStart as number;
      const end = start + (mesh.geometry as THREE.InstancedBufferGeometry).instanceCount;
      let shadows = 0;
      for (let record = start; record < end && shadows !== ALL_SHADOW_FLAGS; record += 1) {
        shadows |= table[flags + transformIndices[record]! * 4]!;
      }
      setDrawShadowFlags(mesh, shadows);
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#disposeDraws();
    for (const realization of this.#materials.values()) realization.material.dispose();
    for (const texture of this.#bitmapTextures.values()) texture.dispose();
    for (const atlas of this.#msdfAtlases.values()) atlas.dispose();
    for (const page of this.#slugPages.values()) page.dispose();
    for (const buffer of this.#buffers.values()) buffer.attribute.dispose();
    this.#transformAttribute.dispose();
    this.#materials.clear();
    this.#bitmapTextures.clear();
    this.#msdfAtlases.clear();
    this.#slugPages.clear();
    this.#buffers.clear();
    this.#resources.clear();
    this.#transforms.clear();
    this.#requestedTransformIds.length = 0;
    this.#transformIdsByObject = new WeakMap();
    this.#activeTransformIndices.clear();
    this.#directDrawsByTransform.clear();
    this.#batchDrawsByScope = new WeakMap();
    this.#originSegments = [];
    this.#origins.reset(this.#originSegments);
  }

  #decodeRendererCommit(view: CommandBufferView<ThreeBindings>): PreparedRendererCommit<void> {
    const prepared = this.#prepareBound(view);
    let state: 'open' | 'committed' | 'discarded' = 'open';
    return Object.freeze({
      result: undefined,
      commit: (): void => {
        if (state !== 'open') throw new Error(`Three renderer preparation was already ${state}`);
        state = 'committed';
        this.#publicationFailure = undefined;
        this.#publicationFailure = this.#commit(prepared);
      },
      discard: (): void => {
        if (state !== 'open') return;
        state = 'discarded';
        this.#discardPreparation(prepared.context, prepared.draws);
      },
    });
  }

  #prepareBound(frame: CommandBufferView<ThreeBindings>): PreparedPublication {
    const replacesTransforms = frame.displayList.kind === 'replace';
    const replacesDraws = replacesTransforms && frame.displayList.retainedTopology !== true;
    const transforms = replacesTransforms ? new Map<number, THREE.Object3D>() : this.#transforms;
    if (replacesTransforms) {
      for (let index = 0; index < frame.displayList.value.transforms.length; index += 1) {
        const transform = frame.displayList.value.transforms.at(index)!;
        transforms.set(transform.recordIndex, transform.value);
      }
    }
    const context: PreparationContext = {
      buffers: replacesDraws ? new Map(this.#buffers) : this.#buffers,
      placementTable: undefined,
      resources: replacesDraws ? new Map(this.#resources) : this.#resources,
      bitmapTextures: replacesDraws ? new Map(this.#bitmapTextures) : this.#bitmapTextures,
      msdfAtlases: replacesDraws ? new Map(this.#msdfAtlases) : this.#msdfAtlases,
      slugPages: replacesDraws ? new Map(this.#slugPages) : this.#slugPages,
      materials: replacesDraws ? new Map(this.#materials) : this.#materials,
      newMaterials: new Set(),
      newTextures: new Set(),
      transforms,
      transformAttribute: this.#transformAttribute,
      transformGeneration: this.#transformGeneration,
    };
    let preparedDraws: PreparedDrawReplacement | undefined;
    this.#preparation = context;
    try {
      this.#readBoundResources(frame, context);
      this.#readBoundBuffers(frame, context);
      preparedDraws =
        frame.displayList.kind === 'replace' && replacesDraws
          ? prepareDrawReplacement({
              root: this.#owner.renderObject,
              children: frame.displayList.value.children,
              context,
              coordinator: this.#resourcesContext,
              owner: this.#owner,
              ownedMaterials: this.#ownedMaterials,
              previousDraws: this.#draws,
              previousKeys: this.#drawKeys,
              bindingId: (value) => this.#bindingId(value),
              transforms: () => this.#transforms,
            })
          : {
              changed: false,
              root: this.#owner.renderObject,
              draws: this.#draws,
              keys: this.#drawKeys,
              originSegments: this.#originSegments,
              reused: new Set(),
              reusedUpdates: [],
              activeTransformIndices: this.#activeTransformIndices,
              directDrawsByTransform: this.#directDrawsByTransform,
              batchDrawsByScope: this.#batchDrawsByScope,
              indexedDraws: this.#indexedDraws,
            };
      if (replacesTransforms && frame.displayList.kind === 'replace' && frame.displayList.retainedTopology === true) {
        preparedDraws = {
          ...preparedDraws,
          directDrawsByTransform: indexRetainedDirectDraws(frame.displayList.value.children, transforms, this.#draws),
        };
      }
      this.#applyBoundRetirements(frame, context);
      const retainedMaterials = preparedDraws.changed
        ? new Set([...context.materials.values()].map(({ material }) => material))
        : undefined;
      const retiredMaterials =
        retainedMaterials === undefined
          ? []
          : [
              ...new Set([...[...this.#materials.values()].map(({ material }) => material), ...context.newMaterials]),
            ].filter((material) => !retainedMaterials.has(material));
      const retiredTextures = preparedDraws.changed ? this.#retiredTextures(context) : [];
      const bufferMutations = this.#stageBoundBufferMutations(frame, context.buffers);
      const publication = {
        context,
        bufferMutations,
        draws: preparedDraws,
        retiredMaterials,
        retiredTextures,
      };
      return replacesDraws
        ? {
            ...publication,
            replacesDraws: true,
            transforms: this.#prepareTransforms(preparedDraws),
          }
        : {
            ...publication,
            replacesDraws: false,
            transforms: frame.displayList.kind === 'replace' ? this.#prepareTransforms(preparedDraws) : undefined,
          };
    } catch (error) {
      this.#discardPreparation(context, preparedDraws);
      throw error;
    } finally {
      this.#preparation = undefined;
    }
  }

  #commit(prepared: PreparedPublication): PublicationFailure | undefined {
    let failure: PublicationFailure | undefined;
    const previousDraws = this.#draws;
    const retiredTransformAttribute =
      prepared.replacesDraws && prepared.context.transformAttribute !== this.#transformAttribute
        ? this.#transformAttribute
        : undefined;
    let retiredBuffers: RetainedBuffer[] = [];
    if (prepared.context.buffers !== this.#buffers) {
      const retainedBuffers = new Set(prepared.context.buffers.values());
      retiredBuffers = [...this.#buffers.values()].filter((buffer) => !retainedBuffers.has(buffer));
    }
    const retiredStorage = new Set<THREE.BufferAttribute>(retiredBuffers.map(({ attribute }) => attribute));
    if (retiredTransformAttribute !== undefined) retiredStorage.add(retiredTransformAttribute);
    const attempt = (operation: () => void): void => {
      try {
        operation();
      } catch (error) {
        failure ??= { error };
      }
    };
    commitBufferMutations(prepared.bufferMutations);
    if (prepared.draws.changed) {
      for (const update of prepared.draws.reusedUpdates) applyReusedDrawUpdate(update);
    }
    syncMsdfDraws(prepared.draws.draws, prepared);
    syncSlugDraws(prepared.draws.draws, prepared);
    if (prepared.transforms !== undefined) {
      commitTransforms(prepared.context.transformAttribute, prepared.transforms);
      commitShadowFlags(prepared.context.transformAttribute, prepared.transforms);
      for (const update of prepared.transforms.direct) applyTransformUpdate(update);
    }
    this.#buffers = prepared.context.buffers;
    this.#resources = prepared.context.resources;
    this.#bitmapTextures = prepared.context.bitmapTextures;
    this.#msdfAtlases = prepared.context.msdfAtlases;
    this.#slugPages = prepared.context.slugPages;
    this.#materials = prepared.context.materials;
    if (prepared.transforms !== undefined) {
      this.#transforms = prepared.context.transforms;
      this.#indexTransforms();
      this.#directDrawsByTransform.clear();
      for (const [id, meshes] of prepared.draws.directDrawsByTransform) {
        this.#directDrawsByTransform.set(id, meshes);
      }
    }
    if (prepared.replacesDraws) {
      this.#transformAttribute = prepared.context.transformAttribute;
      this.#transformGeneration = prepared.context.transformGeneration;
    }
    if (prepared.draws.changed) {
      this.#draws = prepared.draws.draws;
      this.#drawKeys = prepared.draws.keys;
      this.#originSegments = prepared.draws.originSegments;
      this.#activeTransformIndices.clear();
      for (const id of prepared.draws.activeTransformIndices) this.#activeTransformIndices.add(id);
      this.#batchDrawsByScope = prepared.draws.batchDrawsByScope;
      this.#indexedDraws = prepared.draws.indexedDraws;
    }
    // A publication may replace the draws, restate a row's flags, or move records between retained draws.
    if (
      this.#owner.shadowFlags !== undefined &&
      (prepared.draws.changed ||
        prepared.transforms !== undefined ||
        prepared.bufferMutations.uploads.some(
          ({ buffer }) => buffer.codecBufferId === threeSystemBuffers.transformIndex.id,
        ))
    ) {
      this.#uniteIndexedShadows();
    }
    for (const material of prepared.context.newMaterials) this.#ownedMaterials.add(material);
    if (prepared.draws.changed) {
      for (const mesh of prepared.draws.draws) {
        if (mesh.parent !== prepared.draws.root) attempt(() => prepared.draws.root.add(mesh));
      }
      for (const mesh of previousDraws) {
        if (prepared.draws.reused.has(mesh)) continue;
        attempt(() => mesh.removeFromParent());
        attempt(() => disposeDrawGeometry(mesh.geometry, retiredStorage));
      }
    }
    for (const material of prepared.retiredMaterials) attempt(() => material.dispose());
    for (const texture of prepared.retiredTextures) attempt(() => texture.dispose());
    for (const buffer of retiredBuffers) attempt(() => buffer.attribute.dispose());
    if (retiredTransformAttribute !== undefined) attempt(() => retiredTransformAttribute.dispose());
    if (prepared.transforms !== undefined) {
      for (const draw of this.#draws) {
        if (draw.parent !== prepared.draws.root) attempt(() => prepared.draws.root.add(draw));
        attempt(() => draw.updateMatrixWorld(false));
      }
    }
    this.#origins.reset(this.#originSegments);
    return failure;
  }

  #indexTransforms(): void {
    const idsByObject = new WeakMap<THREE.Object3D, number[]>();
    for (const [id, object] of this.#transforms) {
      const ids = idsByObject.get(object);
      if (ids === undefined) idsByObject.set(object, [id]);
      else ids.push(id);
    }
    this.#transformIdsByObject = idsByObject;
  }

  #readBoundResources(frame: CommandBufferView<ThreeBindings>, context: PreparationContext): void {
    for (const command of frame.updates.resources) {
      if (context.resources.has(command.resource)) continue;
      const program = this.#resourcesContext.rasterProgram(command.resource.format);
      const resolved: ThreeHostResource = Object.freeze({
        ...command.resource,
        ...(program === undefined ? {} : { program }),
      });
      const resource: RetainedResource = {
        binding: command.resource,
        resolved,
      };
      context.resources.set(command.resource, resource);
    }
  }

  #readBoundBuffers(frame: CommandBufferView<ThreeBindings>, context: PreparationContext): void {
    const { buffers } = context;
    context.placementTable = [...buffers.values()].find((buffer) => buffer.codecBufferId === 'placement');
    let placementUpdated = false;
    for (const command of frame.updates.buffers) {
      if (buffers.has(command.buffer)) continue;
      const declaration = command.buffer.input.declaration;
      const codecBufferId = declaration.kind === 'placement' ? 'placement' : declaration.value.id;
      if (codecBufferId === 'placement' && placementUpdated) {
        throw new Error('Three received more than one session placement table');
      }
      const array = scalarArray(command.scalarType, command.byteLength);
      const attribute = new THREE.StorageInstancedBufferAttribute(array, command.vectorWidth);
      attribute.setUsage(THREE.StreamDrawUsage);
      attribute.needsUpdate = true;
      const retained: RetainedBuffer = {
        binding: command.buffer,
        storageKey: `buffer:${this.#bindingId(command.buffer)}`,
        codecBufferId,
        threeAttributeName: threeCodecAttributeName(codecBufferId),
        scalarType: command.scalarType,
        vectorWidth: command.vectorWidth,
        capacityRecords: command.capacityRecords,
        array,
        attribute,
        writes: bufferWrites(),
      };
      buffers.set(command.buffer, retained);
      if (codecBufferId === 'placement') {
        context.placementTable = retained;
        placementUpdated = true;
      }
    }
  }

  #stageBoundBufferMutations(
    frame: CommandBufferView<ThreeBindings>,
    buffers: ReadonlyMap<ThreeBufferBinding, RetainedBuffer>,
  ): StagedBufferMutations {
    const operations: StagedBufferOperation[] = [];
    const staged = new Map<RetainedBuffer, StagedBufferUpload>();
    const mutable = (buffer: RetainedBuffer): StagedBufferUpload => {
      let upload = staged.get(buffer);
      if (upload !== undefined) return upload;
      upload = { buffer, start: buffer.array.byteLength, end: 0 };
      staged.set(buffer, upload);
      return upload;
    };
    for (const patch of frame.updates.patches) {
      const buffer = buffers.get(patch.kind === 'copy' ? patch.destination : patch.buffer)!;
      if (patch.kind === 'allocate-or-resize' || patch.kind === 'retire') continue;
      if (patch.kind === 'write') {
        operations.push({
          kind: patch.kind,
          buffer,
          destinationOffset: patch.destinationOffset,
          payload: patch.payload,
        });
      } else if (patch.kind === 'fill') {
        operations.push({
          kind: patch.kind,
          buffer,
          destinationOffset: patch.destinationOffset,
          byteLength: patch.byteLength,
          value: patch.value,
        });
      } else {
        operations.push({
          kind: patch.kind,
          buffer,
          destinationOffset: patch.destinationOffset,
          source: buffers.get(patch.source)!,
          sourceOffset: patch.sourceOffset,
          byteLength: patch.byteLength,
        });
      }
      includeMutationRange(
        mutable(buffer),
        patch.destinationOffset,
        patch.kind === 'write' ? patch.payload.byteLength : patch.byteLength,
      );
    }
    return { operations, uploads: [...staged.values()].filter(({ start, end }) => end > start) };
  }

  #applyBoundRetirements(frame: CommandBufferView<ThreeBindings>, context: PreparationContext): void {
    for (const retirement of frame.updates.retirements) {
      if (retirement.kind === 'buffer') {
        if (context.placementTable?.binding === retirement.buffer) context.placementTable = undefined;
        context.buffers.delete(retirement.buffer);
        for (const [key, realization] of context.materials) {
          if (realization.buffers.includes(retirement.buffer)) context.materials.delete(key);
        }
      } else if (retirement.kind === 'resource') {
        const resource = context.resources.get(retirement.resource);
        if (resource === undefined) continue;
        context.resources.delete(retirement.resource);
        for (const [key, realization] of context.materials) {
          if (realization.resource === retirement.resource) context.materials.delete(key);
        }
        context.bitmapTextures.delete(resource.binding);
        context.msdfAtlases.delete(resource.binding);
        context.slugPages.delete(resource.binding);
      }
    }
  }

  #retiredTextures(context: PreparationContext): readonly RetainedGpuResourceLease[] {
    const retained = new Set<RetainedGpuResourceLease>([
      ...context.bitmapTextures.values(),
      ...context.msdfAtlases.values(),
      ...context.slugPages.values(),
    ]);
    return [
      ...new Set<RetainedGpuResourceLease>([
        ...this.#bitmapTextures.values(),
        ...this.#msdfAtlases.values(),
        ...this.#slugPages.values(),
        ...context.newTextures,
      ]),
    ].filter((texture) => !retained.has(texture));
  }

  /**
   * Stages one row per transform whose table entry is not already current. An owner that keeps retained rows
   * synchronized as its objects move lets a publication skip every row it did not introduce or re-anchor.
   */
  #prepareTransforms(draws: PreparedDrawReplacement): PreparedTransforms {
    const attribute = this.#preparation?.transformAttribute ?? this.#transformAttribute;
    const transforms = this.#preparation?.transforms ?? this.#transforms;
    const pending = this.#transformsToPrepare(draws, transforms, attribute === this.#transformAttribute);
    const rows: number[] = [];
    const values = new Float32Array(pending.length * 16);
    const direct: PreparedTransformUpdate[] = [];
    const shadowFlags = this.#owner.shadowFlags;
    const shadows: number[] | undefined = shadowFlags === undefined ? undefined : [];
    if (pending.length === 0) return { rows, values, shadows, direct };
    draws.root.updateWorldMatrix(true, false, true);
    const rootInverse = new THREE.Matrix4().copy(draws.root.matrixWorld).invert();
    const relative = new THREE.Matrix4();
    const capacity = transformCapacity(attribute);
    for (const transformId of pending) {
      const object = transforms.get(transformId)!;
      const visible = this.#candidateTransform(object, draws.root, rootInverse, relative);
      const objectShadows = shadowFlags === undefined ? 0 : shadowFlags(object);
      if (draws.activeTransformIndices.has(transformId)) {
        if (transformId >= capacity) throw new RangeError('transform identity exceeds its prepared table');
        // Rows start zeroed, which is also the hidden encoding.
        if (visible) values.set(relative.elements, rows.length * 16);
        rows.push(transformId);
        shadows?.push(objectShadows);
      }
      for (const mesh of draws.directDrawsByTransform.get(transformId) ?? []) {
        direct.push({ mesh, matrix: relative.clone(), visible, shadows: objectShadows });
      }
    }
    return { rows, values, shadows, direct };
  }

  /** The drawn transform identities whose committed row cannot be kept. */
  #transformsToPrepare(
    draws: PreparedDrawReplacement,
    transforms: ReadonlyMap<number, THREE.Object3D>,
    sameTable: boolean,
  ): number[] {
    const rowsRetained = sameTable && this.#owner.retainsSynchronizedTransforms === true;
    const pending: number[] = [];
    for (const [transformId, object] of transforms) {
      const direct = draws.directDrawsByTransform.has(transformId);
      if (!direct && !draws.activeTransformIndices.has(transformId)) continue;
      if (rowsRetained && !direct && this.#retainsSynchronizedRow(transformId, object)) continue;
      pending.push(transformId);
    }
    return pending;
  }

  /** Writes one object's candidate root-relative transform into `relative` and answers its visibility. */
  #candidateTransform(
    object: THREE.Object3D,
    root: THREE.Object3D,
    rootInverse: THREE.Matrix4,
    relative: THREE.Matrix4,
  ): boolean {
    object.updateWorldMatrix(true, false, true);
    if (object === root) relative.identity();
    else relative.multiplyMatrices(rootInverse, object.matrixWorld);
    const anchor = this.#owner.anchorOffset?.(object, true);
    if (anchor !== undefined && (anchor.x !== 0 || anchor.y !== 0)) {
      relative.multiply(this.#anchorTranslation.makeTranslation(anchor.x, -anchor.y, 0));
    }
    return this.#owner.visibleObject?.(object) ?? visibleBelowRoot(object, root);
  }

  /** Whether the committed table row already belongs to this object under an unchanged placement anchor. */
  #retainsSynchronizedRow(transformId: number, object: THREE.Object3D): boolean {
    if (this.#transforms.get(transformId) !== object || !this.#activeTransformIndices.has(transformId)) return false;
    const anchorOffset = this.#owner.anchorOffset;
    if (anchorOffset === undefined) return true;
    const staged = anchorOffset(object, true) ?? noAnchorOffset;
    const committed = anchorOffset(object, false) ?? noAnchorOffset;
    return staged.x === committed.x && staged.y === committed.y;
  }

  #discardPreparation(context: PreparationContext, draws: PreparedDrawReplacement | undefined): void {
    if (draws?.changed === true) {
      for (const mesh of draws.draws) {
        if (draws.reused.has(mesh)) continue;
        try {
          mesh.geometry.dispose();
        } catch {
          // The rejected candidate was never published; retain the original preparation failure.
        }
      }
    }
    for (const material of context.newMaterials) {
      try {
        material.dispose();
      } catch {
        // Candidate cleanup cannot replace the error that caused the rejection.
      }
    }
    for (const texture of context.newTextures) {
      try {
        texture.dispose();
      } catch {
        // Candidate cleanup cannot replace the error that caused the rejection.
      }
    }
    if (context.buffers !== this.#buffers) {
      const retainedBuffers = new Set(this.#buffers.values());
      for (const buffer of context.buffers.values()) {
        if (retainedBuffers.has(buffer)) continue;
        try {
          buffer.attribute.dispose();
        } catch {
          // Candidate cleanup cannot replace the error that caused the rejection.
        }
      }
    }
    if (context.transformAttribute !== this.#transformAttribute) {
      try {
        context.transformAttribute.dispose();
      } catch {
        // Candidate cleanup cannot replace the error that caused the rejection.
      }
    }
  }

  #bindingId(value: object): number {
    let id = this.#bindingIds.get(value);
    if (id === undefined) {
      id = this.#nextBindingId;
      this.#nextBindingId += 1;
      this.#bindingIds.set(value, id);
    }
    return id;
  }

  #disposeDraws(retained: ReadonlySet<THREE.Mesh> = new Set()): void {
    for (const draw of this.#draws) {
      if (retained.has(draw)) continue;
      draw.removeFromParent();
      draw.geometry.dispose();
    }
    this.#draws = [];
    this.#drawKeys = [];
    this.#indexedDraws = [];
  }
}

/** Rebinds current transform identities to retained meshes using the certified display-list order. */
function indexRetainedDirectDraws(
  children: BorrowedCommandSequence<DisplayListChild<ThreeBindings>>,
  transforms: ReadonlyMap<number, THREE.Object3D>,
  draws: readonly THREE.Mesh[],
): ReadonlyMap<number, THREE.Mesh[]> {
  const transformIds = new WeakMap<THREE.Object3D, number[]>();
  for (const [id, object] of transforms) {
    const ids = transformIds.get(object);
    if (ids === undefined) transformIds.set(object, [id]);
    else ids.push(id);
  }
  const directDraws = new Map<number, THREE.Mesh[]>();
  let drawIndex = 0;
  for (let childIndex = 0; childIndex < children.length; childIndex += 1) {
    const child = children.at(childIndex)!;
    if (child.kind === 'batch') {
      drawIndex += child.instances.length;
      continue;
    }
    const mesh = draws[drawIndex++];
    const object = child.transform;
    if (mesh === undefined || object === undefined) continue;
    for (const transformId of transformIds.get(object) ?? []) {
      const meshes = directDraws.get(transformId);
      if (meshes === undefined) directDraws.set(transformId, [mesh]);
      else meshes.push(mesh);
    }
  }
  return directDraws;
}

function applyReusedDrawUpdate(update: ReusedDrawUpdate): void {
  updateGeometryInstances(update.mesh.geometry, update.recordCount);
  update.mesh.userData.pmndrsGlyphRunStart = update.recordIndex;
  update.mesh.userData.pmndrsGlyphPrimitiveKind = update.primitiveKind;
  update.mesh.userData.pmndrsGlyphDepthKey = update.depthKey;
  update.mesh.matrixAutoUpdate = update.matrixAutoUpdate;
  update.mesh.visible = update.visible;
  update.mesh.renderOrder = update.renderOrder;
}

/** Restates the shadow flags of every transform row a publication replaced. */
function commitShadowFlags(transforms: THREE.StorageInstancedBufferAttribute, prepared: PreparedTransforms): void {
  const { rows, shadows } = prepared;
  if (shadows === undefined || rows.length === 0) return;
  const table = transforms.array as Float32Array;
  let start = table.length;
  let end = 0;
  for (let index = 0; index < rows.length; index += 1) {
    const offset = shadowFlagOffset(transforms, rows[index]!);
    if (table[offset] === shadows[index]) continue;
    table[offset] = shadows[index]!;
    start = Math.min(start, offset);
    end = Math.max(end, offset + 4);
  }
  if (end > start) markStorageAttributeUpdated(transforms, start, end - start);
}

function applyTransformUpdate(update: PreparedTransformUpdate): void {
  update.mesh.visible = update.visible;
  setDrawShadowFlags(update.mesh, update.shadows);
  update.mesh.matrix.copy(update.matrix);
  update.mesh.matrixWorldNeedsUpdate = true;
}
