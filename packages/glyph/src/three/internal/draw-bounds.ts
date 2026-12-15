import * as THREE from 'three/webgpu';

import { bitmap, bitmapSchema } from '../../raster/bitmap.js';
import { msdf, msdfSchema } from '../../raster/msdf.js';
import { slug, slugSchema } from '../../raster/slug.js';
import { decorationSchema, threeSystemBuffers } from '../codec.js';
import type { ThreeResolvedMaterialBinding } from '../schema.js';
import type { DrawGeometry } from './geometry.js';
import {
  SHADOW_FLAGS_COMPONENT,
  unwrittenSince,
  type RetainedBuffer,
  type ThreeBufferBindingId,
} from './host-buffer.js';
import type { ThreeHostResource, TransformRealization } from './render-state.js';
import { cullingGeneration, cullingOptOutObserved, optsOutOfCulling } from './culling-scope.js';

/** Two consecutive lanes of one retained Codec buffer, read per record. */
export interface RecordLanes {
  readonly buffer: RetainedBuffer;
  readonly lane: number;
}

/**
 * Everything a built-in glyph or decoration draw reads to place its quads, captured when the draw is created. A
 * draw's realization key names every buffer below, so they stay fixed for the draw's lifetime; only their contents,
 * the run start and the instance count change, and each content change bumps its attribute's `version` because that
 * is what uploads it.
 */
export interface DrawBoundsSource {
  /** Paragraph-local quad origin, y down (`x`, `y`). */
  readonly origin: RecordLanes;
  /** Quad extent (`width`, `height`). */
  readonly size: RecordLanes;
  /** Session x/y placement added to the origin, selected by a per-record slot. */
  readonly placement?: Readonly<{ slot: RecordLanes; table: RetainedBuffer }>;
  /**
   * Slug widens each quad on screen by its antialiasing fringe, a margin of screen pixels no object-space bound can
   * contain for every camera. Each quad is padded by its own larger extent, which covers the fringe whenever the glyph
   * spans at least one screen pixel.
   */
  readonly screenFringe: boolean;
  /** Per-record transform index into the root's shared table (indexed transform mode). */
  readonly indexed?: Readonly<{ indices: RetainedBuffer; table: THREE.StorageInstancedBufferAttribute }>;
  /** Per-record glyph matrices of a detached `Glyphs` branch, applied before the record's transform. */
  readonly glyphTransforms?: THREE.StorageInstancedBufferAttribute;
  /** The material's declared `boundsPadding`, in draw-local units: how far its vertex stage moves any vertex. */
  readonly padding: number;
  /** The objects whose records this draw places, read to honour their `frustumCulled = false`. */
  readonly members: DrawMembers;
}

/** Resolves the transform identities a draw's records name to the objects that own them. */
export interface DrawMembers {
  /** The renderer's current transform table; a new publication may replace it. */
  transforms(): ReadonlyMap<number, THREE.Object3D>;
  /** The one transform of a direct-mode draw; an indexed draw names its transforms per record. */
  readonly direct: number | undefined;
}

interface DrawBoundsInput {
  readonly decoration: boolean;
  readonly resource: ThreeHostResource | undefined;
  readonly geometry: DrawGeometry;
  /** A caller material pads the bound by its declared `boundsPadding`, or opts every draw out of culling. */
  readonly material: ThreeResolvedMaterialBinding | undefined;
  readonly buffers: ReadonlyMap<ThreeBufferBindingId, RetainedBuffer>;
  readonly placementTable: RetainedBuffer | undefined;
  readonly transform: TransformRealization;
  readonly transformTable: THREE.StorageInstancedBufferAttribute;
  readonly glyphStorage: Readonly<{ transforms: THREE.StorageInstancedBufferAttribute }> | undefined;
  readonly transforms: DrawMembers['transforms'];
}

/**
 * Where a built-in draw's quads come from, or undefined when the draw is never culled: a material declared with
 * `frustumCulled: false`, a raster program this package did not write (its record layout is its own), or supplied
 * glyph geometry. Bitmap and decoration quads are drawn exactly; pixel snapping rounds each projected corner to the
 * nearest pixel edge, which never brings a quad that lies outside a frustum plane inside it. An MSDF quad never leaves
 * its atlas cell, whatever its outline width, shadow offset or trim. A caller material's vertex stage is trusted to
 * move no vertex further than its declared `boundsPadding`.
 */
