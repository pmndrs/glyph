import type * as THREE from 'three/webgpu';

import type { BorrowedCommandSequence, DisplayListBatch, DisplayListRootInstance } from '../../config/glyph.js';
import type { ThreeRendererResources } from './renderer-resources.js';
import type {
  ThreeBatchBinding,
  ThreeBufferBinding,
  ThreeInstanceBinding,
  ThreeInstanceSpanBinding,
} from '../schema.js';
import { threeSystemBuffers } from '../codec.js';
import { attachSharedStorage, createGeometrySource, realizeGeometry, resolveDrawGeometry } from './geometry.js';
import { trackStorageRenderer } from './attribute-disposal.js';
import { transformAttribute, type RetainedBuffer, type ThreeBufferBindingId } from './host-buffer.js';
import { glyphOriginBuffer, glyphStorageKey, ThreeMaterialRealizer, transformProgramKey } from './material-realizer.js';
import { threeBatchScope } from './batch-scope.js';
import { CAST_SHADOW, RECEIVE_SHADOW, threeShadowFlags } from './shadow-flags.js';
import { attachMsdfDrawState } from './msdf-draws.js';
import { attachSlugDrawState } from './slug-residency.js';
import { drawBoundsSource, GlyphDraw } from './draw-bounds.js';
import type {
  OriginSegment,
  PreparationContext,
  PreparedDrawReplacement,
  ReusedDrawUpdate,
  TransformRealization,
} from './render-state.js';

interface DrawOwner {
  readonly renderObject: THREE.Object3D;
  readonly pixelSnapping?: boolean;
  readonly renderOrderBase?: number;
  visibleObject?(object: THREE.Object3D): boolean;
  prepareGlyphStorage?(storageKey: string, capacityRecords: number): void;
  glyphStorage?(storageKey: string):
    | Readonly<{
        transforms: THREE.StorageInstancedBufferAttribute;
      }>
    | undefined;
}

interface PrepareDrawReplacementOptions {
  readonly root: THREE.Object3D;
  readonly children: BorrowedCommandSequence<
    | DisplayListBatch<ThreeBatchBinding, ThreeInstanceSpanBinding>
    | DisplayListRootInstance<ThreeInstanceBinding, THREE.Object3D>
  >;
  readonly context: PreparationContext;
  readonly coordinator: ThreeRendererResources;
  readonly owner: DrawOwner;
  readonly ownedMaterials: WeakSet<THREE.NodeMaterial>;
  readonly previousDraws: readonly THREE.Mesh[];
  readonly previousKeys: readonly string[];
  readonly bindingId: (value: object) => number;
  /** The renderer's committed transform table, read by a draw's frustum test after this replacement commits. */
  readonly transforms: () => ReadonlyMap<number, THREE.Object3D>;
}

