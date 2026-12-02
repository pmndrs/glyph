import type * as GlyphPackage from '@pmndrs/glyph';
import type * as CorePackage from '@pmndrs/glyph/core';
import type * as TypeGpuPackage from '@pmndrs/glyph/typegpu';

export const recordingViewport = { width: 640, height: 480 } as const;

/** What the recording host saw since a caller last reset it. */
export interface RecordingStats {
  /** Frames the TypeGPU renderer decoded: one per semantic publication. */
  publications: number;
  /** The y a moved label writes; a position write is a two-float write whose y matches it. */
  movedY: number;
  positionWrites: number;
}

let nextHandle = 1;

/**
 * A TypeGPU handle on a recording stub root: the public `defineTypeGpuConfig` adapter and publication run unchanged,
 * while buffers are host memory and draws are no-ops. It measures CPU adapter and publication work, not GPU execution.
 */
export function createRecordingTypeGpuHandle(packages: {
  readonly glyph: typeof GlyphPackage.glyph;
  readonly defineTypeGpuConfig: typeof TypeGpuPackage.defineTypeGpuConfig;
  readonly resourceLease: typeof CorePackage.resourceLease;
}) {
  const { defineTypeGpuConfig, glyph, resourceLease } = packages;
  const gpuGlobals = globalThis as typeof globalThis & {
    GPUBufferUsage?: Readonly<{ COPY_DST: number; STORAGE: number; VERTEX: number }>;
  };
  gpuGlobals.GPUBufferUsage ??= { COPY_DST: 8, STORAGE: 128, VERTEX: 32 };
  // A position reaches the GPU as a per-Text uniform (direct draws) or as one transform-table record (batched
  // draws). Either way it is one two-float write whose y is the label's; the 640x480 viewport write never matches.
  const stats: RecordingStats = { publications: 0, movedY: Number.NaN, positionWrites: 0 };
  const recordWrite = (value: ArrayLike<number>) => {
    if (value.length === 2 && value[1] === stats.movedY) stats.positionWrites++;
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
  const config = {
    ...base,
    renderer: (context: Parameters<typeof base.renderer>[0]) => {
      const renderer = base.renderer(context);
      return {
        decode(frame: Parameters<typeof renderer.decode>[0]) {
          stats.publications++;
          return renderer.decode(frame);
        },
        syncTransforms(updates: Parameters<typeof renderer.syncTransforms>[0]) {
          renderer.syncTransforms(updates);
        },
        dispose: () => renderer.dispose(),
      };
    },
    // Direct draws (Slug, and MSDF before batching) prepare one draw per Text; indexed draws (MSDF and bitmap
    // since batching) bind once per buffer set. A stub without `bind` makes indexed spans take the direct path,
    // which has no per-Text transform to position by.
    resolve: () =>
      resourceLease(
        {
          prepare(..._arguments: unknown[]) {
            return { draw() {} };
          },
          bind() {
            return { watchedLanes: [], variant: () => 0, draw() {} };
          },
          dispose() {},
        },
        () => {},
      ),
  };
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
