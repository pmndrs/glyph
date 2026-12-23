import { BufferImageSource, Texture } from 'pixi.js';

import { SHAPE_ATLAS_WIDTH, type AtlasGrid } from '../../shape/atlas.js';

export interface GridTexture {
  readonly texture: Texture;
  /** Uploads what is new, or everything; true when the texture now has more lines. */
  update(whole: boolean): boolean;
}

/** A grid of 32-bit words as rgba8unorm texels, the one format PixiJS 3D's float-sampled material textures keep exact. */
export function gridTexture(
  grid: AtlasGrid<Uint32Array<ArrayBuffer> | Float32Array<ArrayBuffer>>,
  words: number,
  label: string,
): GridTexture {
  const texelsPerLine = SHAPE_ATLAS_WIDTH * words;
  const source = new BufferImageSource({
    resource: new Uint8Array(grid.data.buffer),
    width: texelsPerLine,
    height: grid.lines,
    format: 'rgba8unorm',
    scaleMode: 'nearest',
    autoGenerateMipmaps: false,
    alphaMode: 'no-premultiply-alpha',
    label,
  });
  let uploaded = 0;
  return {
    texture: new Texture({ source, label }),
    update(whole) {
      const start = whole ? 0 : uploaded;
      uploaded = grid.used;
      const grown = source.height !== grid.lines;
      if (grown) {
        source.resource = new Uint8Array(grid.data.buffer);
        source.resize(texelsPerLine, grid.lines);
      }
      if (grown || start < grid.used) source.update(start * words, grid.used * words);
      return grown;
    },
  };
}