/** Builds one ordered Three draw-tree replacement without mutating the committed scene. */
export function prepareDrawReplacement(options: PrepareDrawReplacementOptions): PreparedDrawReplacement {
  const { context, owner, bindingId } = options;
  prepareOwnerGlyphStorage(context.buffers, owner);
  const materials = new ThreeMaterialRealizer({
    coordinator: options.coordinator,
    owner,
    context,
    ownedMaterials: options.ownedMaterials,
    bindingId,
    liveBuffers: drawnBuffers(options.children, context),
  });

  const next: THREE.Mesh[] = [];
  const nextKeys: string[] = [];
  const nextOriginSegments: OriginSegment[] = [];
  const reusedUpdates: ReusedDrawUpdate[] = [];
  const previous = new Map<string, THREE.Mesh[]>();
  for (let index = 0; index < options.previousDraws.length; index += 1) {
    const key = options.previousKeys[index]!;
    const matches = previous.get(key) ?? [];
    matches.push(options.previousDraws[index]!);
    previous.set(key, matches);
  }

  const retained = (binding: ThreeBufferBinding): RetainedBuffer => context.buffers.get(binding)!;
  const transformIds = new WeakMap<THREE.Object3D, number>();
  for (const [recordIndex, object] of context.transforms) transformIds.set(object, recordIndex);
  const activeTransformIndices = new Set<number>();
  const directDrawsByTransform = new Map<number, THREE.Mesh[]>();
  const batchDrawsByScope = new WeakMap<THREE.Object3D, THREE.Mesh[]>();
  let indexedTransformsPrepared = false;
  const reused = new Set<THREE.Mesh>();
  let drawIndex = 0;

  try {
    for (let childIndex = 0; childIndex < options.children.length; childIndex += 1) {
      const child = options.children.at(childIndex)!;
      if (child.kind === 'batch' && !indexedTransformsPrepared) {
        indexedTransformsPrepared = true;
        for (const transformIndex of context.transforms.keys()) activeTransformIndices.add(transformIndex);
        if (ensureTransformCapacity(context, activeTransformIndices)) {
          for (const [key, realization] of context.materials) {
            if (realization.indexedTransform) context.materials.delete(key);
          }
        }
      }
      const draw = child.value.input;
      const batchScope = threeBatchScope(draw.material);
      const visible = batchScope === undefined || owner.visibleObject === undefined || owner.visibleObject(batchScope);
      const transformId = child.kind === 'instance' ? (transformIds.get(child.transform!) ?? 0) : 0;
      const byCodecId = new Map<ThreeBufferBindingId, RetainedBuffer>();
      for (const binding of draw.buffers) {
        const buffer = retained(binding);
        byCodecId.set(buffer.codecBufferId, buffer);
      }
      const transform = transformRealization(byCodecId, transformId);
      const materialKey = materials.key(draw.material);
      const renderOrderBase = owner.renderOrderBase ?? draw.material?.renderOrder ?? 0;
      const shadows = threeShadowFlags(draw.material);
      const castShadow = (shadows & CAST_SHADOW) !== 0;
      const receiveShadow = (shadows & RECEIVE_SHADOW) !== 0;
      const clipId = draw.clip === undefined ? 0 : bindingId(draw.clip);

      const spanCount = child.kind === 'batch' ? child.instances.length : 1;
      for (let spanIndex = 0; spanIndex < spanCount; spanIndex += 1) {
        const boundSpan = child.kind === 'batch' ? child.instances.at(spanIndex)! : child.value.input.instance;
        const span = boundSpan.value.input;
        if (span.kind !== 'glyph' && span.kind !== 'decoration') {
          throw new Error(`Three does not realize ${span.kind} instance spans`);
        }
        const decoration = span.kind === 'decoration';
        const resource = span.resource === undefined ? undefined : context.resources.get(span.resource);
        const resolvedResource = resource?.resolved;
        const drawGeometry = resolveDrawGeometry(resolvedResource);
        const material = decoration
          ? materials.decoration(byCodecId, draw.material, transform)
          : materials.glyph(resource!, byCodecId, draw.material, transform);
        const originDeclaration =
          decoration || resolvedResource === undefined ? undefined : glyphOriginBuffer(resolvedResource);
        const origins = originDeclaration === undefined ? undefined : byCodecId.get(originDeclaration.id);
        const stableIds = decoration ? undefined : byCodecId.get(threeSystemBuffers.stableGlyphId.id);
        if (originDeclaration !== undefined && origins !== undefined && stableIds !== undefined) {
          nextOriginSegments.push({
            origins,
            stableIds,
            storageKey: glyphStorageKey(stableIds),
            geometry: createGeometrySource(drawGeometry),
            start: span.recordIndex,
            count: span.recordCount,
            drawIndex,
          });
        }
        const key = drawRealizationKey(
          `program:${bindingId(draw.program)}`,
          resource === undefined ? 'decoration' : `resource:${bindingId(resource.binding)}`,
          materialKey,
          byCodecId,
          clipId,
          draw.depthKey,
          transform,
          context.transformGeneration,
          drawGeometry.key,
          decoration ? 'placement:none' : `placement:${context.placementTable?.storageKey ?? 'missing'}`,
        );
        const reusable = previous.get(key)?.shift();
        let mesh: THREE.Mesh;
        if (reusable !== undefined) {
          reusedUpdates.push({
            mesh: reusable,
            visible,
            recordCount: span.recordCount,
            recordIndex: span.recordIndex,
            primitiveKind: decoration ? 'decoration' : 'glyph',
            matrixAutoUpdate: transform.kind !== 'direct',
            renderOrder: renderOrderBase + drawIndex,
            castShadow,
            receiveShadow,
            depthKey: draw.depthKey,
          });
          reused.add(reusable);
          mesh = reusable;
        } else {
          const geometry = realizeGeometry(drawGeometry, span.recordCount);
          const storage = new Set<THREE.BufferAttribute>();
          for (const buffer of byCodecId.values()) {
            attachSharedStorage(geometry, buffer.threeAttributeName, buffer.attribute);
            storage.add(buffer.attribute);
          }
          // Every glyph material reads the session placement table; no draw geometry carries it.
          if (!decoration && context.placementTable !== undefined) storage.add(context.placementTable.attribute);
          const glyphStorage = stableIds === undefined ? undefined : owner.glyphStorage?.(glyphStorageKey(stableIds));
          if (glyphStorage !== undefined) {
            attachSharedStorage(geometry, '_pmndrsGlyphInstanceTransforms', glyphStorage.transforms);
            storage.add(glyphStorage.transforms);
          }
          if (transform.kind === 'indexed') {
            attachSharedStorage(geometry, '_pmndrsGlyphTransforms', context.transformAttribute);
            storage.add(context.transformAttribute);
          }
          mesh = new GlyphDraw(
            geometry,
            material,
            drawBoundsSource({
              decoration,
              resource: resolvedResource,
              geometry: drawGeometry,
              material: draw.material,
              buffers: byCodecId,
              placementTable: context.placementTable,
              transform,
              transformTable: context.transformAttribute,
              glyphStorage,
              transforms: options.transforms,
            }),
          );
          trackDrawStorage(mesh, [...storage]);
          attachMsdfDrawState(mesh, material, byCodecId);
          attachSlugDrawState(mesh, material, byCodecId);
          mesh.userData.pmndrsGlyphRunStart = span.recordIndex;
          mesh.userData.pmndrsGlyphPrimitiveKind = decoration ? 'decoration' : 'glyph';
          mesh.userData.pmndrsGlyphDepthKey = draw.depthKey;
          mesh.matrixAutoUpdate = transform.kind !== 'direct';
          mesh.visible = visible;
          mesh.renderOrder = renderOrderBase + drawIndex;
          mesh.castShadow = castShadow;
          mesh.receiveShadow = receiveShadow;
        }
        next.push(mesh);
        nextKeys.push(key);
        if (transformId !== 0) appendIndexedDraw(directDrawsByTransform, transformId, mesh);
        else if (batchScope !== undefined) appendIndexedDraw(batchDrawsByScope, batchScope, mesh);
        drawIndex += 1;
      }
    }
  } catch (error) {
    for (const mesh of next) {
      if (reused.has(mesh)) continue;
      try {
        mesh.geometry.dispose();
      } catch {
        // The renderer preparation failed before publication.
      }
    }
    throw error;
  }

  return {
    changed: true,
    root: options.root,
    draws: next,
    keys: nextKeys,
    originSegments: nextOriginSegments,
    reused,
    reusedUpdates,
    activeTransformIndices,
    directDrawsByTransform,
    batchDrawsByScope,
  };
}

