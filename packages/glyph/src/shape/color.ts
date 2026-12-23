import { GlyphInputError } from '../glyph-error.js';
import type { ShapeColor } from './style.js';

/** `#rrggbb` or any other CSS color, or linear RGBA. */
export type ShapeColorInput = string | readonly [red: number, green: number, blue: number, alpha: number];

/** The linear value of a color. A name or CSS function is read by the page's own Canvas 2D, so no table of them ships. */
export function linearColor(input: ShapeColorInput): ShapeColor {
  if (typeof input !== 'string') {
    if (input.length !== 4 || !input.every(Number.isFinite)) {
      throw new GlyphInputError([], 'a linear color takes four finite channels');
    }
    const [r, g, b, a] = input;
    return { r, g, b, a };
  }
  const hex = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/iu.test(input) ? input.slice(1) : undefined;
  if (hex === undefined) return toLinear(cssColor(input));
  const wide = hex.length > 4 ? 2 : 1;
  const digits = hex.match(wide === 2 ? /../gu : /./gu)!;
  return toLinear(digits.map((digit) => Number.parseInt(wide === 2 ? digit : digit + digit, 16)));
}

/** The sRGB-encoded value of a color, as gradients are stored. */
export function encodedColor(input: ShapeColorInput): ShapeColor {
  const { r, g, b, a = 1 } = linearColor(input);
  const channel = (value: number): number =>
    value <= 0.003_130_8 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;
  return { r: channel(r), g: channel(g), b: channel(b), a };
}

function toLinear([r, g, b, a = 255]: ArrayLike<number> & Iterable<number>): ShapeColor {
  const channel = (byte: number): number => (byte <= 10.314_75 ? byte / 3294.6 : ((byte / 255 + 0.055) / 1.055) ** 2.4);
  return { r: channel(r!), g: channel(g!), b: channel(b!), a: a / 255 };
}

let canvas: OffscreenCanvasRenderingContext2D | null | undefined;

function cssColor(input: string): Uint8ClampedArray {
  canvas ??=
    typeof OffscreenCanvas === 'undefined'
      ? null
      : new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
  if (canvas === null) throw new GlyphInputError([], `without a Canvas 2D, write the color "${input}" as #rrggbb`);
  // A string that is no color leaves the one set before it in place.
  canvas.fillStyle = '#000';
  canvas.fillStyle = input;
  const parsed = canvas.fillStyle;
  canvas.fillStyle = '#fff';
  canvas.fillStyle = input;
  if (canvas.fillStyle !== parsed) throw new GlyphInputError([], `"${input}" is not a CSS color`);
  canvas.clearRect(0, 0, 1, 1);
  canvas.fillRect(0, 0, 1, 1);
  return canvas.getImageData(0, 0, 1, 1).data;
}
