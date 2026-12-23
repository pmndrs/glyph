// What the page watches from outside Glyph: Wasm calls, GPU uploads, live GPU objects and errors. It wraps platform
// functions, never Glyph's own, so it keeps working when the engine behind the public API is replaced. Import it before
// anything that starts an engine or a renderer.
import type { Activity, Resources } from './contract';

const activity = { wasmCalls: 0, uploads: 0, uploadBytes: 0 };
let watching = false;
const errors: string[] = [];
const gpuErrors: string[] = [];
const live = { buffers: 0, bufferBytes: 0, textures: 0, textureBytes: 0 };
/** The engine's memory only: a set would keep the memory of every engine a trap replaced. */
let engineMemory: WebAssembly.Memory | undefined;
/** What the engine exports, of the one that runs now. */
let engineExports: WebAssembly.Exports | undefined;
let engineSwitch: readonly [name: string, value: number] | undefined;
const contexts = new Set<WebGL2RenderingContext>();
let trapAfter = -1;

/** What the injected trap says of itself. */
const INJECTED_TRAP = 'injected by the Bombadil page';

window.addEventListener('error', (event) => errors.push(`uncaught: ${event.message}`));
window.addEventListener('unhandledrejection', (event) => errors.push(`unhandled rejection: ${String(event.reason)}`));

type Method = (this: unknown, ...values: never[]) => unknown;

function wrap(
  prototype: object,
  name: string,
  after: (self: object, values: readonly unknown[], result: unknown) => void,
) {
  const target = prototype as Record<string, Method | undefined>;
  const original = target[name];
  if (typeof original !== 'function') return;
  target[name] = function (this: unknown, ...values: never[]) {
    const result = original.apply(this, values);
    after(this as object, values, result);
    return result;
  };
}

function uploaded(bytes: number): void {
  if (!watching) return;
  activity.uploads += 1;
  activity.uploadBytes += bytes;
}

interface HostBuffers {
  /** Written by the host in every frame, text or none. */
  writes(buffer: GPUBuffer): boolean;
  /** Kept by the host for good once a draw needed it. */
  keeps(buffer: GPUBuffer): boolean;
}
let host: HostBuffers | undefined;

/**
 * Leaves out what the host renderer does by itself: on WebGPU the buffers it is told to know, and on WebGL2, where
 * buffers have no name, uploads to uniform buffers and the count of buffers.
 */
export function exemptHost(buffers: HostBuffers): void {
  host = buffers;
}

function uploadedTo(buffer: GPUBuffer, bytes: number): void {
  if (host?.writes(buffer) !== true) uploaded(bytes);
}

function watchWasm(): void {
  const NativeInstance = WebAssembly.Instance;
  const wrapped = (instance: WebAssembly.Instance): WebAssembly.Instance => {
    const engine = Object.keys(instance.exports).some((name) => name.includes('engine_'));
    if (engine) {
      engineExports = instance.exports;
      if (engineSwitch !== undefined) callEngine(...engineSwitch);
    }
    const exports: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(instance.exports)) {
      if (engine && value instanceof WebAssembly.Memory) engineMemory = value;
      if (typeof value !== 'function') {
        exports[name] = value;
        continue;
      }
      exports[name] = (...values: unknown[]): unknown => {
        if (watching) activity.wasmCalls += 1;
        if (engine && trapAfter >= 0 && trapAfter-- === 0) throw new WebAssembly.RuntimeError(INJECTED_TRAP);
        return (value as (...values: unknown[]) => unknown)(...values);
      };
    }
    return { exports } as WebAssembly.Instance;
  };
  const instantiate = WebAssembly.instantiate.bind(WebAssembly) as (
    source: BufferSource | WebAssembly.Module,
    imports?: WebAssembly.Imports,
  ) => Promise<WebAssembly.Instance | WebAssembly.WebAssemblyInstantiatedSource>;
  Object.assign(WebAssembly, {
    instantiate: async (source: BufferSource | WebAssembly.Module, imports?: WebAssembly.Imports) => {
      const result = await instantiate(source, imports);
      return result instanceof NativeInstance
        ? wrapped(result)
        : { module: result.module, instance: wrapped(result.instance) };
    },
    Instance: function Instance(module: WebAssembly.Module, imports?: WebAssembly.Imports) {
      return wrapped(new NativeInstance(module, imports));
    },
  });
}

