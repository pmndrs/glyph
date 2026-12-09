/// <reference lib="webworker" />

import type { RasterBakerModule } from '../bake.js';
import type { JsonValue } from '../raster.js';
import { transferableArrayBuffer } from './owned-array-buffer.js';
import {
  isRasterBakeWorkerRequest,
  type RasterBakeWorkerFailure,
  type RasterBakeWorkerRequest,
  type RasterBakeWorkerSuccess,
} from './raster-bake-worker-protocol.js';
import { bakeProgressMessage } from './bake-progress-protocol.js';

type OptionsNormalizer<Options> = (value: unknown) => Options;
type RasterBakeWorkerScope = Pick<DedicatedWorkerGlobalScope, 'addEventListener' | 'postMessage'>;

export function startRasterBakeWorker<Kind extends string, Options, Descriptor extends JsonValue>(
  baker: RasterBakerModule<Kind, Options, Descriptor>,
  normalizeOptions: OptionsNormalizer<Options>,
): void {
  const scope: RasterBakeWorkerScope = globalThis;
  let pending = Promise.resolve();
  scope.addEventListener('message', (event: MessageEvent<unknown>) => {
    const value = event.data;
    if (!isRasterBakeWorkerRequest(value)) return;
    pending = pending.then(() => handleMessage(scope, baker, normalizeOptions, value));
  });
}

async function handleMessage<Kind extends string, Options, Descriptor extends JsonValue>(
  scope: RasterBakeWorkerScope,
  baker: RasterBakerModule<Kind, Options, Descriptor>,
  normalizeOptions: OptionsNormalizer<Options>,
  request: RasterBakeWorkerRequest,
): Promise<void> {
  try {
    scope.postMessage(bakeProgressMessage(request.id, 'raster', 'loading', 0, 1));
    const descriptor = baker.descriptor(normalizeOptions(request.options));
    const result = await baker.bake({
      font: {
        source: new Uint8Array(request.source),
        sourceFingerprint: request.sourceFingerprint,
        fontFaceIndex: request.fontFaceIndex,
        glyphCount: request.glyphCount,
        shapingFingerprint: request.shapingFingerprint,
      },
      rasterKey: request.rasterKey,
      packaging: { artifact: 'embedded' },
      descriptor,
      onProgress(progress) {
        scope.postMessage(
          bakeProgressMessage(request.id, 'raster', progress.phase, progress.completed, progress.total),
        );
      },
    });
    scope.postMessage(bakeProgressMessage(request.id, 'raster', 'packaging', 0, 1));
    const artifacts: RasterBakeWorkerSuccess['artifacts'] = result.artifacts.map((artifact) => {
      if (artifact.role === 'font') {
        throw new TypeError(`${result.kind} raster baker returned a core font artifact`);
      }
      return {
        role: artifact.role,
        id: artifact.id,
        bytes: transferableArrayBuffer(artifact.bytes),
        fingerprint: artifact.fingerprint,
      };
    });
    const response: RasterBakeWorkerSuccess = {
      type: 'bake-raster-result-v0',
      id: request.id,
      ok: true,
      rasterKey: result.rasterKey,
      kind: result.kind,
      extension: result.extension,
      version: result.version,
      artifacts,
      report: result.report,
      ...(result.warnings === undefined ? {} : { warnings: result.warnings }),
    };
    scope.postMessage(bakeProgressMessage(request.id, 'raster', 'transferring', 0, 1));
    scope.postMessage(bakeProgressMessage(request.id, 'raster', 'complete', 1, 1));
    scope.postMessage(
      response,
      artifacts.map(({ bytes }) => bytes),
    );
  } catch (error) {
    const response: RasterBakeWorkerFailure = {
      type: 'bake-raster-result-v0',
      id: request.id,
      ok: false,
      error: serializeError(error),
    };
    scope.postMessage(response);
  }
}

function serializeError(error: unknown): RasterBakeWorkerFailure['error'] {
  if (error instanceof Error) {
    const value = error as Error & { readonly code?: unknown; readonly path?: unknown };
    return {
      code: typeof value.code === 'string' ? value.code : 'RUNTIME_RASTER_BAKE_FAILED',
      message: value.message,
      ...(typeof value.path === 'string' ? { path: value.path } : {}),
    };
  }
  return { code: 'RUNTIME_RASTER_BAKE_FAILED', message: String(error) };
}
