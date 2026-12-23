/** GPU storage that follows data growing on the CPU. */
/// <reference types="@webgpu/types" />
import type { TgpuRoot } from 'typegpu';

import { type AtlasGrid, SHAPE_ATLAS_WIDTH } from '../../shape/atlas.js';

/** A buffer replaced by one twice as large when it is outgrown. */
export class GrowingBuffer {
  gpu: GPUBuffer;
  readonly #root: TgpuRoot;

  constructor(root: TgpuRoot, bytes: number) {
    this.#root = root;
    this.gpu = this.#create(bytes);
  }

  /** Makes room for `bytes`; true when that took a new, empty buffer. */
  reserve(bytes: number): boolean {
    if (bytes <= this.gpu.size) return false;
    // Left to the garbage collector: a draw recorded before this one may still read it when its commands are submitted.
    this.gpu = this.#create(Math.max(bytes, this.gpu.size * 2));
    return true;
  }

  write(data: Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>, start: number, end: number): void {
    if (end > start) this.#root.device.queue.writeBuffer(this.gpu, start * 4, data, start, end - start);
  }

  #create(size: number): GPUBuffer {
    return this.#root.device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  }
}

type Grid = Pick<AtlasGrid<Uint32Array<ArrayBuffer>>, 'data' | 'lines' | 'used' | 'words'>;

/** An atlas grid as a texture, replaced by a taller one when the grid has grown. */
export class GridTexture {
  /** Whether the last write took a new texture, so that what was bound to the old view is bound again. */
  replaced = false;
  readonly #root: TgpuRoot;
  readonly #format: 'r32uint' | 'rgba32uint';
  #texture: GPUTexture | undefined;
  #view: GPUTextureView | undefined;

  constructor(root: TgpuRoot, format: 'r32uint' | 'rgba32uint') {
    this.#root = root;
    this.#format = format;
  }

  /** Only after the first {@link write}. */
  get view(): GPUTextureView {
    return this.#view!;
  }

  write({ data, lines, used, words }: Grid): void {
    const { device } = this.#root;
    this.replaced = this.#texture?.height !== lines;
    if (this.#texture === undefined || this.replaced) {
      // The old one is let go, not destroyed, as an outgrown buffer is.
      this.#texture = device.createTexture({
        size: [SHAPE_ATLAS_WIDTH, lines],
        format: this.#format,
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      this.#view = this.#texture.createView();
    }
    const filled = Math.ceil(used / SHAPE_ATLAS_WIDTH);
    if (filled === 0) return;
    const bytesPerRow = SHAPE_ATLAS_WIDTH * words * 4;
    device.queue.writeTexture({ texture: this.#texture }, data, { bytesPerRow }, [SHAPE_ATLAS_WIDTH, filled]);
  }

  destroy(): void {
    this.#texture?.destroy();
  }
}
