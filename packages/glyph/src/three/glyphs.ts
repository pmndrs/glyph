import type { LayoutPoint } from '../layout.js';
import * as THREE from 'three/webgpu';

import type { GlyphCopy } from '../config/legacy-glyph.js';
import type { GlyphOutlineContour } from '../glyph-outline.js';
import type { GlyphLayoutInspection } from '../layout.js';
import { createGlyphPlacements, type GlyphPlacement } from '../glyph-placement.js';
import { ThreeCommandBufferRenderer, type ThreeRendererHost } from './command-buffer-renderer.js';
import type { ThreeGlyphGeometrySource, ThreeGlyphMeasurement } from './glyph-measurement.js';
import { measureGlyphPlacements } from './glyph-measurement.js';
import {
  cullingScopeChanged,
  cullingTreeChanged,
  optsOutOfCulling,
  registerCullingScope,
} from './internal/culling-scope.js';
import { disposeStorageAttribute, markStorageAttributeUpdated } from './internal/host-buffer.js';
import type { ThreePublicationBoundary } from './internal/publication-boundary.js';
import type { ThreeRendererResources } from './internal/renderer-resources.js';
import { copyCurrentLocalTransform } from './detached-object.js';

interface DetachedTextSource extends THREE.Object3D {
  readonly pixelSnapping: boolean;
}

/** Converts a world instance matrix to Glyphs-local Three coordinates (+X right, +Y up, anchor included) using a supplied owner-world inverse. `target` may alias the input. */
export function worldToLocalMatrix(
  glyphsMatrixWorldInverse: THREE.Matrix4,
  matrixWorld: THREE.Matrix4,
  target: THREE.Matrix4,
): THREE.Matrix4 {
  if (matrixWorld === target) return target.premultiply(glyphsMatrixWorldInverse);
  return target.copy(glyphsMatrixWorldInverse).multiply(matrixWorld);
}

/** Converts an anchored Glyphs-local Three matrix (+X right, +Y up) to world coordinates through the owner and ancestors. `target` may alias the input. */
export function localToWorldMatrix(
  glyphsMatrixWorld: THREE.Matrix4,
  matrixLocal: THREE.Matrix4,
  target: THREE.Matrix4,
): THREE.Matrix4 {
  if (matrixLocal === target) return target.premultiply(glyphsMatrixWorld);
  return target.copy(glyphsMatrixWorld).multiply(matrixLocal);
}

/** @internal Constructed only by `Text.split()`. */
interface GlyphsOptions {
  readonly text: string;
  readonly source: DetachedTextSource;
  readonly anchorOffset: LayoutPoint;
  readonly layout: GlyphLayoutInspection;
  readonly copy: (renderer: ThreeCommandBufferRenderer, boundary: ThreePublicationBoundary) => GlyphCopy<void>;
  readonly resources: ThreeRendererResources;
  readonly renderOrderBase: number;
  /** Three's `castShadow` and `receiveShadow` of the split Text, as shadow flags. */
  readonly shadows: number;
}

const glyphsConstructorToken: unique symbol = Symbol('pmndrs.glyph.Glyphs');
let constructGlyphs: ((options: GlyphsOptions) => Glyphs) | undefined;
let configureGlyphDrawOrder: ((glyphs: Glyphs, start: number) => number) | undefined;

/** @internal Constructs the detached branch while keeping the public class receive-only. */
export function createGlyphs(options: GlyphsOptions): Glyphs {
  if (constructGlyphs === undefined) {
    throw new Error('Glyphs constructor is unavailable');
  }
  return constructGlyphs(options);
}

/** @internal Assigns the detached glyph draw range and returns its draw count. */
export function setGlyphDrawOrder(glyphs: Glyphs, start: number): number {
  if (configureGlyphDrawOrder === undefined) throw new Error('Glyphs draw-order coordinator is unavailable');
  return configureGlyphDrawOrder(glyphs, start);
}

/** Immutable identity and grouping metadata for one glyph of a detached `Glyphs` object. */
export interface DetachedGlyph {
  /** Dense drawable index accepted by every `Glyphs` method. */
  readonly index: number;
  readonly key: GlyphPlacement['key'];
  /** The font that shaped this glyph: a plain number, never reused, that retains nothing. Matches the corresponding glyph in the captured source layout. */
  readonly fontHandle: number;
  /** The glyph index in that font, not a Unicode code point or a layout index. Equal `fontHandle` and `glyphId` mean an equal outline. */
  readonly glyphId: number;
  readonly cluster: number;
  readonly line: number;
  readonly word: number;
  readonly fontSize: number;
  readonly advance: number;
}

