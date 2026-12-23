/** Reading, comparing and showing the pictures of the shape proof. */
import type { ShapeCaseResult } from './shape-proof-contract.ts';

export const SIZE = 192;

const search = new URLSearchParams(location.search);

export function pixelsOf(draw: (context: CanvasRenderingContext2D) => void, scale = 1, size = SIZE): Uint8ClampedArray {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size * scale;
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  context.fillStyle = '#000';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.scale(scale, scale);
  draw(context);
  return context.getImageData(0, 0, canvas.width, canvas.height).data;
}

export function difference(name: string, actual: Uint8ClampedArray, expected: Uint8ClampedArray): ShapeCaseResult {
  let worst = 0;
  let wrong = 0;
  let sum = 0;
  let ink = 0;
  for (let index = 0; index < actual.length; index += 4) {
    const error = Math.abs(actual[index]! - expected[index]!);
    worst = Math.max(worst, error);
    if (error > 64) wrong += 1;
    sum += actual[index]! - expected[index]!;
    ink += expected[index]!;
  }
  show(name, actual, expected);
  return { name, worst, wrong, allowed: 2, inkError: sum / Math.max(ink, 1000 * 255) };
}

/** Adds pictures to the page when it was asked to show any. */
export function show(name: string, ...images: readonly Uint8ClampedArray[]): void {
  if (search.get('show') !== '1' || !new RegExp(search.get('match') ?? '').test(name)) return;
  const size = Math.sqrt(images[0]!.length / 4);
  const row = document.createElement('div');
  row.style.cssText = 'display:inline-block;color:#8f8;font:10px monospace;margin:2px';
  row.append(name.slice(0, 40), document.createElement('br'));
  for (const image of images) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(image), size, size), 0, 0);
    row.append(canvas);
  }
  const [actual, expected] = images as [Uint8ClampedArray, Uint8ClampedArray];
  const apart = new Uint8ClampedArray(actual.length);
  for (let index = 0; index < apart.length; index += 4) {
    const error = actual[index]! - expected[index]!;
    apart.set([Math.max(error, 0), expected[index]! / 4, Math.max(-error, 0), 255], index);
  }
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  canvas.style.cssText = `width:${size * 2}px;image-rendering:pixelated`;
  canvas.getContext('2d')!.putImageData(new ImageData(apart, size, size), 0, 0);
  row.append(canvas);
  document.body.append(row);
}
