import assert from 'node:assert/strict';

import tgpu from 'typegpu';

globalThis.GPUBufferUsage ??= {
  MAP_READ: 1,
  MAP_WRITE: 2,
  COPY_SRC: 4,
  COPY_DST: 8,
  INDEX: 16,
  VERTEX: 32,
  UNIFORM: 64,
  STORAGE: 128,
  INDIRECT: 256,
  QUERY_RESOLVE: 512,
};
globalThis.GPUTextureUsage ??= {
  COPY_SRC: 1,
  COPY_DST: 2,
  TEXTURE_BINDING: 4,
  STORAGE_BINDING: 8,
  RENDER_ATTACHMENT: 16,
};
globalThis.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };

/**
 * A device that compiles nothing: TypeGPU resolves every program to WGSL and hands it to `createShaderModule`, which
 * keeps the source. Every other device object is an inert stand-in, so the real renderer runs up to the GPU.
 * `work` lists what was asked of the device: each object created, and each write with its bytes.
 */
export function recordingDevice() {
  const modules = [];
  const work = [];
  const ids = new WeakMap();
  let buffers = 0;
  let textures = 0;
  /** A copy of the bytes one queue write reads from its source. */
  const copyOf = (data, offset = 0, size) => {
    const view = ArrayBuffer.isView(data);
    const unit = view ? (data.BYTES_PER_ELEMENT ?? 1) : 1;
    const start = (view ? data.byteOffset : 0) + offset * unit;
    const length = size === undefined ? data.byteLength - offset * unit : size * unit;
    return Array.from(new Uint8Array(view ? data.buffer : data, start, length));
  };
  const inert = {
    get(target, key) {
      if (key in target) return target[key];
      if (typeof key === 'symbol' || key === 'then') return undefined;
      return () => new Proxy({}, inert);
    },
  };
  const device = new Proxy(
    {
      features: new Set(),
      limits: { minUniformBufferOffsetAlignment: 256, minStorageBufferOffsetAlignment: 256 },
      lost: new Promise(() => {}),
      queue: new Proxy(
        {
          writeBuffer(target, at, data, offset, size) {
            work.push(['writeBuffer', ids.get(target), at, copyOf(data, offset, size)]);
          },
          writeTexture({ texture, origin }, data, _layout, size) {
            work.push(['writeTexture', ids.get(texture), origin, size, copyOf(data)]);
          },
        },
        inert,
      ),
      createShaderModule({ code }) {
        // What TypeGPU writes where it could not resolve a value; a real device rejects the module.
        assert.doesNotMatch(code, /\bN\/A\b/);
        modules.push(code);
        return {};
      },
      createBuffer({ size, usage, mappedAtCreation }) {
        const raw = {
          size,
          usage,
          mapState: mappedAtCreation ? 'mapped' : 'unmapped',
          getMappedRange: () => new ArrayBuffer(size),
          unmap() {
            raw.mapState = 'unmapped';
          },
          destroy() {},
        };
        const buffer = new Proxy(raw, inert);
        ids.set(buffer, `buffer ${String(buffers++)}`);
        work.push(['createBuffer', ids.get(buffer), size, usage]);
        return buffer;
      },
      createTexture({ size, format }) {
        const texture = new Proxy({ destroy() {} }, inert);
        ids.set(texture, `texture ${String(textures++)}`);
        work.push(['createTexture', ids.get(texture), size, format]);
        return texture;
      },
    },
    inert,
  );
  const draws = [];
  const pass = {
    executeBundles() {},
    setPipeline() {},
    setBindGroup() {},
    setVertexBuffer() {},
    setIndexBuffer() {},
    draw(vertexCount, instanceCount) {
      draws.push(instanceCount);
    },
  };
  return { root: tgpu.initFromDevice({ device }), modules, draws, pass, work };
}

/** The vertex entry point of one compiled module, from `@vertex` to the end of its body. */
export function vertexStage(code) {
  const start = code.indexOf('@vertex');
  assert.notEqual(start, -1, 'module has a vertex entry point');
  return code.slice(start, code.indexOf('\n}\n', start));
}
