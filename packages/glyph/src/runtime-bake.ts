import { FontBakeError } from './font-baker/index.js';

import type { RuntimeFontBake, RuntimeFontBakeRequest } from './loader.js';
import { fontBakeDescriptor } from './internal/core-bake-policy.js';
import { copyToOwnedArrayBuffer } from './internal/owned-array-buffer.js';
import { normalizeLayoutFeatures, normalizeUnicodeRanges } from './internal/font-selection.js';
import {
  isRuntimeBakeResult,
  type RuntimeBakeRequest,
  type RuntimeBakeResult,
} from './internal/runtime-bake-protocol.js';
import { SerialWorkerHost } from './internal/serial-worker-host.js';
import { isBakeProgressMessage, type BakeProgressMessage } from './internal/bake-progress-protocol.js';

const host = new SerialWorkerHost<
  RuntimeFontBakeRequest,
  RuntimeBakeRequest,
  RuntimeBakeResult,
  Uint8Array,
  BakeProgressMessage
>({
  name: 'pmndrs-glyph-font-baker',
  createWorker: () =>
    new Worker(new URL('../dist/runtime-bake-worker.js', import.meta.url), {
      name: 'pmndrs-glyph-font-baker',
      type: 'module',
    }),
  prepare(request, id) {
    const source = copyToOwnedArrayBuffer(request.source);
    return {
      message: {
        type: 'bake-font-v0',
        id,
        source,
        font: fontBakeDescriptor(0),
        ...(request.cache === undefined ? {} : { cache: request.cache }),
        ...(request.unicodeRanges === undefined
          ? {}
          : { unicodeRanges: normalizeUnicodeRanges(request.unicodeRanges) }),
        ...(request.layoutFeatures === undefined
          ? {}
          : { layoutFeatures: normalizeLayoutFeatures(request.layoutFeatures) }),
        ...(request.rasters === undefined ? {} : { rasters: request.rasters }),
      },
      transfer: [source],
    };
  },
  isResponse: isRuntimeBakeResult,
  responseId: (response) => response.id,
  resolve(response) {
    if (!response.ok) throw new FontBakeError(response.error);
    return new Uint8Array(response.artifacts[0]!.bytes);
  },
  progress: {
    isProgress: isBakeProgressMessage,
    progressId: (progress) => progress.id,
    report: (request, { stage, phase, completed, total }) => request.onProgress?.({ stage, phase, completed, total }),
  },
});

export const bakeFontInWorker: RuntimeFontBake = (request) => {
  request.onProgress?.({ stage: 'font', phase: 'queued', completed: 0, total: 1 });
  return host.run(request, request.signal);
};