export function drawBoundsSource(input: DrawBoundsInput): DrawBoundsSource | undefined {
  const material = input.material?.material;
  if (material?.frustumCulled === false || input.geometry.kind !== 'synthetic-quad') return undefined;
  const { buffers, resource } = input;
  const lanes = (id: ThreeBufferBindingId, lane: number): RecordLanes => ({ buffer: buffers.get(id)!, lane });
  const placement = (slot: RecordLanes) => ({ slot, table: input.placementTable! });
  const shared = {
    ...(input.transform.kind === 'indexed'
      ? { indexed: { indices: input.transform.indices, table: input.transformTable } }
      : {}),
    ...(input.glyphStorage === undefined ? {} : { glyphTransforms: input.glyphStorage.transforms }),
    padding: material?.boundsPadding ?? 0,
    members: {
      transforms: input.transforms,
      direct: input.transform.kind === 'direct' ? input.transform.transformId : undefined,
    },
  };
  if (input.decoration) {
    const rect = decorationSchema.buffers.rect.id;
    return { origin: lanes(rect, 0), size: lanes(rect, 2), screenFringe: false, ...shared };
  }
  const slot = lanes(threeSystemBuffers.placementSlot.id, 0);
  if (resource?.format === bitmap.id) {
    return {
      origin: lanes(bitmapSchema.buffers.origin.id, 0),
      size: lanes(bitmapSchema.buffers.size.id, 0),
      placement: placement(slot),
      screenFringe: false,
      ...shared,
    };
  }
  if (resource?.format === msdf.id) {
    const rect = msdfSchema.buffers.rect.id;
    return { origin: lanes(rect, 0), size: lanes(rect, 2), placement: placement(slot), screenFringe: false, ...shared };
  }
  if (resource?.format === slug.id) {
    const rect = slugSchema.buffers.rect.id;
    return {
      origin: lanes(rect, 0),
      size: lanes(rect, 2),
      // Slug carries its placement slot in the second lane of its glyph buffer.
      placement: placement(lanes(slugSchema.buffers.glyph.id, 1)),
      screenFringe: true,
      ...shared,
    };
  }
  return undefined;
}

const emptySphere = Object.freeze(new THREE.Sphere(new THREE.Vector3(), -Infinity));
/** Inside every frustum: `Sphere.applyMatrix4` keeps an infinite radius infinite, or NaN under a zero scale. */
const unboundedSphere = Object.freeze(new THREE.Sphere(new THREE.Vector3(), Infinity));

/**
 * A glyph or decoration draw whose frustum test reads a conservative bound of every quad it currently draws.
 *
 * Three's frustum test reads `boundingSphere` from the object before falling back to its geometry, so the bound lives
 * on the draw and the geometry keeps the unit quad Three sorts by. The bound is cached: a static draw costs one
 * version comparison per buffer per test, and after a publication only a draw whose own records it wrote, moved or
 * resized measures them again (see {@link DrawBounds}). A draw that places a record of an object opted out with
 * `frustumCulled = false` reports an unbounded sphere without measuring, so a batch with one such member is drawn
 * whole.
 */
export class GlyphDraw extends THREE.Mesh {
  #bounds: DrawBounds | undefined;

  /** `source` undefined leaves the draw unculled: see {@link drawBoundsSource}. */
  constructor(geometry?: THREE.BufferGeometry, material?: THREE.Material, source?: DrawBoundsSource) {
    super(geometry, material);
    this.#bounds = source === undefined ? undefined : new DrawBounds(source);
    this.frustumCulled = source !== undefined;
  }

  /** Draw-local bound of every quad this draw currently places; read by Three's frustum test. */
  get boundingSphere(): THREE.Sphere | undefined {
    return this.#bounds?.sphere(this);
  }

  /**
   * Three copies `transparent` from a caster to its shadow material and then draws a transparent double-sided
   * material twice, back faces and then front faces. Text quads are coplanar, so one pass with culling off writes
   * the same depths in half the draws and still casts when lit from behind. The flag is read from the shadow
   * material Three hands every caster, so it is raised for this draw alone.
   */
  override onBeforeShadow(
    _renderer: unknown,
    _scene: unknown,
    _camera: unknown,
    _shadowCamera: unknown,
    _geometry: unknown,
    depthMaterial: THREE.Material,
  ): void {
    depthMaterial.forceSinglePass = true;
  }

