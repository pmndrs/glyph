import { describe, expect, it } from 'vitest';

import { createBitmapTextTarget } from './bitmap-text';
import { createMtsdfTextTarget } from './mtsdf-text';
import { createSlugTextTarget } from './slug-text';

describe.each([
  [
    createBitmapTextTarget,
    {
      id: 'bitmap-text-webgpu',
      label: 'Bitmap text · WebGPU',
      detail: 'Selected font GLB · HarfRust layout · R8 KTX2 · instanced TSL',
      color: 'cyan',
    },
    'bitmap text target was not loaded',
  ],
  [
    createMtsdfTextTarget,
    {
      id: 'mtsdf-text-webgpu',
      label: 'MTSDF text · WebGPU',
      detail: 'Inter GLB · HarfRust layout · RGBA8 KTX2 · shared TSL graph',
      color: 'cyan',
    },
    'MTSDF text target was not loaded',
  ],
  [
    createSlugTextTarget,
    {
      id: 'slug-text-webgpu',
      label: 'Slug text · WebGPU',
      detail: 'Inter GLB · HarfRust layout · analytic curves · shared TSL graph',
      color: 'green',
    },
    'Slug text target was not loaded',
  ],
])('$1.id product target', (createTarget, identity, notLoaded) => {
  it('owns the product identity and rejects a run before its finite scene is loaded', async () => {
    const target = createTarget('webgpu');
    expect(target).toMatchObject(identity);
    expect(target.capabilities).toEqual(
      new Set(['deterministic', 'font-bytes', 'wasm', 'shaping', 'paragraph', 'raster']),
    );
    await expect(target.run({}, 0, { dpr: 1, samples: 1, warmup: 0 })).rejects.toThrow(notLoaded);
  });
});
