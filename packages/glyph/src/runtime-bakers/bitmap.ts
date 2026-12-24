import type { BitmapBakerOptions } from '../bakers/bitmap.js';
import { BITMAP_KIND } from '../internal/bitmap-contract.js';
import { createRasterBakeWorkerHost } from '../internal/raster-bake-worker-host.js';
import type { RuntimeRasterBakerModule } from '../raster.js';

const bitmapRuntimeBaker: RuntimeRasterBakerModule<typeof BITMAP_KIND, BitmapBakerOptions> = createRasterBakeWorkerHost(
  {
    kind: BITMAP_KIND,
    name: 'pmndrs-glyph-bitmap-baker',
    createWorker: () =>
      new Worker(new URL('../../dist/runtime-bakers/bitmap-worker.js', import.meta.url), {
        name: 'pmndrs-glyph-bitmap-baker',
        type: 'module',
      }),
  },
);

export default bitmapRuntimeBaker;
