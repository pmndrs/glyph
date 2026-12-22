import assert from 'node:assert/strict';
import { test } from 'node:test';

import jsQR from 'jsqr';

import { qr } from '../../docs/src/qr.ts';

/** Paints a code as a picture a reader can be handed: four pixels a module, with the quiet edge a reader expects. */
function read(text: string): string | undefined {
  const { size, rows } = qr(text);
  const scale = 4;
  const edge = 4;
  const width = (size + edge * 2) * scale;
  const pixels = new Uint8ClampedArray(width * width * 4).fill(255);
  for (let y = 0; y < size; y += 1)
    for (let x = 0; x < size; x += 1)
      if (rows[y]![x])
        for (let dy = 0; dy < scale; dy += 1)
          for (let dx = 0; dx < scale; dx += 1)
            pixels.fill(
              0,
              (((y + edge) * scale + dy) * width + (x + edge) * scale + dx) * 4,
              (((y + edge) * scale + dy) * width + (x + edge) * scale + dx) * 4 + 3,
            );
  return jsQR(pixels, width, width)?.data;
}

test('a QR code reads back as what was put in, at every size it comes in', () => {
  const address = 'https://a-host-with-quite-a-long-name-of-its-own-for-this.example.com/pair#K7M2QX';
  assert.equal(read(address), address);
  const sizes = new Set<number>();
  for (let length = 1; length <= 213; length += 1) {
    const text = Array.from({ length }, (_, at) => String.fromCharCode(33 + ((at * 7 + length) % 90))).join('');
    assert.equal(read(text), text, `${length} bytes`);
    sizes.add(qr(text).size);
  }
  assert.deepEqual([...sizes], [21, 25, 29, 33, 37, 41, 45, 49, 53, 57]);
  assert.throws(() => qr('x'.repeat(214)), RangeError);
});
