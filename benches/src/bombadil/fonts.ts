/// <reference types="vite/client" />
// The repository's baked fonts, as one fallback stack per raster format and first font.
import { bitmap, createFontStack, glyph, msdf, slug, type Font, type FontFace, type FontStack } from '@pmndrs/glyph';

import type { FontOrder, Format } from './contract';

type Slot = FontOrder | 'icons';
const FILES = import.meta.glob<string>(
  [
    '../../fixtures/rendering/{inter,amiri,noto-sans-devanagari,noto-sans-cjk-showcase,font-awesome-free-6.7.2}-{slug,bitmap-16-32}.font.glb*',
    '../../fixtures/rendering/{inter,noto-sans-devanagari,noto-sans-cjk-showcase}-mtsdf.font.glb*',
    '../../bombadil/fixtures/*.font.glb*',
  ],
  { query: '?url', import: 'default', eager: true },
);
/** The address of a baked font, which a branch may keep gzipped or not. */
function addressOf(name: string): string {
  const [path] = Object.keys(FILES).filter((file) => file.replace(/\.gz$/u, '').endsWith(`/${name}.font.glb`));
  if (path === undefined) throw new Error(`no baked font ${name}`);
  return FILES[path]!;
}

const FACES = {
  latin: 'inter',
  arabic: 'amiri',
  indic: 'noto-sans-devanagari',
  bengali: 'noto-sans-bengali',
  cjk: 'noto-sans-cjk-showcase',
  hangul: 'noto-sans-hangul',
  icons: 'font-awesome-free-6.7.2',
} as const;
const fontsOf = (bake: string, but: Partial<Record<Slot, string | undefined>> = {}): Partial<Record<Slot, string>> =>
  Object.fromEntries(
    Object.entries({
      ...Object.fromEntries(Object.entries(FACES).map(([slot, face]) => [slot, `${face}-${bake}`])),
      ...but,
    })
      .filter(([, name]) => name !== undefined)
      .map(([slot, name]) => [slot, addressOf(name!)]),
  );
// The MSDF bake of the icon font is left out for its size; its code points are missing glyphs in MSDF texts. The Arabic
// one holds only the letters the suite types, since the bake of the whole font is more than `glyph.fontFace()` loads.
const URLS: Readonly<Record<Format, Partial<Record<Slot, string>>>> = {
  slug: fontsOf('slug'),
  bitmap: fontsOf('bitmap-16-32'),
  msdf: fontsOf('mtsdf', { arabic: 'amiri-letters-mtsdf', icons: undefined }),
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
