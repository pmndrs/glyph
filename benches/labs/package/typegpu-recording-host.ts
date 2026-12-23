import type * as GlyphPackage from '@pmndrs/glyph';
import type * as TypeGpuPackage from '@pmndrs/glyph/typegpu';

export const recordingViewport = { width: 640, height: 480 } as const;

/** What the recording host saw since a caller last reset it. */
export interface RecordingStats {
  /** Publications that changed what the TypeGPU root holds. */
  publications: number;
  /** The y a moved label writes; a position is a pair of floats whose y matches it, in a write of one or many. */
  movedY: number;
  positionWrites: number;
}

/** What a config was before 0.3, as far as the recording needs it. */
interface BaselineConfig {
  renderer(context: never): {
    decode(frame: never): unknown;
    syncTransforms(updates: never): void;
    dispose(): void;
  };
}

let nextHandle = 1;

/**
 * A TypeGPU handle on a recording stub root: the public `defineTypeGpuConfig` adapter and publication run unchanged,
 * while buffers are host memory and draws are no-ops. It measures CPU adapter and publication work, not GPU execution.
 */
export function createRecordingTypeGpuHandle(packages: {
  readonly glyph: typeof GlyphPackage.glyph;
  readonly defineTypeGpuConfig: typeof TypeGpuPackage.defineTypeGpuConfig;
}) {
  const { defineTypeGpuConfig, glyph } = packages;
  const gpuGlobals = globalThis as typeof globalThis & {
    GPUBufferUsage?: Readonly<{ COPY_DST: number; STORAGE: number; VERTEX: number }>;
  };
  gpuGlobals.GPUBufferUsage ??= { COPY_DST: 8, STORAGE: 128, VERTEX: 32 };
  // A position reaches the GPU as one record of the transform table, alone or in a range of records. The y of the
  // 640x480 viewport write never matches a label's.
  const stats: RecordingStats = { publications: 0, movedY: Number.NaN, positionWrites: 0 };
  const recordWrite = (value: ArrayLike<number>) => {
    for (let y = 1; y < value.length; y += 2) if (value[y] === stats.movedY) stats.positionWrites++;
  };
  const root = {
    createUniform() {
      return {
        buffer: { destroy() {} },
        value: [0, 0],
        write(value: readonly [number, number]) {
          recordWrite(value);
          this.value = [...value];
        },
      };
    },
    device: {
      createBuffer({ size, usage }: { readonly size: number; readonly usage: number }) {
        return { bytes: new Uint8Array(size), destroy() {}, size, usage };
      },
      queue: {
        writeBuffer(target: { readonly bytes: Uint8Array }, offset: number, data: ArrayBufferView) {
          if (data instanceof Float32Array) recordWrite(data);
          target.bytes.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), offset);
        },
      },
    },
  };
  const base = defineTypeGpuConfig({ root: root as never, format: 'rgba8unorm' });
  const resource = () => ({
    bind: () => ({ watchedLanes: [], variant: () => 0, draw() {} }),
    dispose() {},
  });
  const config: typeof base =
    'device' in base
      ? {
          ...base,
          device: {
            ...base.device,
            resource,
            finish(host) {
              stats.publications++;
              base.device.finish?.(host);
            },
          },
        }
      : // A package before 0.3, measured as the baseline of a comparison.
        Object.assign(
          {},
          base as object,
          {
            resolve: () => ({ value: resource(), dispose() {} }),
            renderer: (context: never) => {
              const renderer = (base as unknown as BaselineConfig).renderer(context);
              return {
                decode(frame: never) {
                  stats.publications++;
                  return renderer.decode(frame);
                },
                syncTransforms: (updates: never) => renderer.syncTransforms(updates),
                dispose: () => renderer.dispose(),
              };
            },
          } as never,
        );
  const handle = glyph.handle(`labs:typegpu-recording:${String(nextHandle++)}`, config);
  return {
    handle,
    stats,
    /** One frame: shape what changed, then draw, which publishes and uploads pending transforms. */
    frame() {
      glyph.shape();
      handle.draw({} as never, recordingViewport);
    },
  };
}