  /** Three creates its shadow materials with the flag clear and never sets it, so clearing it restores them. */
  override onAfterShadow(
    _renderer: unknown,
    _scene: unknown,
    _camera: unknown,
    _shadowCamera: unknown,
    _geometry: unknown,
    depthMaterial: THREE.Material,
  ): void {
    depthMaterial.forceSinglePass = false;
  }

  /** A clone draws the same records from the same geometry, so it keeps the bound or stays unculled with it. */
  override copy(source: this, recursive?: boolean): this {
    super.copy(source, recursive);
    if (source instanceof GlyphDraw) this.#bounds = source.#bounds;
    this.frustumCulled = source.frustumCulled && this.#bounds !== undefined;
    return this;
  }
}

/**
 * The cached bound of one draw and what it was measured from.
 *
 * The record buffers are shared by every draw of a root, so a publication bumps their versions for all of them. A
 * draw whose run kept its start and count measures again only when a publication wrote inside the bytes of that run,
 * which each retained buffer logs ({@link unwrittenSince}), or changed a placement entry its records name, which it
 * compares by value. A run that moved or resized always measures again: a length-changing edit rewrites every later
 * record, and nothing a publication carries says the records now at the new offset are the ones measured at the old.
 */
class DrawBounds {
  // Declared in the order they are needed: what every frustum test reads, then what a measurement writes, then the
  // member opt-out, read only once some object has opted out. A steady draw touches the least of the object it can.
  readonly #source: DrawBoundsSource;
  /** Every attribute the measurement reads: the record buffers', then the placement table's, then the matrices. */
  readonly #attributes: readonly THREE.BufferAttribute[];
  /** The version each of those attributes was last seen at. */
  readonly #versions: Int32Array;
  // Exact indexed inputs of the last measurement. A rewritten tail can move a run or substitute another
  // draw's records. Neither an equal count nor the shift itself proves these inputs survived.
  #snapshot: Float32Array | undefined;
  #recordStart = -1;
  #recordCount = -1;
  /** The records changed since they were measured: an opted-out draw defers the measurement. */
  #unmeasured = true;
  /** The record boxes changed since the draw box was built from them. */
  #boxStale = true;
  #tableVersion = -1;
  #empty = true;
  /** The draw matrix's linear part the sphere was fitted under; translation moves a sphere exactly. */
  readonly #linear = new Float64Array(9).fill(Number.NaN);
  readonly #sphere = new THREE.Sphere();
  readonly #box = new THREE.Box3();
  /** Six scalars (min xyz, max xyz) per transform identity when indexed, else one for the whole draw. */
  readonly #recordBoxes = new Map<number, Float64Array>();
  /** Every box a measurement has needed; the first `#boxesUsed` are the current measurement's, in the map above. */
  readonly #boxPool: Float64Array[] = [];
  #boxesUsed = 0;
  /** `slot, x, y` for each placement entry the measured records name, as the measurement read it. */
  readonly #placements: number[] = [];
  #placementsLength = 0;
  /** The retained buffers read per record, in the order their attributes lead {@link #attributes}. */
  readonly #recordBuffers: readonly RetainedBuffer[];
  readonly #corner = new THREE.Vector3();
  /** The transform table and opt-out generation the member opt-out was read under. */
  #memberTransforms: ReadonlyMap<number, THREE.Object3D> | undefined;
  #memberGeneration = -1;
  #optedOut = false;
  /** The opt-out was read from the records the draw places now. */
  #membersCurrent = false;
  /** The object a direct draw's one transform named when its opt-out was read. */
  #directMember: THREE.Object3D | undefined;

  constructor(source: DrawBoundsSource) {
    this.#source = source;
    const buffers = [source.origin.buffer, source.size.buffer];
    if (source.placement !== undefined) buffers.push(source.placement.slot.buffer);
    if (source.indexed !== undefined) buffers.push(source.indexed.indices);
    this.#recordBuffers = [...new Set(buffers)];
    const attributes: THREE.BufferAttribute[] = this.#recordBuffers.map((buffer) => buffer.attribute);
    if (source.placement !== undefined) attributes.push(source.placement.table.attribute);
    if (source.glyphTransforms !== undefined) attributes.push(source.glyphTransforms);
    this.#attributes = attributes;
    this.#versions = new Int32Array(attributes.length).fill(-1);
  }

