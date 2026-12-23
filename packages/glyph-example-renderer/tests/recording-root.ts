import type { TypeGpuConfigOptions } from '@pmndrs/glyph/typegpu';

(globalThis as { GPUBufferUsage?: object }).GPUBufferUsage ??= {
  INDEX: 16,
  VERTEX: 32,
  COPY_DST: 8,
  UNIFORM: 64,
  STORAGE: 128,
};

export interface RecordedBuffer {
  readonly bytes: Uint8Array;
  readonly size: number;
  destroyed: boolean;
  destroy(): void;
}
/** One indexed, instanced draw, with the vertex buffers bound to it in the order the program binds them. */
export interface RecordedDraw {
  readonly vertexBuffers: readonly RecordedBuffer[];
  readonly indexBuffer: RecordedBuffer;
  readonly indexCount: number;
  readonly instanceCount: number;
  readonly firstInstance: number;
}

interface RecordingDevice {
  createBuffer(descriptor: { readonly size: number }): RecordedBuffer;
  readonly queue: { writeBuffer(target: RecordedBuffer, offset: number, data: ArrayBufferView): void };
}

/** A TypeGPU root without a GPU: it holds what is uploaded, and lists what is drawn. */
export class RecordingRoot {
  readonly buffers: Set<RecordedBuffer> = new Set();
  readonly draws: RecordedDraw[] = [];
  uploadedBytes = 0;
  failNextUpload = false;

  readonly device: RecordingDevice = {
    createBuffer: ({ size }: { readonly size: number }): RecordedBuffer => this.#buffer(size),
    queue: {
      writeBuffer: (target: RecordedBuffer, offset: number, data: ArrayBufferView): void => {
        if (this.failNextUpload) {
          this.failNextUpload = false;
          throw new Error('injected upload failure');
        }
        if (target.destroyed) throw new Error('a destroyed buffer was written');
        this.uploadedBytes += data.byteLength;
        target.bytes.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), offset);
      },
    },
  };

  get options(): TypeGpuConfigOptions {
    return { root: this as unknown as TypeGpuConfigOptions['root'], format: 'rgba8unorm' };
  }

  get pass(): GPURenderPassEncoder {
    return {} as GPURenderPassEncoder;
  }

  with(): this {
    return this;
  }

  createUniform(): object {
    return { buffer: this.#buffer(8), write: () => undefined };
  }

  createBindGroup(layout: object): object {
    return { layout };
  }

  createRenderPipeline(): object {
    return this.#pipeline([], undefined);
  }

  #buffer(size: number): RecordedBuffer {
    const buffer: RecordedBuffer = {
      bytes: new Uint8Array(size),
      size,
      destroyed: false,
      destroy: () => {
        if (buffer.destroyed) throw new Error('a buffer was destroyed twice');
        buffer.destroyed = true;
        this.buffers.delete(buffer);
      },
    };
    this.buffers.add(buffer);
    return buffer;
  }

  #pipeline(vertexBuffers: readonly RecordedBuffer[], indexBuffer: RecordedBuffer | undefined): object {
    return {
      initSync: () => undefined,
      with: (_target: object, buffer?: RecordedBuffer) =>
        this.#pipeline(buffer === undefined ? vertexBuffers : [...vertexBuffers, buffer], indexBuffer),
      withIndexBuffer: (buffer: RecordedBuffer) => this.#pipeline(vertexBuffers, buffer),
      drawIndexed: (
        indexCount: number,
        instanceCount: number,
        _first: number,
        _base: number,
        firstInstance: number,
      ) => {
        if (indexBuffer === undefined) throw new Error('an indexed draw needs an index buffer');
        for (const buffer of [...vertexBuffers, indexBuffer]) {
          if (buffer.destroyed) throw new Error('a draw reads a destroyed buffer');
        }
        this.draws.push({ vertexBuffers, indexBuffer, indexCount, instanceCount, firstInstance });
      },
    };
  }
}