interface DetachedGlyphStorage {
  /** Shader matrix already composed with the inverse rest pivot, one per physical record. */
  readonly transforms: THREE.StorageInstancedBufferAttribute;
}

/**
 * A detached render-plan branch from `Text.split()`: imports the planner's compacted publication into the normal renderer without child Text objects; per-glyph matrices are Three-side only and never reach the live paragraph.
 *
 * Only glyphs with render records are included. Per-glyph data and matrices share a dense drawable index;
 * the mapping back to the source layout stays private. The root keeps the source's local transform/pivot;
 * Glyphs-local coordinates (+X right, +Y up) include the captured anchor once in the content.
 */
export class Glyphs extends THREE.Object3D {
  readonly #target: ThreeCommandBufferRenderer;
  readonly #copy: GlyphCopy<void>;
  readonly #owner: ThreeRendererHost;
  readonly #layout: GlyphLayoutInspection;
  readonly #sourceIndices: Uint32Array;
  readonly #glyphs: readonly DetachedGlyph[];
  readonly #measurements: readonly ThreeGlyphMeasurement[];
  /** Current glyph-pen-to-Glyphs-local matrices, captured anchor included; 16 scalars per glyph. */
  readonly #matrices: Float32Array;
  /** Raw drawn pen origin in native Three axes, before anchoring; 2 scalars per glyph. */
  readonly #pivots: Float32Array;
  /** Physical record of each glyph in its storage, or -1 when the glyph draws nothing. */
  readonly #records: Int32Array;
  readonly #recordStorages: (DetachedGlyphStorage | undefined)[];
  readonly #storages = new Map<string, DetachedGlyphStorage>();
  readonly #worldLocal = new THREE.Matrix4();
  readonly #worldInverse = new THREE.Matrix4();
  readonly #composed = new THREE.Matrix4();
  readonly #inversePivot = new THREE.Matrix4();
  #observedFrustumCulled = true;
  /** Whether this object, or a scope enclosing it, opted out when the last traversal looked. */
  #observedOptOut = false;
  #disposed = false;

