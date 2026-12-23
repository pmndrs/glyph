import { readColorFont } from '../color/reader.js';
import { encodeColorSet } from '../color/set.js';
import { fingerprint } from '../identity.js';
import { encodeGlb } from '../internal/compose-bake.js';
import {
  color,
  COLOR_EXTENSION,
  COLOR_FORMAT_VERSION,
  COLOR_KIND,
  colorFingerprint,
  type ColorOptions,
} from '../raster/color.js';
import type { RuntimeRasterBakerModule } from '../raster.js';
import type { RasterKey } from '../identity.js';

const colorRuntimeBaker: RuntimeRasterBakerModule<typeof COLOR_KIND, ColorOptions | undefined> = {
  kind: COLOR_KIND,
  async bake({ source, font, fontFaceIndex, rasterKey, options, signal }) {
    const { glyphCount } = font;
    const { palette } = color.descriptor(options);
    const set = encodeColorSet(readColorFont({ source, fontFaceIndex, glyphCount, palette }), glyphCount);
    signal?.throwIfAborted();
    const extension = {
      version: COLOR_FORMAT_VERSION,
      rasterKey,
      fingerprint: colorFingerprint(font, rasterKey),
      descriptor: { palette },
      set: 0,
    };
    const bytes = encodeGlb(
      {
        asset: { generator: '@pmndrs/glyph', version: '2.0' },
        buffers: [{ byteLength: set.length }],
        bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: set.length }],
        extensions: { [COLOR_EXTENSION]: extension },
        extensionsUsed: [COLOR_EXTENSION],
      },
      set,
    );
    return {
      rasterKey: rasterKey as RasterKey,
      kind: COLOR_KIND,
      extension: COLOR_EXTENSION,
      version: COLOR_FORMAT_VERSION,
      artifacts: [{ role: 'raster', id: `${rasterKey}.color.glb`, bytes, fingerprint: fingerprint.artifact(bytes) }],
      report: { metadataBytes: 0, serializedBytes: bytes.length, gpuBytes: 0, pages: [] },
    };
  },
};

export default colorRuntimeBaker;