const storageTrackers = new WeakMap<THREE.Object3D, (renderer: object) => void>();

/** Registers each renderer that draws `mesh` as a holder of its storage, once per renderer. */
function trackDrawStorage(mesh: THREE.Mesh, storage: readonly THREE.BufferAttribute[]): void {
  const observedRenderers = new WeakSet<object>();
  const track = (renderer: object): void => {
    if (observedRenderers.has(renderer)) return;
    trackStorageRenderer(renderer, storage);
    observedRenderers.add(renderer);
  };
  storageTrackers.set(mesh, track);
  mesh.onBeforeRender = track;
}

/** Registers `renderer` as a holder of `draw`'s storage without drawing it: a compile can allocate it too. */
export function trackDrawRenderer(draw: THREE.Object3D, renderer: object): void {
  storageTrackers.get(draw)?.(renderer);
}

/** Every buffer the new display list draws from, plus the session placement table every glyph draw reads. */
function drawnBuffers(
  children: PrepareDrawReplacementOptions['children'],
  context: PreparationContext,
): ReadonlySet<ThreeBufferBinding> {
  const drawn = new Set<ThreeBufferBinding>();
  for (let index = 0; index < children.length; index += 1) {
    for (const binding of children.at(index)!.value.input.buffers) drawn.add(binding);
  }
  if (context.placementTable !== undefined) drawn.add(context.placementTable.binding);
  return drawn;
}