  sphere(draw: THREE.Mesh): THREE.Sphere {
    const start = (draw.userData.pmndrsGlyphRunStart as number | undefined) ?? 0;
    const count = (draw.geometry as THREE.InstancedBufferGeometry).instanceCount;
    const moved = start !== this.#recordStart || count !== this.#recordCount;
    if (moved || !this.#versionsCurrent()) this.#observeRecords(start, count, moved);
    // An opted-out draw is never tested against its bound, so nothing below is brought up to date for it; every
    // change stays pending in the state it was observed into until the draw opts back in.
    if (this.#observeOptOut()) return unboundedSphere;
    if (this.#unmeasured) this.#measureRecords(this.#recordStart, this.#recordCount);
    const table = this.#source.indexed?.table;
    const boxChanged = this.#boxStale || (table !== undefined && table.version !== this.#tableVersion);
    if (boxChanged) this.#buildBox(table);
    if (this.#empty) return emptySphere;
    if (observeLinearPart(draw.matrixWorld.elements, this.#linear) || boxChanged) this.#fitSphere(draw.matrixWorld);
    return this.#sphere;
  }

  /** Whether every attribute the measurement reads is at the version the last test saw: all a steady draw pays. */
  #versionsCurrent(): boolean {
    const attributes = this.#attributes;
    const versions = this.#versions;
    for (let index = 0; index < attributes.length; index += 1) {
      if (versions[index] !== attributes[index]!.version) return false;
    }
    return true;
  }

  /**
   * Acknowledges each version. Unless an indexed run matches exactly, remeasure when it moved or resized
   * (`changed`), or when since the last test a publication wrote inside the run's bytes or changed a placement
   * entry its records name, or a detached `Glyphs` wrote a matrix (it writes them itself, one record at a time,
   * with no log of which).
   */
  #observeRecords(start: number, count: number, changed: boolean): void {
    const attributes = this.#attributes;
    const versions = this.#versions;
    const buffers = this.#recordBuffers;
    let index = 0;
    for (; index < buffers.length; index += 1) {
      const version = attributes[index]!.version;
      const seen = versions[index]!;
      if (seen === version) continue;
      versions[index] = version;
      if (changed) continue;
      const buffer = buffers[index]!;
      const recordBytes = buffer.vectorWidth * buffer.array.BYTES_PER_ELEMENT;
      changed = !unwrittenSince(buffer, seen, start * recordBytes, (start + count) * recordBytes);
    }
    const { placement } = this.#source;
    if (placement !== undefined) {
      if (versions[index] !== attributes[index]!.version) {
        versions[index] = attributes[index]!.version;
        changed ||= this.#placementsChanged(placement.table.array);
      }
      index += 1;
    }
    if (index < attributes.length && versions[index] !== attributes[index]!.version) {
      versions[index] = attributes[index]!.version;
      changed = true;
    }
    if (!changed) return;
    if (!this.#unmeasured && count === this.#recordCount && this.#matches(start, count)) {
      this.#recordStart = start;
      return;
    }
    this.#recordStart = start;
    this.#recordCount = count;
    this.#unmeasured = true;
    this.#membersCurrent = false;
  }

  #matches(start: number, count: number): boolean {
    const saved = this.#snapshot;
    const { origin, size, indexed, placement } = this.#source;
    if (saved === undefined || indexed === undefined) return false;
    const slot = placement?.slot;
    for (let record = start, i = 0; record < start + count; record += 1, i += 6) {
      const xy = record * origin.buffer.vectorWidth + origin.lane;
      const wh = record * size.buffer.vectorWidth + size.lane;
      if (
        indexed.indices.array[record] !== saved[i] ||
        origin.buffer.array[xy] !== saved[i + 1] ||
        origin.buffer.array[xy + 1] !== saved[i + 2] ||
        size.buffer.array[wh] !== saved[i + 3] ||
        size.buffer.array[wh + 1] !== saved[i + 4] ||
        (slot !== undefined && slot.buffer.array[record * slot.buffer.vectorWidth + slot.lane] !== saved[i + 5])
      ) {
        return false;
      }
    }
    return placement === undefined || !this.#placementsChanged(placement.table.array);
  }

  /** Whether any placement entry the measured records name no longer holds the offset they were measured with. */
  #placementsChanged(table: RetainedBuffer['array']): boolean {
    const placements = this.#placements;
    for (let index = 0; index < this.#placementsLength; index += 3) {
      const offset = placements[index]! * 2;
      if (table[offset] !== placements[index + 1] || table[offset + 1] !== placements[index + 2]) return true;
    }
    return false;
  }

  /** Re-reads whether any member opts out when the records, the transform table or some scope's flag changed. */
  #observeOptOut(): boolean {
    if (!cullingOptOutObserved()) return false;
    const { members } = this.#source;
    const transforms = members.transforms();
    const generation = cullingGeneration();
    const sameScopes = transforms === this.#memberTransforms && generation === this.#memberGeneration;
    if (members.direct !== undefined) {
      // One member, whatever its records are; a publication's new table usually still names the same object.
      if (sameScopes) return this.#optedOut;
      const member = transforms.get(members.direct);
      const unchanged = member === this.#directMember && generation === this.#memberGeneration;
      this.#memberTransforms = transforms;
      this.#memberGeneration = generation;
      this.#directMember = member;
      if (!unchanged) this.#optedOut = optsOutOfCulling(member);
      return this.#optedOut;
    }
    if (this.#membersCurrent && sameScopes) return this.#optedOut;
    this.#memberTransforms = transforms;
    this.#memberGeneration = generation;
    this.#membersCurrent = true;
    let optedOut = false;
    if (this.#unmeasured) optedOut = this.#someRecordOptsOut(transforms);
    else {
      for (const transform of this.#recordBoxes.keys()) {
        if (!optsOutOfCulling(transforms.get(transform))) continue;
        optedOut = true;
        break;
      }
    }
    this.#optedOut = optedOut;
    return optedOut;
  }

  /** The member opt-out of an indexed draw whose records are not measured: read from their transform indices. */
  #someRecordOptsOut(transforms: ReadonlyMap<number, THREE.Object3D>): boolean {
    const indices = this.#source.indexed!.indices.array;
    const end = this.#recordStart + this.#recordCount;
    let transform = -1;
    for (let record = this.#recordStart; record < end; record += 1) {
      const recordTransform = indices[record]!;
      if (recordTransform === transform) continue;
      transform = recordTransform;
      if (optsOutOfCulling(transforms.get(transform))) return true;
    }
    return false;
  }

  /** Rebuilds the draw-local box from the record boxes, placed by the transform table when indexed. */
  #buildBox(table: THREE.StorageInstancedBufferAttribute | undefined): void {
    this.#boxStale = false;
    if (table !== undefined) {
      this.#tableVersion = table.version;
      this.#composeTransforms(table.array as Float32Array);
    } else {
      const box = this.#recordBoxes.get(0);
      if (box === undefined) this.#box.makeEmpty();
      else {
        this.#box.min.set(box[0]!, box[1]!, box[2]!);
        this.#box.max.set(box[3]!, box[4]!, box[5]!);
      }
    }
    this.#empty = this.#box.isEmpty();
    if (!this.#empty && this.#source.padding !== 0) this.#box.expandByScalar(this.#source.padding);
  }

  /**
   * Three moves a bound with `Sphere.applyMatrix4`, which scales the radius by the longest matrix column. Under shear
   * (a rotation inside a non-uniform scale) a box corner can move further than that, so the local radius is the
   * furthest corner's world distance divided by the same column length: the world sphere Three tests then contains the
   * world box exactly.
   */
  #fitSphere(matrixWorld: THREE.Matrix4): void {
    const box = this.#box;
    box.getCenter(this.#sphere.center);
    const scale = matrixWorld.getMaxScaleOnAxis();
    const m = matrixWorld.elements;
    const halfX = (box.max.x - box.min.x) / 2;
    const halfY = (box.max.y - box.min.y) / 2;
    const halfZ = (box.max.z - box.min.z) / 2;
    let furthest = 0;
    for (let corner = 0; corner < 8; corner += 1) {
      const x = corner & 1 ? halfX : -halfX;
      const y = corner & 2 ? halfY : -halfY;
      const z = corner & 4 ? halfZ : -halfZ;
      const worldX = m[0]! * x + m[4]! * y + m[8]! * z;
      const worldY = m[1]! * x + m[5]! * y + m[9]! * z;
      const worldZ = m[2]! * x + m[6]! * y + m[10]! * z;
      furthest = Math.max(furthest, worldX * worldX + worldY * worldY + worldZ * worldZ);
    }
    // A singular draw matrix collapses every corner onto the centre.
    this.#sphere.radius = scale === 0 ? Math.hypot(halfX, halfY, halfZ) : Math.sqrt(furthest) / scale;
  }

  /** Unions every record's quad, in draw-local space or, when indexed, per transform identity. */
  #measureRecords(start: number, count: number): void {
    const { origin, size, placement, screenFringe, indexed, glyphTransforms } = this.#source;
    const originArray = origin.buffer.array;
    const originStride = origin.buffer.vectorWidth;
    const originLane = origin.lane;
    const sizeArray = size.buffer.array;
    const sizeStride = size.buffer.vectorWidth;
    const sizeLane = size.lane;
    const slotArray = placement?.slot.buffer.array;
    const slotStride = placement?.slot.buffer.vectorWidth ?? 0;
    const slotLane = placement?.slot.lane ?? 0;
    const tableArray = placement?.table.array;
    const indices = indexed?.indices.array;
    const matrices = glyphTransforms?.array as Float32Array | undefined;
    if (
      indices !== undefined &&
      matrices === undefined &&
      originArray instanceof Float32Array &&
      sizeArray instanceof Float32Array &&
      (this.#snapshot?.length ?? 0) < count * 6
    ) {
      this.#snapshot = new Float32Array(count * 6);
    }
    const saved = this.#snapshot;
    this.#recordBoxes.clear();
    this.#boxesUsed = 0;
    this.#unmeasured = false;
    this.#boxStale = true;
    // Rewritten in place: truncating the array would allocate its storage again on every measurement.
    const placements = this.#placements;
    let placementsLength = 0;
    let placed = -1;
    // The extent of the current run of records sharing one transform, in paragraph space (y down).
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    let transform = -1;
    for (let record = start; record < start + count; record += 1) {
      const recordTransform = indices === undefined ? 0 : indices[record]!;
      if (recordTransform !== transform) {
        if (transform !== -1) this.#unionQuadExtent(transform, left, top, right, bottom);
        transform = recordTransform;
        left = top = Infinity;
        right = bottom = -Infinity;
      }
      const originOffset = record * originStride + originLane;
      const sizeOffset = record * sizeStride + sizeLane;
      let x = originArray[originOffset]!;
      let y = originArray[originOffset + 1]!;
      const width = sizeArray[sizeOffset]!;
      const height = sizeArray[sizeOffset + 1]!;
      if (saved !== undefined) {
        const i = (record - start) * 6;
        // Large integer IDs that round in a float must never match a different ID.
        saved[i] = recordTransform <= 16_777_216 ? recordTransform : Number.NaN;
        saved[i + 1] = x;
        saved[i + 2] = y;
        saved[i + 3] = width;
        saved[i + 4] = height;
        const slot = slotArray?.[record * slotStride + slotLane] ?? 0;
        saved[i + 5] = slot <= 16_777_216 ? slot : Number.NaN;
      }
      if (slotArray !== undefined && tableArray !== undefined) {
        const slot = slotArray[record * slotStride + slotLane]!;
        const offsetX = tableArray[slot * 2]!;
        const offsetY = tableArray[slot * 2 + 1]!;
        // Neighbouring records mostly share a slot, so remembering each change of slot remembers every entry read.
        if (slot !== placed) {
          placed = slot;
          placements[placementsLength] = slot;
          placements[placementsLength + 1] = offsetX;
          placements[placementsLength + 2] = offsetY;
          placementsLength += 3;
        }
        x += offsetX;
        y += offsetY;
      }
      // Shaders place `origin + corner * size` for corners in [0, 1].
      let x0 = x;
      let x1 = x + width;
      if (x1 < x0) {
        x0 = x1;
        x1 = x;
      }
      let y0 = y;
      let y1 = y + height;
      if (y1 < y0) {
        y0 = y1;
        y1 = y;
      }
      if (screenFringe) {
        const pad = Math.max(x1 - x0, y1 - y0);
        x0 -= pad;
        x1 += pad;
        y0 -= pad;
        y1 += pad;
      }
      if (matrices !== undefined) {
        this.#unionTransformedQuad(transform, matrices, record * 16, x0, y0, x1, y1);
        continue;
      }
      // Comparisons skip a NaN corner, which the GPU discards with its triangle.
      if (x0 < left) left = x0;
      if (y0 < top) top = y0;
      if (x1 > right) right = x1;
      if (y1 > bottom) bottom = y1;
    }
    if (transform !== -1) this.#unionQuadExtent(transform, left, top, right, bottom);
    this.#placementsLength = placementsLength;
  }

  /**
   * The box of one transform identity in this measurement, empty when first asked for. Boxes are kept between
   * measurements: allocating one per transform each time costs more than measuring a short run.
   */
  #transformBox(transform: number): Float64Array {
    let box = this.#recordBoxes.get(transform);
    if (box === undefined) {
      const pool = this.#boxPool;
      const used = this.#boxesUsed;
      box = used < pool.length ? pool[used]! : (pool[used] = new Float64Array(6));
      this.#boxesUsed = used + 1;
      box[0] = box[1] = box[2] = Infinity;
      box[3] = box[4] = box[5] = -Infinity;
      this.#recordBoxes.set(transform, box);
    }
    return box;
  }

  /** Unions one paragraph-space extent (y down) into a transform's draw-local box; shaders negate y. */
  #unionQuadExtent(transform: number, left: number, top: number, right: number, bottom: number): void {
    if (!(left <= right)) return;
    const box = this.#transformBox(transform);
    expandBox(box, left, -bottom, 0);
    expandBox(box, right, -top, 0);
  }

