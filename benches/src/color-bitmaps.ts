/** The bitmap tables of a synthetic font, each of whose characters is one image. */
const u8 = (...values: number[]) => values.map((value) => value & 255);
export const u16 = (...values: number[]): number[] => values.flatMap((value) => [(value >> 8) & 255, value & 255]);
export const u32 = (...values: number[]): number[] =>
  values.flatMap((value) => [...u16(value >>> 16), ...u16(value & 0xffff)]);
export const text = (value: string): number[] => [...value].map((letter) => letter.charCodeAt(0));

/** An image's bytes, its size, and the place of its lower left corner in pixels from the glyph's origin. */
export interface BitmapImage {
  readonly bytes: readonly number[];
  readonly width: number;
  readonly height: number;
  readonly left: number;
  readonly bottom: number;
  /** `sbix` only: the glyph whose image it is, plain or mirrored, in place of its bytes. */
  readonly repeats?: { readonly glyph: number; readonly as: 'dupe' | 'flip' };
}
export interface BitmapStrike {
  readonly pixelsPerEm: number;
  /** The images of glyphs 1, 2 and so on. */
  readonly images: readonly BitmapImage[];
}

export async function png(
  width: number,
  height: number,
  draw: (context: OffscreenCanvasRenderingContext2D) => void,
  type = 'image/png',
): Promise<number[]> {
  const canvas = new OffscreenCanvas(width, height);
  draw(canvas.getContext('2d')!);
  return [...new Uint8Array(await (await canvas.convertToBlob({ type })).arrayBuffer())];
}

export function sbix(strikes: readonly BitmapStrike[], glyphs: number): number[] {
  const parts = strikes.map(({ pixelsPerEm, images }) => {
    const first = 4 + (glyphs + 1) * 4;
    const data: number[] = [];
    const offsets = [first, first];
    for (let glyph = 1; glyph < glyphs; glyph += 1) {
      const image = images[glyph - 1];
      if (image !== undefined) {
        const { bytes, left, bottom, repeats } = image;
        data.push(...u16(left, bottom), ...text(repeats?.as ?? (bytes[0] === 0xff ? 'jpg ' : 'png ')));
        data.push(...(repeats === undefined ? bytes : u16(repeats.glyph)));
      }
      offsets.push(first + data.length);
    }
    return [...u16(pixelsPerEm, 72), ...u32(...offsets), ...data];
  });
  let at = 8 + strikes.length * 4;
  const offsets = parts.map((part) => (at += part.length) - part.length);
  return [...u16(1, 1), ...u32(strikes.length, ...offsets), ...parts.flat()];
}

/** `CBDT` image format 17 under index format 1. */
export function bitmapTables(strikes: readonly BitmapStrike[]): { CBDT: number[]; CBLC: number[] } {
  const CBDT = u16(3, 0);
  let lists: number[] = [];
  const sizes: number[] = [];
  for (const { pixelsPerEm, images } of strikes) {
    const start = CBDT.length;
    const offsets = [0];
    for (const { bytes, width, height, left, bottom } of images) {
      CBDT.push(...u8(height, width, left, bottom + height, width), ...u32(bytes.length), ...bytes);
      offsets.push(CBDT.length - start);
    }
    const list = [...u16(1, images.length), ...u32(8), ...u16(1, 17), ...u32(start, ...offsets)];
    const line = [pixelsPerEm, 0, pixelsPerEm, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    sizes.push(...u32(8 + strikes.length * 48 + lists.length, list.length, 1, 0), ...line, ...line);
    sizes.push(...u16(1, images.length), pixelsPerEm, pixelsPerEm, 32, 1);
    lists = [...lists, ...list];
  }
  return { CBDT, CBLC: [...u16(3, 0), ...u32(strikes.length), ...sizes, ...lists] };
}