function appendIndexedDraw<Key extends object | number>(
  index: {
    get(key: Key): THREE.Mesh[] | undefined;
    set(key: Key, draws: THREE.Mesh[]): unknown;
  },
  key: Key,
  draw: THREE.Mesh,
): void {
  const draws = index.get(key);
  if (draws === undefined) index.set(key, [draw]);
  else draws.push(draw);
}

function prepareOwnerGlyphStorage(buffers: ReadonlyMap<ThreeBufferBinding, RetainedBuffer>, owner: DrawOwner): void {
  if (owner.prepareGlyphStorage === undefined) return;
  for (const buffer of buffers.values()) {
    if (buffer.codecBufferId === threeSystemBuffers.stableGlyphId.id) {
      owner.prepareGlyphStorage(glyphStorageKey(buffer), buffer.capacityRecords);
    }
  }
}

function transformRealization(
  buffers: ReadonlyMap<ThreeBufferBindingId, RetainedBuffer>,
  transformId: number,
): TransformRealization {
  if (transformId !== 0) return { kind: 'direct', transformId };
  const indices = buffers.get(threeSystemBuffers.transformIndex.id);
  if (indices === undefined || !(indices.array instanceof Uint32Array)) {
    throw new Error('indexed Three draw is missing its u32 transform-index buffer');
  }
  return { kind: 'indexed', indices };
}

function ensureTransformCapacity(context: PreparationContext, indices: ReadonlySet<number>): boolean {
  let maximum = 0;
  for (const index of indices) maximum = Math.max(maximum, index);
  const requiredRecords = (maximum + 1) * 4;
  if (context.transformAttribute.count >= requiredRecords) return false;
  let capacity = Math.max(4, context.transformAttribute.count);
  while (capacity < requiredRecords) capacity *= 2;
  context.transformAttribute = transformAttribute(capacity / 4);
  context.transformGeneration += 1;
  return true;
}

function drawRealizationKey(
  programKey: string,
  resourceKey: string,
  materialKey: string,
  buffers: ReadonlyMap<ThreeBufferBindingId, RetainedBuffer>,
  clipId: number,
  depthKey: number,
  transform: TransformRealization,
  transformGeneration: number,
  geometry: string,
  placementKey: string,
): string {
  // The Rust plan compiler publishes Codec buffers in declaration order.
  const bufferKey = [...buffers].map(([codecBufferId, buffer]) => `${codecBufferId}:${buffer.storageKey}`).join(',');
  const transformKey =
    transform.kind === 'direct'
      ? `direct:${transform.transformId}`
      : transformProgramKey(transform, transformGeneration);
  return `${programKey}:${resourceKey}:${materialKey}:${clipId}:${depthKey}:${transformKey}:${geometry}:${placementKey}:${bufferKey}`;
}
