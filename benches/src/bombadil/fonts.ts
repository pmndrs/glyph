// The repository's baked fonts, as one fallback stack per raster format and first font.
import { bitmap, createFontStack, glyph, msdf, slug, type Font, type FontFace, type FontStack } from '@pmndrs/glyph';

import amiriMsdf from '../../bombadil/fixtures/amiri-letters-mtsdf.font.glb.gz?url';
import amiriBitmap from '../../fixtures/rendering/amiri-bitmap-16-32.font.glb?url';
import amiriSlug from '../../fixtures/rendering/amiri-slug.font.glb.gz?url';
import iconsBitmap from '../../fixtures/rendering/font-awesome-free-6.7.2-bitmap-16-32.font.glb?url';
import iconsSlug from '../../fixtures/rendering/font-awesome-free-6.7.2-slug.font.glb.gz?url';
import interBitmap from '../../fixtures/rendering/inter-bitmap-16-32.font.glb?url';
import interMsdf from '../../fixtures/rendering/inter-mtsdf.font.glb.gz?url';
import interSlug from '../../fixtures/rendering/inter-slug.font.glb.gz?url';
import cjkBitmap from '../../fixtures/rendering/noto-sans-cjk-showcase-bitmap-16-32.font.glb?url';
import cjkMsdf from '../../fixtures/rendering/noto-sans-cjk-showcase-mtsdf.font.glb.gz?url';
import cjkSlug from '../../fixtures/rendering/noto-sans-cjk-showcase-slug.font.glb.gz?url';
import indicBitmap from '../../fixtures/rendering/noto-sans-devanagari-bitmap-16-32.font.glb?url';
import indicMsdf from '../../fixtures/rendering/noto-sans-devanagari-mtsdf.font.glb.gz?url';
import indicSlug from '../../fixtures/rendering/noto-sans-devanagari-slug.font.glb.gz?url';
import type { FontOrder, Format } from './contract';

type Slot = FontOrder | 'icons';
// The MSDF bake of the icon font is left out for its size; its code points are missing glyphs in MSDF texts. The Arabic
// one holds only the letters the suite types, since the bake of the whole font is more than `glyph.fontFace()` loads.
const URLS: Readonly<Record<Format, Partial<Record<Slot, string>>>> = {
  slug: { latin: interSlug, arabic: amiriSlug, indic: indicSlug, cjk: cjkSlug, icons: iconsSlug },
  bitmap: { latin: interBitmap, arabic: amiriBitmap, indic: indicBitmap, cjk: cjkBitmap, icons: iconsBitmap },
  msdf: { latin: interMsdf, arabic: amiriMsdf, indic: indicMsdf, cjk: cjkMsdf },
};
type AnyFace = FontFace<typeof slug>;
const FORMATS = { slug, bitmap: bitmap({ strikes: [16, 32] }), msdf } as const;

async function fontBytes(url: string): Promise<Blob> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`font ${url} answered ${String(response.status)}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  // A server may or may not have undone the gzip of a `.gz` file, so the bytes decide.
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return new Blob([bytes]);
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).blob();
}

/** One stack, typed as Slug: the three formats are interchangeable to every renderer, and TypeScript cannot say so. */
export type Stack = FontStack<typeof slug, Font<typeof slug> | AnyFace>;

export async function loadStacks(formats: readonly Format[]): Promise<(format: Format, order: FontOrder) => Stack> {
  const stacks = new Map<string, Stack>();
  await Promise.all(
    formats.map(async (format) => {
      const faces = new Map<Slot, AnyFace>();
      await Promise.all(
        Object.entries(URLS[format]).map(async ([slot, url]) => {
          const bytes = await fontBytes(url);
          const face = glyph.fontFace(new Blob([bytes], { type: 'model/gltf-binary' }), {
            format: FORMATS[format],
          }) as unknown as AnyFace;
          await face.load();
          faces.set(slot as Slot, face);
        }),
      );
      const slots = (Object.keys(URLS[format]) as Slot[]).filter((slot) => faces.has(slot));
      for (const order of slots) {
        const [first, ...rest] = [order, ...slots.filter((slot) => slot !== order)].map((slot) => faces.get(slot)!);
        stacks.set(`${format}:${order}`, createFontStack(first!, ...rest) as Stack);
      }
    }),
  );
  return (format, order) => {
    const stack = stacks.get(`${format}:${order}`);
    if (stack === undefined) throw new Error(`no ${format} fonts were loaded`);
    return stack;
  };
}
