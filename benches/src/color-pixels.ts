import { DataUtils } from 'three/webgpu';

/**
 * Half floats holding linear light multiplied by alpha, as bytes from the top row down, sRGB-encoded and multiplied by
 * alpha.
 */
export function encodePixels(halves: Uint16Array, width: number, height: number, bottomUp = false): Uint8Array {
  // WebGPU aligns rows to 256 bytes, and may leave the last one short.
  const stride = halves.length === width * height * 4 ? width * 4 : (Math.ceil((width * 8) / 256) * 256) / 2;
  const result = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const from = (bottomUp ? height - 1 - y : y) * stride;
    for (let x = 0; x < width; x += 1) {
      const [red, green, blue, alpha] = [0, 1, 2, 3].map((channel) =>
        DataUtils.fromHalfFloat(halves[from + x * 4 + channel]!),
      ) as [number, number, number, number];
      const encoded = [red, green, blue].map((value) => {
        const linear = alpha === 0 ? 0 : value / alpha;
        return (linear <= 0.0031308 ? linear * 12.92 : 1.055 * linear ** (1 / 2.4) - 0.055) * alpha * 255;
      });
      result.set(
        [...encoded.map((value) => Math.round(Math.min(Math.max(value, 0), 255))), Math.round(alpha * 255)],
        (y * width + x) * 4,
      );
    }
  }
  return result;
}