  static {
    constructGlyphs = (options) => new Glyphs(glyphsConstructorToken, options);
    configureGlyphDrawOrder = (glyphs, start) => {
      for (const [index, draw] of glyphs.#target.draws.entries()) draw.renderOrder = start + index;
      return glyphs.#target.draws.length;
    };
  }

  private constructor(token: typeof glyphsConstructorToken, options: GlyphsOptions) {
    super();
    if (token !== glyphsConstructorToken) throw new TypeError('Glyphs objects are created by Text.split()');
    registerCullingScope(this);
    let target: ThreeCommandBufferRenderer | undefined;
    let copy: GlyphCopy<void> | undefined;
    try {
      copyCurrentLocalTransform(options.source, this);
      // A Glyphs object may receive world-space instance writes in the first useFrame after it is
      // attached, before the renderer has traversed the scene once.
      this.matrixWorldNeedsUpdate = true;

      const owner = this;
      this.#owner = {
        renderObject: this,
        pixelSnapping: options.source.pixelSnapping,
        renderOrderBase: options.renderOrderBase,
        objectForTransform() {
          return owner;
        },
        ...(options.shadows === 0 ? {} : { shadowFlags: () => options.shadows }),
        prepareGlyphStorage(storageKey, capacityRecords) {
          const existing = owner.#storages.get(storageKey);
          if (existing !== undefined) {
            if (existing.transforms.count / 4 !== capacityRecords) {
              throw new Error('detached glyph plan changed physical record capacity during realization');
            }
            return;
          }
          const capacity = Math.max(1, capacityRecords);
          const transforms = new THREE.StorageInstancedBufferAttribute(new Float32Array(capacity * 16), 4);
          transforms.setUsage(THREE.DynamicDrawUsage);
          owner.#storages.set(storageKey, { transforms });
        },
        glyphStorage(storageKey) {
          return owner.#storages.get(storageKey);
        },
      };
      target = new ThreeCommandBufferRenderer(options.resources, this.#owner);
      this.#target = target;
      copy = options.copy(this.#target, {
        renderObject: this,
        root: Object.freeze({ name: undefined, scene: undefined, renderObject: this }),
        material: options.resources.material,
        objectForTransform: (_recordIndex, _source) => this,
      });
      this.#copy = copy;
      const layout = options.layout;
      this.#layout = layout;
      if (this.#storages.size === 0) {
        throw new Error('detached glyph copy produced no drawable record storage');
      }
      const drawn = this.#target.snapshotGlyphOrigins(layout.glyphStableIds, layout.x, layout.y);
      const copiedPlacements = createGlyphPlacements(
        layout,
        options.text,
        drawn.drawnX,
        drawn.drawnY,
        drawn.incomplete,
      );
      const incomplete = new Set(copiedPlacements.incomplete);
      const placements = copiedPlacements.glyphs.filter((placement) => !incomplete.has(placement.index));
      this.#sourceIndices = Uint32Array.from(placements, (placement) => placement.index);
      this.#glyphs = Object.freeze(
        placements.map((placement, index) =>
          Object.freeze({
            index,
            fontHandle: layout.fontHandles[layout.glyphFontSlots[placement.index]!]!,
            glyphId: layout.glyphIds[placement.index]!,
            key: placement.key,
            cluster: placement.cluster,
            line: placement.line,
            word: placement.word,
            fontSize: placement.fontSize,
            advance: placement.advance,
          }),
        ),
      );
      const geometryByStableId = this.#target.glyphGeometry(layout.glyphStableIds);
      const geometryByIndex = new Map<number, ThreeGlyphGeometrySource>();
      for (const placement of placements) {
        const geometry = geometryByStableId.get(layout.glyphStableIds[placement.index]!);
        if (geometry !== undefined) geometryByIndex.set(placement.index, geometry);
      }
      const measurements = measureGlyphPlacements(copiedPlacements, geometryByIndex, options.anchorOffset);
      this.#measurements = Object.freeze(
        placements.map((placement, index) => Object.freeze({ ...measurements[placement.index]!, index })),
      );
      this.#matrices = new Float32Array(placements.length * 16);
      this.#pivots = new Float32Array(placements.length * 2);
      this.#records = new Int32Array(placements.length).fill(-1);
      this.#recordStorages = new Array<DetachedGlyphStorage | undefined>(placements.length).fill(undefined);
      for (const [index, placement] of placements.entries()) {
        const stableId = layout.glyphStableIds[placement.index];
        if (stableId === undefined) throw new Error(`detached glyph ${placement.index} has no stable id`);
        const address = this.#target.glyphRecord(stableId);
        if (address === undefined)
          throw new Error(`detached glyph ${placement.index} is missing from the planner slice`);
        const storage = this.#storages.get(address.storageKey);
        if (storage === undefined) {
          throw new Error(`detached glyph ${placement.index} references unknown physical record storage`);
        }
        if (address.index < 0 || address.index >= storage.transforms.count / 4) {
          throw new RangeError(`detached glyph ${placement.index} exceeds the copied plan's physical record capacity`);
        }
        this.#records[index] = address.index;
        this.#recordStorages[index] = storage;
      }
      this.#initializeTransforms(placements, options.anchorOffset);
      // Command-buffer realization visits the root before it is attached and consumes the initial dirty flag.
      // Re-dirty it so the first scene traversal composes this exact local matrix with its real parent.
      this.matrixWorldNeedsUpdate = true;
    } catch (error) {
      copy?.dispose();
      if (copy === undefined) target?.dispose();
      for (const storage of this.#storages.values()) {
        disposeStorageAttribute(storage.transforms);
      }
      this.#storages.clear();
      throw error;
    }
  }

  /** Number of drawable glyphs; blank layout glyphs are excluded. */
  get count(): number {
    return this.#glyphs.length;
  }

  /** Original Glyphs-local measurements (+X right, +Y up), with the captured anchor included. Use matrix accessors for current instance transforms. */
  get measurements(): readonly ThreeGlyphMeasurement[] {
    return this.#measurements;
  }

  /** Mutable material instances owned by this detached branch. */
  get materials(): readonly THREE.NodeMaterial[] {
    this.#assertActive();
    return this.#target.materials;
  }

  /** Reads the current instance matrix in Glyphs-local space (+X right, +Y up). Its rest pen origin includes the captured anchor. */
  getMatrixAt(index: number, target: THREE.Matrix4): void {
    this.#assertActive();
    this.#assertIndex(index);
    target.fromArray(this.#matrices, index * 16);
  }

  /** Writes an instance matrix in Glyphs-local space (+X right, +Y up); supply the complete anchored-local transform. */
  setMatrixAt(index: number, matrix: THREE.Matrix4): void {
    this.#assertActive();
    this.#assertIndex(index);
    this.#matrices.set(matrix.elements, index * 16);
    const storage = this.#recordStorages[index];
    if (storage === undefined) return;
    const pivotOffset = index * 2;
    this.#inversePivot.makeTranslation(-this.#pivots[pivotOffset]!, -this.#pivots[pivotOffset + 1]!, 0);
    this.#composed.copy(matrix).multiply(this.#inversePivot);
    const offset = this.#records[index]! * 16;
    storage.transforms.array.set(this.#composed.elements, offset);
    markStorageAttributeUpdated(storage.transforms, offset, 16);
  }

  /** Writes a world-space instance matrix after the owner and ancestors. Updates/inverts `matrixWorld` per call; bulk callers should convert once and use `setMatrixAt()`. */
  setWorldMatrixAt(index: number, matrixWorld: THREE.Matrix4): void {
    this.#assertActive();
    this.updateWorldMatrix(true, false, true);
    this.#worldInverse.copy(this.matrixWorld).invert();
    worldToLocalMatrix(this.#worldInverse, matrixWorld, this.#worldLocal);
    this.setMatrixAt(index, this.#worldLocal);
  }

  /** Reads the current world-space instance matrix, including the captured anchor, owner transform and ancestors. */
  getWorldMatrixAt(index: number, target: THREE.Matrix4): void {
    this.#assertActive();
    this.updateWorldMatrix(true, false, true);
    this.getMatrixAt(index, target);
    localToWorldMatrix(this.matrixWorld, target, target);
  }

  /** Drawable glyph `index`'s identity and grouping. Throws `RangeError` outside `0 <= index < count`. */
  glyphAt(index: number): DetachedGlyph {
    this.#assertIndex(index);
    return this.#glyphs[index]!;
  }

  /**
   * Reads drawable glyph `index`'s outline from its captured source-layout index: closed contours of
   * `[x0, y0, cx, cy, x1, y1, isLine]` curves in em units, y down, origin at the glyph's pen origin, the pivot of the
   * matrix `setMatrixAt` places. To draw the glyph where this object draws it, scale each coordinate by
   * `DetachedGlyph.fontSize`, negate y (this object's local space is y up), and place the result with the glyph's
   * matrix. Blank layout glyphs are excluded from this object.
   *
   * The outlines were captured when `split()` ran, so, like `glyphAt`, this still reads after the source `Text`
   * re-lays out and after the font or this object is disposed. Throws `RangeError` outside `0 <= index < count`, and
   * `TypeError` when the glyph's font was baked without outlines.
   */
  outlineAt(index: number): GlyphOutlineContour[] {
    this.#assertIndex(index);
    return this.#layout.outlineAt(this.#sourceIndices[index]!);
  }

  /**
   * Reports a changed `frustumCulled`, or a changed opt-out of the scopes enclosing it, which decides whether its draws
   * are culled. Unlike a `Text`, no root listens to its ancestors, so a move of any ancestor into or out of an
   * opted-out `TextGroup` is found by walking its ancestor chain, which happens only once some scope has opted out.
   */
  override updateMatrixWorld(force?: boolean): void {
    super.updateMatrixWorld(force);
    if (this.#disposed) return;
    if (this.frustumCulled !== this.#observedFrustumCulled) {
      this.#observedFrustumCulled = this.frustumCulled;
      cullingScopeChanged(this.frustumCulled);
    }
    const optedOut = optsOutOfCulling(this);
    if (optedOut !== this.#observedOptOut) {
      this.#observedOptOut = optedOut;
      cullingTreeChanged();
    }
  }

  /** Releases what the glyphs draw with. The object stays where it is in the scene, no longer drawn. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    let failure: unknown;
    try {
      this.#copy.dispose();
    } catch (error) {
      failure = error;
    }
    for (const storage of this.#storages.values()) {
      try {
        disposeStorageAttribute(storage.transforms);
      } catch (error) {
        failure ??= error;
      }
    }
    this.#storages.clear();
    if (failure !== undefined) throw failure;
  }

  #initializeTransforms(placements: readonly GlyphPlacement[], anchor: LayoutPoint): void {
    const offsetX = anchor.x;
    const offsetY = anchor.y === 0 ? 0 : -anchor.y;
    for (const [index, placement] of placements.entries()) {
      const x = placement.x;
      const y = -placement.y;
      // GPU records retain raw pen coordinates; public matrices include the captured anchor.
      this.#pivots.set([x, y], index * 2);
      this.#composed.makeTranslation(x + offsetX, y + offsetY, 0);
      this.#composed.toArray(this.#matrices, index * 16);
      const storage = this.#recordStorages[index];
      if (storage === undefined) continue;
      this.#composed
        .makeTranslation(offsetX, offsetY, 0)
        .toArray(storage.transforms.array as Float32Array, this.#records[index]! * 16);
    }
    for (const storage of this.#storages.values()) {
      storage.transforms.needsUpdate = true;
    }
  }

  #assertIndex(index: number): void {
    if (!Number.isInteger(index) || index < 0 || index >= this.#glyphs.length) {
      throw new RangeError(`glyph index ${index} is out of range`);
    }
  }

  #assertActive(): void {
    if (this.#disposed) throw new Error('glyphs have been disposed');
  }
}
