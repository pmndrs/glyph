/// <reference types="@webgpu/types" />
import type { TgpuBindGroup, TgpuRenderPass } from 'typegpu';
import type { CodecBufferId, GlyphBufferInput, GlyphDrawBuffers, GlyphDrawInput, GlyphOwned } from '../../index.js';
import type { TypeGpuConfigOptions } from '../config.js';
import { decorationResource } from './decoration.js';
import {
  placementRowFloats,
  Viewport,
  type BatchDrawBinding,
  type TextLanes,
  type TypeGpuResource,
} from './pipeline.js';
import { TYPEGPU_PLACEMENT_SLOT_BUFFER_ID, TYPEGPU_TRANSFORM_INDEX_BUFFER_ID } from './codec.js';
import { LANES_READ_ON_CPU } from './resources.js';

/**
 * The material a text constructed with `pixelSnapping: true` hands the core, so its draws arrive apart from unsnapped
 * ones; an unsnapped text has no material.
 */
export const pixelSnappedMaterial: object = Object.freeze({ pixelSnapping: true });

/**
 * A Text's offset in logical pixels (its position plus anchor), held on the CPU. The renderer uploads offsets written
 * since the last draw when it next draws, so a move needs no shape() and costs one 8-byte write.
 */
export class TypeGpuTransform {
  x = 0;
  y = 0;
  /** @internal Its place in the root's transform table, while the root draws its text. */
  index: number | undefined;
  /** The write path text.ts uses. */
  readonly position: { write(value: readonly [number, number]): void };
  constructor(changed: (transform: TypeGpuTransform) => void) {
    this.position = {
      write: (value) => {
        this.x = value[0];
        this.y = value[1];
        changed(this);
      },
    };
  }
}

/** One lane of glyph rows, or the root's placement table, on the GPU. */
export interface TypeGpuBuffer extends GlyphOwned {
  readonly gpu: GPUBuffer;
  /** A copy of the rows, for a lane whose contents decide on the CPU what a draw needs, such as its glyphs. */
  readonly bytes?: Uint8Array;
  /** The floats of a placement row as it is written, when the shaders read rows of another width. */
  readonly publishedRowFloats?: number;
}

/** What the TypeGPU parts draw: one stretch of rows. Neighbours that bind the same are recorded as one draw call. */
export interface TypeGpuDrawRange extends GlyphOwned {
  readonly input: GlyphDrawInput<TypeGpuResource, TypeGpuBuffer, object, TypeGpuTransform>;
}

interface DrawCall {
  readonly binding: BatchDrawBinding;
  readonly variant: number;
  readonly pixelSnapping: boolean;
  readonly first: number;
  count: number;
}

const TRANSFORM_ROW_BYTES = 8;
/** Up to this many moved texts are uploaded one by one, more of them as the one range that holds them all. */
const SINGLE_UPLOADS = 16;

/** What one TypeGPU root holds between draws, and the first argument of its device parts. */
export class TypeGpuHost {
  readonly options: TypeGpuConfigOptions;
  readonly #decorations: TypeGpuResource<TextLanes>;
  readonly #viewport: Viewport;
  #draws: readonly TypeGpuDrawRange[] = [];
  #calls: readonly DrawCall[] = [];
  #callsChanged = false;
  /** The variant each range was last found to need, and the bindings it was read through. */
  #variants = new WeakMap<TypeGpuDrawRange, Readonly<{ binding: BatchDrawBinding; variant: number }>>();
  /** The bindings that ranges over the same buffers share, by what they draw with. */
  #bindings = new WeakMap<GlyphDrawBuffers<TypeGpuBuffer>, Map<object, BatchDrawBinding>>();
  /** Lanes with a CPU copy that were written since the last publication. */
  readonly #written = new Set<Uint8Array>();
  #table: GPUBuffer;
  #offsets = new Float32Array(32);
  #tableRows = 0;
  readonly #moved = new Set<TypeGpuTransform>();
  #disposed = false;