function watchWebGpu(): void {
  if (typeof GPUDevice === 'undefined') return;
  const requestDevice = GPUAdapter.prototype.requestDevice;
  GPUAdapter.prototype.requestDevice = async function (this: GPUAdapter, descriptor) {
    const device = await requestDevice.call(this, descriptor);
    device.addEventListener('uncapturederror', (event) => gpuErrors.push(`WebGPU: ${event.error.message}`));
    void device.lost.then((info) => {
      if (info.reason !== 'destroyed') gpuErrors.push(`WebGPU device lost: ${info.message}`);
    });
    return device;
  };
  const destroyed = new WeakSet<object>();
  const sizes = new WeakMap<object, number>();
  wrap(GPUDevice.prototype, 'createBuffer', (_device, [descriptor], buffer) => {
    const { size, mappedAtCreation } = descriptor as GPUBufferDescriptor;
    if (host?.keeps(buffer as GPUBuffer) === true) return void destroyed.add(buffer as object);
    live.buffers += 1;
    live.bufferBytes += size;
    sizes.set(buffer as object, size);
    if (mappedAtCreation === true) uploaded(size);
  });
  wrap(GPUBuffer.prototype, 'destroy', (buffer) => {
    if (destroyed.has(buffer)) return;
    destroyed.add(buffer);
    live.buffers -= 1;
    live.bufferBytes -= sizes.get(buffer) ?? 0;
  });
  wrap(GPUDevice.prototype, 'createTexture', (_device, [descriptor], texture) => {
    const { format, mipLevelCount } = descriptor as GPUTextureDescriptor;
    const { width, height, depthOrArrayLayers } = texture as GPUTexture;
    const texel = format.startsWith('r8') ? 1 : format.includes('16float') ? 8 : 4;
    const bytes = Math.round(width * height * depthOrArrayLayers * texel * ((mipLevelCount ?? 1) > 1 ? 4 / 3 : 1));
    live.textures += 1;
    live.textureBytes += bytes;
    sizes.set(texture as object, bytes);
  });
  wrap(GPUTexture.prototype, 'destroy', (texture) => {
    if (destroyed.has(texture)) return;
    destroyed.add(texture);
    live.textures -= 1;
    live.textureBytes -= sizes.get(texture) ?? 0;
  });
  wrap(GPUQueue.prototype, 'writeBuffer', (_queue, [buffer, , data, , size]) =>
    uploadedTo(buffer as GPUBuffer, (size as number | undefined) ?? (data as ArrayBufferView).byteLength),
  );
  for (const name of ['writeTexture', 'copyExternalImageToTexture']) wrap(GPUQueue.prototype, name, () => uploaded(0));
}

function watchWebGl(): void {
  const prototype = WebGL2RenderingContext.prototype;
  const known = new WeakSet<object>();
  const count = (create: string, remove: string, key: 'buffers' | 'textures'): void => {
    wrap(prototype, create, (context, _values, object) => {
      contexts.add(context as WebGL2RenderingContext);
      if (object === null || (key === 'buffers' && host !== undefined)) return;
      known.add(object as object);
      live[key] += 1;
    });
    wrap(prototype, remove, (_context, [object]) => {
      if (object !== null && object !== undefined && known.delete(object as object)) live[key] -= 1;
    });
  };
  count('createBuffer', 'deleteBuffer', 'buffers');
  count('createTexture', 'deleteTexture', 'textures');
  for (const name of ['bufferData', 'bufferSubData', 'texImage2D', 'texSubImage2D', 'texSubImage3D', 'texImage3D'])
    wrap(prototype, name, (_context, values) => {
      if (name.startsWith('buffer') && values[0] === WebGL2RenderingContext.UNIFORM_BUFFER && host !== undefined) {
        return;
      }
      const data = values.find((value) => ArrayBuffer.isView(value));
      uploaded(data === undefined ? 0 : (data as ArrayBufferView).byteLength);
    });
}

watchWasm();
watchWebGpu();
watchWebGl();

/** Runs `work` and returns the Wasm calls and GPU uploads made while it ran. */
export function activityOf(work: () => void): Activity {
  Object.assign(activity, { wasmCalls: 0, uploads: 0, uploadBytes: 0 });
  watching = true;
  try {
    work();
  } finally {
    watching = false;
  }
  return { ...activity };
}

export function resources(): Resources {
  return { ...live, wasmBytes: engineMemory?.buffer.byteLength ?? 0 };
}

/** Errors nobody caught, and errors the GPU reported, since the page loaded. */
export function observedErrors(): { readonly uncaught: readonly string[]; readonly gpu: readonly string[] } {
  for (const context of contexts) {
    for (let code = context.getError(); code !== context.NO_ERROR; code = context.getError()) {
      gpuErrors.push(`WebGL error 0x${code.toString(16)}`);
      if (code === context.CONTEXT_LOST_WEBGL) break;
    }
  }
  return { uncaught: errors, gpu: gpuErrors };
}

/** Calls an export that only some builds of the engine have. */
export function callEngine(name: string, ...values: number[]): number {
  const call = engineExports?.[name];
  if (typeof call !== 'function') throw new Error(`this build of the engine has no ${name}`);
  return (call as (...values: number[]) => number)(...values);
}

/** Sets a switch of the engine, and again in each engine that replaces one that crashed. */
export function switchEngine(name: string, value: number): void {
  engineSwitch = [name, value];
  callEngine(name, value);
}

/** Makes the engine call that follows `calls` more of them trap, as a crash inside shipped Wasm does. */
export function trapEngineAfter(calls: number): void {
  trapAfter = calls;
}

/** Takes back a trap no call has reached. Returns whether it was reached. */
export function takeBackTrap(): boolean {
  const reached = trapAfter < 0;
  trapAfter = -1;
  return reached;
}
