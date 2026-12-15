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
 */
export function recordingDevice() {
  const modules = [];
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
      queue: new Proxy({}, inert),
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
        return new Proxy(raw, inert);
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
  return { root: tgpu.initFromDevice({ device }), modules, draws, pass };
}

/** The vertex entry point of one compiled module, from `@vertex` to the end of its body. */
export function vertexStage(code) {
  const start = code.indexOf('@vertex');
  assert.notEqual(start, -1, 'module has a vertex entry point');
  return code.slice(start, code.indexOf('\n}\n', start));
}