  constructor(options: TypeGpuConfigOptions) {
    this.options = options;
    this.#decorations = decorationResource(options);
    this.#viewport = new Viewport(options.root);
    this.#table = this.#createTable(this.#offsets.byteLength);
  }

  createBuffer({ declaration, byteLength, vectorWidth }: GlyphBufferInput): TypeGpuBuffer {
    const rowFloats = placementRowFloats(this.options);
    // The engine decides the width of a placement row by its programs, and the shaders by `glyphInfo`.
    const resized = declaration.kind === 'placement' && vectorWidth !== rowFloats;
    // A vertex stage indexes the placement table, the placement slots and the transform indices itself. It steps
    // through every other lane.
    const indexed =
      declaration.kind === 'placement' ||
      declaration.value.id === TYPEGPU_PLACEMENT_SLOT_BUFFER_ID ||
      declaration.value.id === TYPEGPU_TRANSFORM_INDEX_BUFFER_ID;
    const gpu = this.options.root.device.createBuffer({
      size: Math.max(4, resized ? (byteLength / vectorWidth) * rowFloats : byteLength),
      usage: (indexed ? GPUBufferUsage.STORAGE : GPUBufferUsage.VERTEX) | GPUBufferUsage.COPY_DST,
    });
    const dispose = (): void => gpu.destroy();
    if (resized) return { gpu, publishedRowFloats: vectorWidth, dispose };
    return declaration.kind === 'codec' && LANES_READ_ON_CPU.has(declaration.value.id)
      ? { gpu, bytes: new Uint8Array(byteLength), dispose }
      : { gpu, dispose };
  }

  write({ gpu, bytes: copy, publishedRowFloats }: TypeGpuBuffer, byteOffset: number, bytes: Uint8Array): void {
    if (publishedRowFloats !== undefined) {
      this.#writePlacements(gpu, byteOffset, bytes, publishedRowFloats);
      return;
    }
    this.options.root.device.queue.writeBuffer(gpu, byteOffset, bytes as Uint8Array<ArrayBuffer>);
    if (copy === undefined) return;
    copy.set(bytes, byteOffset);
    this.#written.add(copy);
  }