  /** Unions the four corners of one quad placed by its detached glyph matrix. */
  #unionTransformedQuad(
    transform: number,
    matrices: Float32Array,
    offset: number,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
  ): void {
    const box = this.#transformBox(transform);
    for (let corner = 0; corner < 4; corner += 1) {
      const x = (corner & 1) === 0 ? x0 : x1;
      const y = -((corner & 2) === 0 ? y0 : y1);
      expandBox(
        box,
        matrices[offset]! * x + matrices[offset + 4]! * y + matrices[offset + 12]!,
        matrices[offset + 1]! * x + matrices[offset + 5]! * y + matrices[offset + 13]!,
        matrices[offset + 2]! * x + matrices[offset + 6]! * y + matrices[offset + 14]!,
      );
    }
  }

  /** Places each transform identity's box with its current table row; a hidden (zero) row draws nothing. */
  #composeTransforms(table: Float32Array): void {
    const box = this.#box.makeEmpty();
    const corner = this.#corner;
    for (const [transform, local] of this.#recordBoxes) {
      const offset = transform * 16;
      if (zeroRow(table, offset)) continue;
      for (let index = 0; index < 8; index += 1) {
        const x = local[(index & 1) === 0 ? 0 : 3]!;
        const y = local[(index & 2) === 0 ? 1 : 4]!;
        const z = local[(index & 4) === 0 ? 2 : 5]!;
        corner.set(
          table[offset]! * x + table[offset + 4]! * y + table[offset + 8]! * z + table[offset + 12]!,
          table[offset + 1]! * x + table[offset + 5]! * y + table[offset + 9]! * z + table[offset + 13]!,
          table[offset + 2]! * x + table[offset + 6]! * y + table[offset + 10]! * z + table[offset + 14]!,
        );
        box.expandByPoint(corner);
      }
    }
  }
}

function expandBox(box: Float64Array, x: number, y: number, z: number): void {
  if (x < box[0]!) box[0] = x;
  if (y < box[1]!) box[1] = y;
  if (z < box[2]!) box[2] = z;
  if (x > box[3]!) box[3] = x;
  if (y > box[4]!) box[4] = y;
  if (z > box[5]!) box[5] = z;
}

/** Copies the upper 3x3 of a column-major matrix into `observed`, reporting whether it changed. */
function observeLinearPart(elements: readonly number[], observed: Float64Array): boolean {
  let changed = false;
  for (let column = 0; column < 3; column += 1) {
    for (let row = 0; row < 3; row += 1) {
      const value = elements[column * 4 + row]!;
      const index = column * 3 + row;
      if (observed[index] === value) continue;
      observed[index] = value;
      changed = true;
    }
  }
  return changed;
}

/** Whether a row is the hidden encoding: zero apart from the component that holds its text's shadow flags. */
function zeroRow(table: Float32Array, offset: number): boolean {
  for (let index = 0; index < 16; index += 1) {
    if (index !== SHADOW_FLAGS_COMPONENT && table[offset + index] !== 0) return false;
  }
  return true;
}
