import { bitmap, glyph } from '@pmndrs/glyph';
import { defineThreeConfig } from '@pmndrs/glyph/three';
import type { Scene } from 'three/webgpu';

import { FONT_SIZE, SCALE } from './scene';

const VT323 = new URL('../../../../docs/assets/fonts/vt323-bitmap.font.glb', import.meta.url).href;

/**
 * The imperative twin, for an orthographic camera whose units are CSS pixels.
 * The filter belongs to the handle, so drawing both ways takes two handles.
 */
export async function mount(scene: Scene, devicePixelRatio = 1): Promise<() => void> {
  await glyph.init();
  const linear = glyph.handle('examples:fonts-bitmap-filter:linear', defineThreeConfig({ bitmapFilter: 'linear' }));
  const nearest = glyph.handle('examples:fonts-bitmap-filter:nearest', defineThreeConfig({ bitmapFilter: 'nearest' }));
  const Pixel = glyph.fontFace(VT323, { format: bitmap({ strikes: [16, 24, 32] }) });
  await Pixel.load();

  const rows = [linear, nearest].map((handle, index) => {
    const row = handle.createText({
      font: Pixel.bitmap,
      text: 'PIXEL ART 1987',
      style: { fontSize: FONT_SIZE, color: '#e7ecf6', lineHeight: 1 },
      layout: { wrap: 'none' },
      // A third of the pixel ratio selects the strike for a third of the size: each texel covers 3x3 pixels.
      rasterPixelRatio: devicePixelRatio / SCALE,
      pixelSnapping: true,
    });
    row.position.set(-300, 96 - index * 130, 0);
    scene.add(row);
    return row;
  });
  glyph.shape();

  return () => {
    for (const row of rows) row.dispose();
    Pixel.dispose();
    linear.dispose();
    nearest.dispose();
  };
}