  /** Writes whole placement rows in the width that the shaders read; a count they read and nobody sent is zero. */
  #writePlacements(gpu: GPUBuffer, byteOffset: number, bytes: Uint8Array, published: number): void {
    const rowFloats = placementRowFloats(this.options);
    const source = new Float32Array(bytes.slice().buffer);
    const rows = new Float32Array((source.length / published) * rowFloats);
    for (let from = 0, to = 0; from < source.length; from += published, to += rowFloats) {
      rows.set(source.subarray(from, from + Math.min(published, rowFloats)), to);
    }
    this.options.root.device.queue.writeBuffer(gpu, (byteOffset / published) * rowFloats, rows);
  }

  order(draws: readonly TypeGpuDrawRange[]): void {
    this.#draws = draws;
    this.#calls = [];
    this.#callsChanged = true;
  }

  /** Gives the transform a row of the table, or takes it away. */
  place(transform: TypeGpuTransform, index: number | undefined): void {
    transform.index = index;
    if (index === undefined) this.#moved.delete(transform);
    else {
      this.#tableRows = Math.max(this.#tableRows, index + 1);
      this.#moved.add(transform);
    }
  }

  /** What every TypeGpuTransform of this root reports a move to. */
  readonly transformChanged = (transform: TypeGpuTransform): void => {
    if (transform.index !== undefined) this.#moved.add(transform);
  };

  /** Merges ranges into draw calls and loads the glyphs that the publication's rows draw. */
  finish(): void {
    if (this.#tableRows * 2 > this.#offsets.length) this.#growTable();
    if (this.#callsChanged || this.#written.size !== 0) this.#calls = this.#mergeCalls();
    this.#callsChanged = false;
    this.#written.clear();
  }

  draw(
    pass: TgpuRenderPass | GPURenderPassEncoder,
    width: number,
    height: number,
    bindGroups: readonly TgpuBindGroup[],
  ): void {
    if (this.#disposed) throw new Error('TypeGPU root is disposed');
    this.#viewport.resize(width, height);
    this.#uploadMoved();
    for (const { binding, variant, first, count, pixelSnapping } of this.#calls) {
      binding.draw(pass, bindGroups, variant, first, count, pixelSnapping);
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#draws = [];
    this.#calls = [];
    this.#moved.clear();
    this.#table.destroy();
    this.#viewport.dispose();
  }

  /** Consecutive ranges over the same bindings, variant and snapping whose rows touch become one instanced draw. */
  #mergeCalls(): DrawCall[] {
    const calls: DrawCall[] = [];
    let last: DrawCall | undefined;
    for (const draw of this.#draws) {
      const { start, count, material } = draw.input;
      const binding = this.#bind(draw.input);
      let found = this.#variants.get(draw);
      if (found?.binding !== binding || binding.watchedLanes.some((lane) => this.#written.has(lane))) {
        found = { binding, variant: binding.variant(start, count) };
        this.#variants.set(draw, found);
      }
      const { variant } = found;
      const pixelSnapping = material === pixelSnappedMaterial;
      if (
        last?.binding === binding &&
        last.variant === variant &&
        last.pixelSnapping === pixelSnapping &&
        last.first + last.count === start
      ) {
        last.count += count;
        continue;
      }
      last = { binding, variant, pixelSnapping, first: start, count };
      calls.push(last);
    }
    return calls;
  }

  #bind({ resource, buffers }: TypeGpuDrawRange['input']): BatchDrawBinding {
    let shared = this.#bindings.get(buffers);
    if (shared === undefined) this.#bindings.set(buffers, (shared = new Map()));
    const owner = resource ?? this.#decorations;
    let binding = shared.get(owner);
    if (binding !== undefined) return binding;
    const gpu = new Map<CodecBufferId, GPUBuffer>();
    const bytes = new Map<CodecBufferId, Uint8Array>();
    for (const [id, lane] of buffers.lanes) {
      gpu.set(id, lane.gpu);
      if (lane.bytes !== undefined) bytes.set(id, lane.bytes);
    }
    const lanes: TextLanes = { buffers: gpu, bytes, transformTable: this.#table, viewport: this.#viewport.uniform };
    if (resource === undefined) binding = this.#decorations.bind(lanes);
    else {
      if (buffers.placements === undefined)
        throw new Error('TypeGPU glyph draw is missing its session placement table');
      binding = resource.bind({ ...lanes, placementTable: buffers.placements.gpu });
    }
    shared.set(owner, binding);
    return binding;
  }

  #createTable(size: number): GPUBuffer {
    return this.options.root.device.createBuffer({
      size,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
  }

  #growTable(): void {
    const previous = this.#offsets;
    const offsets = new Float32Array(Math.max(this.#tableRows * 2, previous.length * 2));
    offsets.set(previous);
    const table = this.#createTable(offsets.byteLength);
    this.#table.destroy();
    this.#table = table;
    this.#offsets = offsets;
    this.options.root.device.queue.writeBuffer(table, 0, previous);
    // Every binding names the table.
    this.#bindings = new WeakMap();
    this.#callsChanged = true;
  }

  #uploadMoved(): void {
    if (this.#moved.size === 0) return;
    let low = Infinity;
    let high = 0;
    for (const { index, x, y } of this.#moved) {
      this.#offsets.set([x, y], index! * 2);
      low = Math.min(low, index!);
      high = Math.max(high, index! + 1);
    }
    if (this.#moved.size > SINGLE_UPLOADS) this.#uploadOffsets(low, high);
    else for (const { index } of this.#moved) this.#uploadOffsets(index!, index! + 1);
    this.#moved.clear();
  }

  #uploadOffsets(start: number, end: number): void {
    const rows = this.#offsets.subarray(start * 2, end * 2);
    this.options.root.device.queue.writeBuffer(this.#table, start * TRANSFORM_ROW_BYTES, rows);
  }
}
