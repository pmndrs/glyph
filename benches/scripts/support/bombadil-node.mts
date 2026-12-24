// The fonts of the browser suite, as the bitmap stacks that Node can lay out without a page.
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';

import { bitmap, createFontStack, glyph } from '@pmndrs/glyph';

import type { FontOrder } from '../../src/bombadil/contract.ts';
import type { Stacks } from '../../src/bombadil/stage.ts';

const FONTS: Readonly<Record<FontOrder, string>> = {
  latin: 'fixtures/rendering/inter',
  arabic: 'fixtures/rendering/amiri',
  indic: 'fixtures/rendering/noto-sans-devanagari',
  bengali: 'bombadil/fixtures/noto-sans-bengali',
  cjk: 'fixtures/rendering/noto-sans-cjk-showcase',
  hangul: 'bombadil/fixtures/noto-sans-hangul',
};

/** A font of the rendering fixtures by itself, in a stack that no text of the browser suite has. */
export async function loadNodeStack(file: string): Promise<ReturnType<Stacks>> {
  await glyph.init();
  const bytes = await readFile(new URL(`../../fixtures/rendering/${file}`, import.meta.url));
  const face = glyph.fontFace(new Blob([bytes]), {
    format: bitmap({ strikes: file.includes('-16-32') ? [16, 32] : [16] }),
  });
  await face.load();
  return createFontStack(face) as never;
}

/** One stack for each first font, whatever format is asked for. */
export async function loadNodeStacks(): Promise<Stacks> {
  await glyph.init();
  const orders = Object.keys(FONTS) as FontOrder[];
  const faces = await Promise.all(
    orders.map(async (order) => {
      const path = (end: string): URL => new URL(`../../${FONTS[order]}-bitmap-16-32.font.glb${end}`, import.meta.url);
      const bytes = await readFile(path('.gz')).then(gunzipSync, () => readFile(path('')));
      const face = glyph.fontFace(new Blob([bytes]), { format: bitmap({ strikes: [16, 32] }) });
      await face.load();
      return face;
    }),
  );
  const stacks = new Map(
    orders.map((order, index) => [
      order,
      createFontStack(faces[index]!, ...faces.filter((_, other) => other !== index)),
    ]),
  );
  return ((_format: string, order: FontOrder) => stacks.get(order)!) as never;
}
